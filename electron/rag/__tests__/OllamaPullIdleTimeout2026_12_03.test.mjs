// OllamaBootstrap.pullModel had a hard 10-minute wall-clock cap. `ollama pull`
// is resumable but only per aborted run: a 1 GB embedding model on a 1 MB/s link
// needs ~17 minutes, so the cap cut a healthy, progressing pull every time and
// the user never got the model. Now only silence ends a pull: no event for the
// idle window aborts it with a typed error (the partial layers stay on disk for
// the next attempt); a user cancel stays a cancel.
//
// A node:http server on 127.0.0.1 plays the Ollama daemon (NDJSON progress).
// Timers are driven by node:test's mock clock.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/rag/__tests__/OllamaPullIdleTimeout2026_12_03.test.mjs
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { OllamaBootstrap, OllamaPullStalledError } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/rag/OllamaBootstrap.js')).href);

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const within = (ms, p) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still pending after ${ms}ms`); })]);
const waitFor = async (cond, what) => { for (let i = 0; i < 400 && !cond(); i++) await sleep(5); assert.ok(cond(), `timed out waiting for ${what}`); };

let current = null; // the daemon's open /api/pull response
let serverSawClose = false;
const server = http.createServer((req, res) => {
  serverSawClose = false;
  res.on('close', () => { serverSawClose = true; });
  res.writeHead(200, { 'content-type': 'application/x-ndjson' });
  current = res;
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { current?.destroy(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });

const progress = (completed, total = 100) => current.write(`${JSON.stringify({ status: 'pulling abc', completed, total })}\n`);
const MIN = 60_000;

test('a slow pull that keeps reporting outlives the old 10-minute wall-clock cap', async () => {
  const seen = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pull = new OllamaBootstrap(base).pullModel('m', (s, p) => seen.push(p)).then(() => 'done', (e) => e);
    await waitFor(() => current, 'the request');
    for (let pct = 10; pct <= 80; pct += 10) { // 12 minutes of mock time, an event every 90 s (inside the 120 s idle window)
      progress(pct);
      await waitFor(() => seen.includes(pct), `event ${pct}`);
      mock.timers.tick(1.5 * MIN);
    }
    current.end(`${JSON.stringify({ status: 'success' })}\n`);
    assert.equal(await within(3000, pull), 'done', 'a pull that is still progressing must not be cut off');
  } finally { mock.timers.reset(); current = null; }
});

test('a pull that goes silent is aborted after the idle window with a typed error, and the connection is closed', async () => {
  const seen = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pull = new OllamaBootstrap(base).pullModel('m', (s, p) => seen.push(p)).then(() => 'resolved', (e) => e);
    await waitFor(() => current, 'the request');
    progress(5);
    await waitFor(() => seen.includes(5), 'the first event');
    mock.timers.tick(3 * MIN); // then silence
    const outcome = await within(3000, pull);
    assert.ok(outcome instanceof OllamaPullStalledError, `expected OllamaPullStalledError, got ${outcome}`);
    assert.equal(outcome.name, 'OllamaPullStalledError');
    assert.match(outcome.message, /no data/i);
    await waitFor(() => serverSawClose, 'the daemon to see the connection close');
  } finally { mock.timers.reset(); current = null; }
});

test('a user cancel stays a cancel, not a stall', async () => {
  const user = new AbortController();
  const pull = new OllamaBootstrap(base).pullModel('m', () => {}, user.signal).then(() => 'resolved', (e) => e);
  await waitFor(() => current, 'the request');
  progress(1);
  user.abort();
  const outcome = await within(3000, pull);
  assert.ok(outcome instanceof Error && !(outcome instanceof OllamaPullStalledError), `unexpected: ${outcome}`);
  assert.match(String(outcome.name), /Abort/);
  current = null;
});
