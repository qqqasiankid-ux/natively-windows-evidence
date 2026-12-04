// ReleaseNotesManager: the two tag spellings (v1.2.3 / V1.2.3) were tried one
// after the other with a 10 s timeout EACH, so a first spelling that never
// answers cost 20 s before the update card got anything. Now both go out at
// once under ONE shared 6 s deadline, the first answer wins (the loser is
// aborted), and nothing throws.
//
// node:http servers on 127.0.0.1 stand in for api.github.com: a small shim
// replaces Electron's net.request, which does not exist under ELECTRON_RUN_AS_NODE.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/update/ReleaseNotesDeadline2026_12_03.test.mjs
import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Module from 'node:module';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const within = (ms, p) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still pending after ${ms}ms`); })]);

let server, port, behaviour;
const seen = [];       // request paths that reached the server
const aborted = [];    // request URLs the manager gave up on

/** Electron's net.request, over node:http, with api.github.com pointed at the local server. */
function netRequest(url) {
  const req = new EventEmitter();
  let out;
  req.end = () => {
    const p = new URL(url).pathname;
    out = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' }, (res) => {
      const r = new EventEmitter();
      r.statusCode = res.statusCode;
      res.on('data', (c) => r.emit('data', c));
      res.on('end', () => r.emit('end'));
      res.on('error', (e) => r.emit('error', e));
      req.emit('response', r);
    });
    out.on('error', (e) => req.emit('error', e));
    out.end();
  };
  req.abort = () => { aborted.push(url); out?.destroy(); };
  return req;
}

const originalLoad = Module._load;
let manager;
before(async () => {
  Module._load = function (request, ...rest) { return request === 'electron' ? { net: { request: netRequest } } : originalLoad.call(this, request, ...rest); };
  server = http.createServer((req, res) => {
    seen.push(req.url);
    const how = behaviour(req.url);
    if (how === 'hang') return; // never answers
    if (how === 404) { res.statusCode = 404; return res.end('{}'); }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ tag_name: 'v1.2.3', html_url: 'https://example.test/r', body: "## Summary\nHello\n### What's New\n- Something" }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  const { ReleaseNotesManager } = await import(pathToFileURL(path.resolve(__dirname, '../../dist-electron/electron/update/ReleaseNotesManager.js')).href);
  manager = ReleaseNotesManager.getInstance();
});
after(async () => { Module._load = originalLoad; server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });

const quiet = async (fn) => {
  const saved = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try { return await fn(); } finally { [console.log, console.warn, console.error] = saved; }
};
const reset = () => { seen.length = 0; aborted.length = 0; };

test('a first spelling that never answers does not hold up the second: the notes arrive without any clock running', async () => {
  reset();
  behaviour = (u) => (u.endsWith('/tags/v1.2.3') ? 'hang' : 'ok');
  const notes = await quiet(() => within(3000, manager.fetchReleaseNotes('1.2.3', true)));
  assert.equal(notes?.summary, 'Hello');
  assert.deepEqual(notes.sections, [{ title: "What's New", items: ['Something'] }]);
  assert.equal(seen.length, 2, 'both spellings were asked at once');
  assert.ok(aborted.some((u) => u.endsWith('/tags/v1.2.3')), 'the loser is aborted, not left dangling');
});

test('whichever spelling answers first wins, whichever spelling it is', async () => {
  reset();
  behaviour = (u) => (u.endsWith('/tags/V1.2.3') ? 'hang' : 'ok');
  const notes = await quiet(() => within(3000, manager.fetchReleaseNotes('v1.2.3', true)));
  assert.equal(notes?.summary, 'Hello');
});

test('neither spelling ever answers: null at the ONE shared deadline (6 s), not 2 x 10 s, and never a throw', async () => {
  reset();
  behaviour = () => 'hang';
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const done = quiet(() => manager.fetchReleaseNotes('1.2.3', true)).then((v) => ({ v }), (e) => ({ e }));
    for (let i = 0; i < 100 && seen.length < 2; i++) await sleep(10); // both requests are out
    await sleep(20);
    mock.timers.tick(6_000);
    const outcome = await within(3000, done);
    assert.equal(outcome.e, undefined, 'never throws');
    assert.equal(outcome.v, null);
    assert.equal(aborted.length, 2, 'both requests were cancelled by the shared deadline');
  } finally { mock.timers.reset(); }
});

test('both spellings 404: null, quickly, no throw', async () => {
  reset();
  behaviour = () => 404;
  assert.equal(await quiet(() => within(3000, manager.fetchReleaseNotes('1.2.3', true))), null);
  assert.equal(seen.length, 2);
});

test("'latest' is a single request and still works", async () => {
  reset();
  behaviour = () => 'ok';
  const notes = await quiet(() => within(3000, manager.fetchReleaseNotes('latest', true)));
  assert.equal(notes?.summary, 'Hello');
  assert.deepEqual(seen, ['/repos/Natively-AI-assistant/natively-cluely-ai-assistant/releases/latest']);
});
