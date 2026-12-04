// Regression: ScreenshotHelper.clearQueues() must SYNCHRONOUSLY securely wipe
// every queued screenshot before returning (frames are in-memory only now: zeroed and dropped). It runs on `before-quit`; the old
// `void secureWipeFile(...)` fire-and-forget let Electron quit before the
// zero+unlink finished, leaving residual screen data on disk (Windows
// file-locking made it worse). clearQueues is sync + uses secureWipeFileSync,
// so files are gone immediately when it returns. Platform-agnostic node:fs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const bundlePath = path.resolve(repoRoot, 'dist-electron/electron/ScreenshotHelper.js');
const vol = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/screen/volatileImages.js')).href);

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-clearq-'));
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
after(() => { Module._load = originalLoad; fs.rmSync(userDataDir, { recursive: true, force: true }); });

test('clearQueues synchronously zeroes + unlinks every queued screenshot', async () => {
  const helper = new ScreenshotHelper('queue');
  const a = await helper.addExternalImage(Buffer.alloc(256, 7), 'png');
  const b = await helper.addExternalImage(Buffer.alloc(256, 9), 'png');
  const c = await helper.addExternalImage(Buffer.alloc(256, 3), 'png', { namePrefix: 'phone-' });
  assert.ok(vol.isVolatileImage(a) && vol.isVolatileImage(b) && vol.isVolatileImage(c), 'held in memory');
  assert.ok(!fs.existsSync(a) && !fs.existsSync(b) && !fs.existsSync(c), 'never written to disk');
  const held = vol.readVolatileImage(a); // private copy, only to prove the frame is readable before the wipe
  assert.ok(held && held.equals(Buffer.alloc(256, 7)));

  const ret = helper.clearQueues(); // NOT awaited — must already be done

  assert.equal(ret, undefined);
  assert.equal(vol.isVolatileImage(a), false, 'queue screenshot dropped synchronously');
  assert.equal(vol.isVolatileImage(b), false, 'queue screenshot dropped synchronously');
  assert.equal(vol.isVolatileImage(c), false, 'formula/external screenshot dropped synchronously');
  assert.deepEqual(helper.getScreenshotQueue(), []);
  assert.deepEqual(helper.getExtraScreenshotQueue(), []);
});
