// Parakeet / Nemotron model downloads: a STALLED connection is cut off, a SLOW
// one that keeps delivering is not. The first timeout commit gave each file a
// 5-minute wall-clock deadline (AbortSignal.timeout over the whole body), so a
// 650-700 MB file on anything under ~2.3 MB/s was aborted, its partial deleted
// and the download restarted from zero on every attempt: it could never finish.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/whisper/__tests__/ModelDownloadIdleTimeout2026_12_03.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../../dist-electron/electron/audio/whisper');
const { downloadParakeetFiles } = require(path.join(dist, 'parakeet/downloadFiles.js'));
const { downloadNemotronFiles } = require(path.join(dist, 'nemotron/downloadFiles.js'));

const realSetTimeout = globalThis.setTimeout;
const realFetch = globalThis.fetch;
const realAbortTimeout = AbortSignal.timeout;
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const within = (ms, p) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still pending after ${ms}ms`); })]);

/** fetch() whose body honours init.signal; `feed(push, end)` decides the pacing. */
function fakeFetch(feed, contentLength) {
  return async (_url, init) => {
    const body = new ReadableStream({
      start(controller) {
        let dead = false;
        init?.signal?.addEventListener('abort', () => { dead = true; try { controller.error(init.signal.reason); } catch { /* closed */ } }, { once: true });
        feed((bytes) => { if (!dead) controller.enqueue(new Uint8Array(bytes)); }, () => { if (!dead) { dead = true; controller.close(); } });
      },
    });
    return { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? String(contentLength) : null) }, body };
  };
}

test('Parakeet: a slow link that keeps delivering outlives the old 5-minute wall-clock deadline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-dl-slow-'));
  AbortSignal.timeout = (ms) => realAbortTimeout.call(AbortSignal, Math.min(ms, 120)); // old code's 300 s becomes 120 ms
  globalThis.fetch = fakeFetch((push, end) => {
    (async () => { for (let i = 0; i < 10; i++) { await sleep(50); push(10); } end(); })();
  }, 100);
  try {
    await within(5000, downloadParakeetFiles(dir, { repo: 'r', files: [{ path: 'a.bin', approxBytes: 100 }] }, () => {}));
    assert.equal(fs.statSync(path.join(dir, 'a.bin')).size, 100);
  } finally { globalThis.fetch = realFetch; AbortSignal.timeout = realAbortTimeout; fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const [name, run] of [
  ['Parakeet', (dir) => downloadParakeetFiles(dir, { repo: 'r', files: [{ path: 'a.bin', approxBytes: 100 }] }, () => {})],
  ['Nemotron', (dir) => downloadNemotronFiles(dir, () => {})],
]) {
  test(`${name}: a connection that goes silent is aborted after the idle window and leaves no partial file`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-dl-stall-'));
    globalThis.fetch = fakeFetch((push) => { push(10); /* then silence */ }, 100);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const done = run(dir).then(() => 'resolved', (e) => e);
      await new Promise((r) => setImmediate(r)); // let the first chunk land and the idle timer re-arm
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(10 * 60_000);
      const outcome = await within(3000, done);
      assert.ok(outcome instanceof Error, `expected a rejection, got ${outcome}`);
      assert.match(outcome.message, /no data|abort/i);
      const leftovers = fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).includes('.partial.'));
      assert.deepEqual(leftovers, []);
    } finally {
      mock.timers.reset(); globalThis.fetch = realFetch;
      await sleep(100); // an fs.open still in the threadpool must not land in a deleted directory
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// The interleaving that used to kill the worker: the idle abort lands while a disk
// write is IN FLIGHT. destroy() then makes the write's completion raise
// ERR_STREAM_DESTROYED on a stream nobody listens to, an uncaughtException in the
// whisper worker. Forced here by holding fs.write's completion until after the abort.
for (const [name, run] of [
  ['Parakeet', (dir) => downloadParakeetFiles(dir, { repo: 'r', files: [{ path: 'a.bin', approxBytes: 100 }] }, () => {})],
  ['Nemotron', (dir) => downloadNemotronFiles(dir, () => {})],
]) {
  test(`${name}: an abort while a disk write is in flight is reported as the download error, not an uncaught exception`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-dl-inflight-'));
    const uncaught = [];
    const onUncaught = (e) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    const realWrite = fs.write;
    let release = null;
    fs.write = function (fd, ...rest) {
      const cb = rest.pop();
      realWrite.call(fs, fd, ...rest, (...r) => { if (!release) release = () => cb(...r); else cb(...r); });
    };
    globalThis.fetch = fakeFetch((push) => { push(10); /* then silence */ }, 100);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const done = run(dir).then(() => 'resolved', (e) => e);
      for (let i = 0; i < 400 && !release; i++) await new Promise((r) => realSetTimeout(r, 10));
      assert.ok(release, 'precondition: the first chunk is being written to disk');
      mock.timers.tick(10 * 60_000); // idle abort while that write is still pending
      const outcome = await within(3000, done);
      assert.ok(outcome instanceof Error && /no data|abort/i.test(outcome.message), `unexpected outcome: ${outcome}`);
      release();              // the write completes into a destroyed stream
      await sleep(150);
      assert.deepEqual(uncaught.map((e) => e.message), []);
    } finally {
      mock.timers.reset(); globalThis.fetch = realFetch; fs.write = realWrite;
      process.off('uncaughtException', onUncaught);
      await sleep(100);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
