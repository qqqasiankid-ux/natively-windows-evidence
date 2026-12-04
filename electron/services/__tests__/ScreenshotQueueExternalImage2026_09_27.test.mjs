// electron/services/__tests__/ScreenshotQueueExternalImage2026_09_27.test.mjs
//
// Photos and screenshots sent from the Phone Mirror page join the desktop's
// screenshot queue through ScreenshotHelper.addExternalImage. Adding it pulled
// the queue's "push, cap at MAX_SCREENSHOTS, delete the oldest file" code out
// of takeScreenshot / takeSelectiveScreenshot into one enqueue() — so this
// also covers the queue behaviour every desktop capture now goes through
// (the capture itself needs a real screen and is not exercised here).
//
// Loads the REAL compiled ScreenshotHelper (or SCREENSHOT_HELPER_BUNDLE) with
// an electron stub whose userData is a temp dir. Platform-agnostic: node:path
// joins and fs only, same on macOS and Windows.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const vol = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/screen/volatileImages.js')).href);
const bundlePath = process.env.SCREENSHOT_HELPER_BUNDLE
  ? path.resolve(process.env.SCREENSHOT_HELPER_BUNDLE)
  : path.resolve(repoRoot, 'dist-electron/electron/ScreenshotHelper.js');

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-shot-queue-'));
const electronStub = {
  app: { getPath: () => userDataDir, isReady: () => true, on: () => {} },
  desktopCapturer: { getSources: async () => [] },
  screen: { getPrimaryDisplay: () => ({}), getAllDisplays: () => [] },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
};
const originalLoad = Module._load;
let ScreenshotHelper;

before(async () => {
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ScreenshotHelper } = await import(pathToFileURL(bundlePath).href));
});

after(() => {
  Module._load = originalLoad;
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3), Buffer.from([0xff, 0xd9])]);

describe('external images join the screenshot queue', () => {
  test('saved under userData/screenshots with our name and extension, bytes intact', async () => {
    const helper = new ScreenshotHelper('queue');
    const p = await helper.addExternalImage(JPEG, 'jpg');
    assert.equal(path.dirname(p), path.join(userDataDir, 'screenshots'));
    assert.match(path.basename(p), /^[0-9a-f-]{36}\.jpg$/);
    assert.ok((await vol.readImageBytes(p)).equals(JPEG), 'bytes intact, read back from memory');
    assert.equal(fs.existsSync(p), false, 'and no file exists');
    assert.deepEqual(helper.getScreenshotQueue(), [p]);
    const png = await helper.addExternalImage(JPEG, 'png');
    assert.ok(png.endsWith('.png'));
    helper.clearQueues();
  });

  test('the queue keeps the newest five and deletes the oldest file', async () => {
    const helper = new ScreenshotHelper('queue');
    const paths = [];
    for (let i = 0; i < 7; i++) paths.push(await helper.addExternalImage(JPEG, 'jpg'));
    assert.deepEqual(helper.getScreenshotQueue(), paths.slice(2));
    assert.equal(vol.isVolatileImage(paths[0]), false, 'oldest dropped');
    assert.equal(vol.isVolatileImage(paths[1]), false, 'second-oldest dropped');
    for (const p of paths.slice(2)) assert.ok(vol.isVolatileImage(p), 'newest five kept');
    helper.clearQueues();
  });

  test('in the solutions view they go to extra_screenshots, not the main queue', async () => {
    const helper = new ScreenshotHelper('solutions');
    const p = await helper.addExternalImage(JPEG, 'webp');
    assert.equal(path.dirname(p), path.join(userDataDir, 'extra_screenshots'));
    assert.deepEqual(helper.getExtraScreenshotQueue(), [p]);
    assert.deepEqual(helper.getScreenshotQueue(), []);
    for (let i = 0; i < 6; i++) await helper.addExternalImage(JPEG, 'jpg');
    assert.equal(helper.getExtraScreenshotQueue().length, 5, 'extra queue capped too');
    assert.equal(vol.isVolatileImage(p), false);
    helper.clearQueues();
  });

  test('a name prefix marks where the image came from; anything path-like is refused', async () => {
    const helper = new ScreenshotHelper('queue');
    const p = await helper.addExternalImage(JPEG, 'jpg', { namePrefix: 'phone-' });
    assert.match(path.basename(p), /^phone-[0-9a-f-]{36}\.jpg$/);
    assert.equal(path.dirname(p), path.join(userDataDir, 'screenshots'));
    for (const bad of ['../', 'a/b', 'x\\y', 'phone .']) {
      await assert.rejects(helper.addExternalImage(JPEG, 'jpg', { namePrefix: bad }), /Invalid image name prefix/);
    }
    assert.deepEqual(helper.getScreenshotQueue(), [p]);
    helper.clearQueues();
  });

  test('deleting one leaves the rest of the queue in order', async () => {
    const helper = new ScreenshotHelper('queue');
    const a = await helper.addExternalImage(JPEG, 'jpg');
    const b = await helper.addExternalImage(JPEG, 'jpg');
    const c = await helper.addExternalImage(JPEG, 'jpg');
    assert.deepEqual(await helper.deleteScreenshot(b), { success: true });
    assert.deepEqual(helper.getScreenshotQueue(), [a, c]);
    helper.clearQueues();
  });
});

test('disk-trace: an external image is never written (a full disk cannot leak or lose it)', async () => {
  const helper = new ScreenshotHelper('queue');
  const shotDir = path.join(userDataDir, 'screenshots');
  const writes = [];
  const real = fs.promises.writeFile;
  fs.promises.writeFile = async (p, ...rest) => { writes.push(String(p)); throw new Error('ENOSPC'); };
  try {
    const p = await helper.addExternalImage(JPEG, 'jpg'); // would have rejected with ENOSPC when it wrote a file
    assert.deepEqual(writes, [], 'no write attempted');
    assert.deepEqual(helper.getScreenshotQueue(), [p]);
    assert.equal(fs.existsSync(shotDir), false, 'the screenshots directory is never even created');
  } finally { fs.promises.writeFile = real; helper.clearQueues(); }
});
