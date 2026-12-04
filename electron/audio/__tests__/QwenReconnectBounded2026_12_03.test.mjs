// QwenRealtimeSTT reconnect must end. The close handler used to retry five
// times, sit out a 30 s cooldown, reset the counter and start over — forever —
// for an endpoint that never comes back (offline laptop, blocked region).
//
// Fault injection: dns.lookup is pointed at 127.0.0.1 so the real `ws` client
// dials a CLOSED local port 443 (instant ECONNREFUSED, no internet). Timers are
// driven by node:test's mock clock.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/QwenReconnectBounded2026_12_03.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distRoot = path.resolve(__dirname, '../../../dist-electron/electron/audio');

const origLoad = Module._load;
Module._load = function patchedLoad(request) {
  if (request === 'electron') return { app: { getAppPath: () => '/tmp/fake-natively-app', isPackaged: false, isReady: () => false } };
  return origLoad.apply(this, arguments);
};
const { QwenRealtimeSTT } = await import(pathToFileURL(path.join(distRoot, 'QwenRealtimeSTT.js')).href);

const portOpen = await new Promise((r) => { const s = net.connect(443, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
const realSetTimeout = globalThis.setTimeout;
const realLookup = dns.lookup;

test('an endpoint that never answers: bounded connects, a terminal error, then silence', { skip: portOpen && 'something is listening on 127.0.0.1:443' }, async () => {
  let lookups = 0;
  dns.lookup = (host, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    if (host !== 'dashscope.aliyuncs.com') return realLookup(host, opts, cb);
    lookups++;
    return opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
  };
  mock.timers.enable({ apis: ['setTimeout'] });
  const stt = new QwenRealtimeSTT('sk-test');
  const errors = [];
  stt.on('error', (e) => errors.push(e));
  // One round = wait for the dial to report (a refused connect errors; Windows can take ~2 s to
  // say so), let the close land, then fire whichever backoff/cooldown timer is armed.
  const pump = async (rounds, { dialExpected = true } = {}) => {
    for (let i = 0; i < rounds; i++) {
      const seen = errors.length;
      const t0 = Date.now();
      while (dialExpected && errors.length === seen && Date.now() - t0 < 5000) await new Promise((r) => realSetTimeout(r, 5));
      await new Promise((r) => realSetTimeout(r, 15));
      mock.timers.tick(31_000);
    }
  };
  try {
    stt.start();
    for (let i = 0; i < 60 && !errors.some((e) => e.terminal === true); i++) await pump(1);
    await pump(2, { dialExpected: false }); // anything wrongly still scheduled would dial now
    const connects = lookups;
    assert.ok(connects <= 20, `${connects} connects over 60 rounds: unbounded`);
    const terminal = errors.filter((e) => e.terminal === true);
    assert.equal(terminal.length, 1, 'exactly one terminal error so sttFailover can move on');
    await pump(40, { dialExpected: false }); // another ~20 simulated minutes
    assert.equal(lookups, connects, 'no connect after giving up');

    // An explicit start() (user restarts the meeting) re-arms a fresh budget.
    stt.stop();
    stt.start();
    await pump(3);
    assert.ok(lookups > connects, 'start() must be able to retry again');
  } finally {
    stt.stop();
    mock.timers.reset();
    dns.lookup = realLookup;
  }
});
