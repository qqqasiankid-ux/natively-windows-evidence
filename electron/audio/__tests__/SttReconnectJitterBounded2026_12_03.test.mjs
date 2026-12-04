// Streaming STT reconnect ladders: exponential, capped at 30 s, JITTERED (the
// mic and system-audio sockets of one meeting used to retry in lockstep and
// every client of an outage reconnected on the same second), and the last
// attempt ends in a TERMINAL error (ElevenLabs gave up silently: the overlay
// kept saying "reconnecting" over a dead socket and sttFailover never fired).
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/SttReconnectJitterBounded2026_12_03.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distRoot = path.resolve(__dirname, '../../../dist-electron/electron/audio');
const origLoad = Module._load;
Module._load = function patchedLoad(request) {
  if (request === 'electron') return { app: { getAppPath: () => '/tmp/fake-natively-app', isPackaged: false, isReady: () => false, getPath: () => '/tmp' } };
  return origLoad.apply(this, arguments);
};
const load = async (f) => import(pathToFileURL(path.join(distRoot, f)).href);
const { DeepgramStreamingSTT } = await load('DeepgramStreamingSTT.js');
const { SonioxStreamingSTT } = await load('SonioxStreamingSTT.js');
const { ElevenLabsStreamingSTT } = await load('ElevenLabsStreamingSTT.js');
const { NvidiaNimStreamingSTT } = await load('NvidiaNimStreamingSTT.js');

const providers = [
  ['Deepgram', () => new DeepgramStreamingSTT('k'), { active: 'shouldReconnect' }],
  ['Soniox', () => new SonioxStreamingSTT('k'), { active: 'shouldReconnect' }],
  ['ElevenLabs', () => new ElevenLabsStreamingSTT('k'), { active: 'shouldReconnect' }],
  ['NvidiaNim', () => new NvidiaNimStreamingSTT('k', undefined, () => ({ on() {}, write() {}, end() {} })), { active: 'active' }],
];

/** Run scheduleReconnect() at `attempts` with Math.random pinned; returns the armed delay (or null). */
function armedDelay(make, flag, attempts, random) {
  const stt = make();
  stt.on('error', () => {});
  stt[flag] = true;
  stt.reconnectAttempts = attempts;
  const realSetTimeout = globalThis.setTimeout;
  const realRandom = Math.random;
  let delay = null;
  globalThis.setTimeout = (fn, ms) => { delay = ms; return { unref() {}, ref() {} }; };
  Math.random = () => random;
  try { stt.scheduleReconnect(); } finally { globalThis.setTimeout = realSetTimeout; Math.random = realRandom; }
  return delay;
}

for (const [name, make, { active }] of providers) {
  test(`${name}: backoff doubles to a 30 s cap, jittered inside [exp/2, exp]`, () => {
    for (const attempts of [0, 1, 3, 5, 9]) {
      const exp = Math.min(1000 * 2 ** attempts, 30_000);
      const lo = armedDelay(make, active, attempts, 0);
      const hi = armedDelay(make, active, attempts, 0.999999);
      assert.ok(lo >= exp / 2 - 1 && lo <= exp, `attempt ${attempts}: low jitter ${lo} outside [${exp / 2}, ${exp}]`);
      assert.ok(hi >= exp / 2 && hi <= exp, `attempt ${attempts}: high jitter ${hi} outside [${exp / 2}, ${exp}]`);
      assert.ok(hi > lo, `attempt ${attempts}: no jitter (both ${lo})`);
    }
  });

  test(`${name}: the attempt after the cap arms no timer and emits a terminal error`, () => {
    const stt = make();
    const errors = [];
    stt.on('error', (e) => errors.push(e));
    stt[active] = true;
    stt.reconnectAttempts = 10;
    const realSetTimeout = globalThis.setTimeout;
    let armed = 0;
    globalThis.setTimeout = (fn, ms) => { armed++; return { unref() {}, ref() {} }; };
    try { stt.scheduleReconnect(); } finally { globalThis.setTimeout = realSetTimeout; }
    assert.equal(armed, 0);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].terminal, true, 'main must show "failed", not "reconnecting"');
  });
}
