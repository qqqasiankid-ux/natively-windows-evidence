// Fault injection for the OS frame-acquisition hook: a display that is not ready yet (empty
// source list / empty thumbnail) is retried a BOUNDED number of times with jittered backoff;
// permission failures and hard errors are NOT retried; failures are typed (CaptureError.code).
// No network, no real display. Mocked Electron surface; same assertions on macOS and Windows.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const bundlePath = path.resolve(repoRoot, 'dist-electron/electron/ScreenshotHelper.js');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-capretry-'));

const DISPLAY = { id: 1, bounds: { x: 0, y: 0, width: 8, height: 8 }, scaleFactor: 1 };
const good = () => ({ getSize: () => ({ width: 8, height: 8 }), crop() { return this; }, toPNG: () => Buffer.alloc(64, 1), isEmpty: () => false });
const empty = () => ({ getSize: () => ({ width: 0, height: 0 }), crop() { return this; }, toPNG: () => Buffer.alloc(0), isEmpty: () => true });
const src = (thumbnail) => ({ id: 'screen:1', name: 'Display', display_id: '1', thumbnail });

let calls = 0;
let script = []; // per-call results: array of sources, or an Error to throw
let permission = 'granted';
const electronStub = {
  app: { getPath: () => userDataDir, isReady: () => true, on: () => {}, isPackaged: false },
  desktopCapturer: {
    getSources: async () => {
      const step = script[Math.min(calls, script.length - 1)];
      calls++;
      if (step instanceof Error) throw step;
      return step;
    },
  },
  screen: { getPrimaryDisplay: () => DISPLAY, getAllDisplays: () => [DISPLAY] },
  systemPreferences: { getMediaAccessStatus: () => permission },
};
const originalLoad = Module._load;
let ScreenshotHelper, CaptureError, vol;

before(async () => {
  delete process.env.NATIVELY_DEV_BYPASS_SCREEN_TCC;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ScreenshotHelper, CaptureError } = await import(pathToFileURL(bundlePath).href));
  vol = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/screen/volatileImages.js')).href);
});
after(() => { Module._load = originalLoad; fs.rmSync(userDataDir, { recursive: true, force: true }); });
beforeEach(() => { calls = 0; permission = 'granted'; });

test('an empty source list that fills in on the 3rd ask is retried and succeeds', async () => {
  script = [[], [], [src(good())]];
  const helper = new ScreenshotHelper('queue');
  const t0 = Date.now();
  const p = await helper.takeScreenshot();
  assert.equal(calls, 3);
  assert.ok(vol.isVolatileImage(p));
  assert.ok(Date.now() - t0 < 2000, 'waiting is bounded (<~0.5 s of backoff)');
  helper.clearQueues();
});

test('an empty thumbnail (display just woke) is retried, then the real frame is used', async () => {
  script = [[src(empty())], [src(good())]];
  const helper = new ScreenshotHelper('queue');
  const p = await helper.takeScreenshot();
  assert.equal(calls, 2);
  assert.ok(vol.isVolatileImage(p));
  helper.clearQueues();
});

test('never retries forever: a permanently empty list makes exactly 3 attempts, then a typed NO_SOURCES', async () => {
  script = [[]];
  const helper = new ScreenshotHelper('queue');
  const t0 = Date.now();
  await assert.rejects(() => helper.takeScreenshot(), (e) => /No screen sources available/.test(e.message));
  assert.equal(calls, 3, 'bounded attempts');
  assert.ok(Date.now() - t0 < 2500, 'bounded total wait');
});

test('a permanently empty thumbnail ends as a typed EMPTY_FRAME after 3 attempts', async () => {
  script = [[src(empty())]];
  const helper = new ScreenshotHelper('queue');
  await assert.rejects(() => helper.takeScreenshot(), /empty frame/);
  assert.equal(calls, 3);
  assert.equal(helper.getScreenshotQueue().length, 0, 'nothing enqueued');
});

test('NotAllowedError from the OS is NOT retried (it will not clear on its own)', async () => {
  const e = new Error('denied'); e.name = 'NotAllowedError';
  script = [e];
  const helper = new ScreenshotHelper('queue');
  await assert.rejects(() => helper.takeScreenshot(), /permission denied/i);
  assert.equal(calls, 1);
});

test('an unknown getSources failure is NOT retried', async () => {
  script = [new Error('gpu process crashed')];
  const helper = new ScreenshotHelper('queue');
  await assert.rejects(() => helper.takeScreenshot(), /Failed to capture screen: gpu process crashed/);
  assert.equal(calls, 1);
});

test('macOS Screen Recording revoked / restricted: typed, never reaches the OS capture call', { skip: process.platform !== 'darwin' }, async () => {
  for (const [status, code] of [['denied', 'PERMISSION_DENIED'], ['restricted', 'PERMISSION_RESTRICTED'], ['not-determined', 'PERMISSION_NOT_DETERMINED']]) {
    permission = status;
    script = [[src(good())]];
    calls = 0;
    const helper = new ScreenshotHelper('queue');
    let caught;
    try { await helper.takeScreenshot(); } catch (err) { caught = err; }
    assert.ok(caught, `${status} must reject`);
    assert.equal(calls, 0, `${status}: getSources is never called (it would trigger a TCC prompt)`);
    assert.ok(caught.message.includes('Screen Recording'), caught.message);
  }
});

test('CaptureError carries a stable code and a retryable flag', () => {
  const e = new CaptureError('EMPTY_FRAME', 'x', true);
  assert.equal(e.code, 'EMPTY_FRAME');
  assert.equal(e.retryable, true);
  assert.equal(e.name, 'CaptureError');
  assert.ok(e instanceof Error);
  assert.equal(new CaptureError('PERMISSION_DENIED', 'y').retryable, false);
});
