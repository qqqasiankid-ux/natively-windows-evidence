// HuggingFaceModelDownloader: the response BODY had no idle (stall) timeout, so a
// connection that went silent after the headers hung until the user cancelled; and a
// disk write finishing after the stream was destroyed raised an uncaughtException.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/extensions/__tests__/HuggingFaceDownloaderStall2026_12_03.test.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { HuggingFaceModelDownloader } = require(
  path.resolve(__dirname, '../../../../dist-electron/electron/services/extensions/HuggingFaceModelDownloader.js'),
);

const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((r) => realSetTimeout(r, ms));
const within = (ms, p) => Promise.race([p, sleep(ms).then(() => { throw new Error(`still pending after ${ms}ms`); })]);

const MODEL = {
  key: 'm', format: 'onnx', source: 'huggingface', repo: 'o/n', repoPath: 'm.bin', file: 'm.bin',
  approxBytes: 100, sha256: null,
  license: { spdx: 'MIT', url: 'https://x', redistributable: true, commercialUseRestricted: false, requiresAcknowledgement: false },
};
const REV = 'a'.repeat(40); // a pinned revision skips the metadata lookup
const logger = { info: () => {}, warn: () => {} };

/** A body that delivers `chunk` and then goes silent; it errors when the request signal aborts. */
function stallingResponse(chunk, init, { status = 200, total = 100 } = {}) {
  return {
    ok: true,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(total) : null) },
    body: new ReadableStream({
      start(controller) {
        if (chunk) controller.enqueue(new Uint8Array(chunk));
        init?.signal?.addEventListener('abort', () => { try { controller.error(init.signal.reason); } catch { /* closed */ } }, { once: true });
      },
    }),
  };
}

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'natively-hf-stall-')); }

/** Advance the (mocked) clock one idle window at a time until `done` settles; `ready` gates the first tick. */
async function driveClock(done, ready = async () => {}) {
  await ready();
  let settled = false;
  const guarded = done.then((v) => { settled = true; return v; }, (e) => { settled = true; throw e; });
  guarded.catch(() => {});
  for (let i = 0; i < 12 && !settled; i++) {
    await sleep(20);
    mock.timers.tick(60_000);
  }
  return guarded;
}

test('a body that goes silent is aborted after the idle window, then resumed from the partial', async () => {
  const dir = tmp();
  const dest = path.join(dir, MODEL.file);
  const ranges = [];
  const dl = new HuggingFaceModelDownloader({
    logger,
    fetchImpl: async (_url, init) => {
      ranges.push(init?.headers?.Range ?? null);
      if (ranges.length === 1) return stallingResponse(Buffer.from('hello '), init); // then silence
      return {
        ok: true, status: 206, headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '5' : null) },
        body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(Buffer.from('model'))); c.close(); } }),
      };
    },
  });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const partSize = () => { try { return fs.statSync(`${dest}.part`).size; } catch { return 0; } };
    await within(5000, driveClock(
      dl.download({ ...MODEL, revision: REV }, dest, () => {}, new AbortController().signal),
      async () => { while (partSize() < 6) await sleep(5); }, // the first chunk is on disk before the stall
    ));
    assert.deepEqual(ranges, [null, 'bytes=6-'], 'the stalled attempt must be followed by a Range resume');
    assert.equal(fs.readFileSync(dest, 'utf8'), 'hello model');
  } finally {
    mock.timers.reset();
    await sleep(100);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a body that stalls on every attempt ends in a typed DownloadStalledError, bounded, handle closed', async () => {
  const dir = tmp();
  const dest = path.join(dir, MODEL.file);
  let attempts = 0;
  const dl = new HuggingFaceModelDownloader({
    logger,
    fetchImpl: async (_url, init) => { attempts++; return stallingResponse(Buffer.from('ab'), init); },
  });
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const outcome = await within(5000, driveClock(
      dl.download({ ...MODEL, revision: REV }, dest, () => {}, new AbortController().signal).then(() => 'resolved', (e) => e),
    ));
    assert.ok(outcome instanceof Error, `expected a rejection, got ${outcome}`);
    assert.equal(outcome.name, 'DownloadStalledError');
    assert.match(outcome.message, /no data/i);
    assert.ok(attempts <= 3, `retries must stay bounded, saw ${attempts}`);
    assert.ok(!fs.existsSync(dest), 'nothing may appear at the real path');
  } finally {
    mock.timers.reset();
    await sleep(100); // an fs.open still in the threadpool must not land in a deleted directory
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a user cancel while a disk write is in flight is "cancelled", not an uncaught exception', async () => {
  // destroy() while fs.write is pending makes the write's completion raise
  // ERR_STREAM_DESTROYED on a stream nobody listens to (eb4e9a3). Forced by
  // holding fs.write's completion until after the abort.
  const dir = tmp();
  const dest = path.join(dir, MODEL.file);
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(e);
  process.on('uncaughtException', onUncaught);
  const realWrite = fs.write;
  let release = null;
  fs.write = function (fd, ...rest) {
    const cb = rest.pop();
    realWrite.call(fs, fd, ...rest, (...r) => { if (!release) release = () => cb(...r); else cb(...r); });
  };
  const user = new AbortController();
  const dl = new HuggingFaceModelDownloader({
    logger,
    fetchImpl: async (_url, init) => stallingResponse(Buffer.from('0123456789'), init),
  });
  try {
    const done = dl.download({ ...MODEL, revision: REV }, dest, () => {}, user.signal).then(() => 'resolved', (e) => e);
    for (let i = 0; i < 400 && !release; i++) await sleep(10);
    assert.ok(release, 'precondition: the first chunk is being written to disk');
    user.abort();
    await sleep(50);
    release(); // the write completes into a destroyed stream
    const outcome = await within(3000, done);
    assert.ok(outcome instanceof Error && /cancelled/.test(outcome.message), `unexpected outcome: ${outcome}`);
    await sleep(150);
    assert.deepEqual(uncaught.map((e) => e.message), []);
  } finally {
    fs.write = realWrite;
    process.off('uncaughtException', onUncaught);
    await sleep(100);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
