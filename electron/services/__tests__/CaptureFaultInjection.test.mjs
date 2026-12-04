// Fault-injection for the OS capture hook. On macOS (this runs on darwin),
// revoked Screen Recording must fail loudly; desktopCapturer.getSources
// rejection / empty results must fail loudly; and a failing disk (ENOSPC on any
// writeFile) must be irrelevant — frames are held in memory and never written,
// so there is no partial file to leak. Nothing is enqueued on failure. No shell,
// no network.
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

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-fault-'));
const shotDir = path.join(userDataDir, 'screenshots');

function fakeThumb() {
  return { getSize: () => ({ width: 4, height: 4 }), crop: () => fakeThumb(), toPNG: () => Buffer.alloc(64, 1), isEmpty: () => false };
}
function fakeSource() {
  return { id: 'screen:1', name: 'Display', display_id: '1', thumbnail: fakeThumb() };
}
const DISPLAY = { id: 1, bounds: { x: 0, y: 0, width: 4, height: 4 }, scaleFactor: 1 };

const electronStub = {
  app: { getPath: () => userDataDir, isReady: () => true, on: () => {}, isPackaged: false },
  desktopCapturer: { getSources: async () => [fakeSource()] },
  screen: { getPrimaryDisplay: () => DISPLAY, getAllDisplays: () => [DISPLAY] },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
};
const originalLoad = Module._load;
let ScreenshotHelper;
let originalWriteFile;

before(async () => {
  delete process.env.NATIVELY_DEV_BYPASS_SCREEN_TCC;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ScreenshotHelper } = await import(pathToFileURL(bundlePath).href));
  originalWriteFile = fs.promises.writeFile;
});
after(() => { Module._load = originalLoad; if (originalWriteFile) fs.promises.writeFile = originalWriteFile; fs.rmSync(userDataDir, { recursive: true, force: true }); });

const pngsIn = () => (fs.existsSync(shotDir) ? fs.readdirSync(shotDir).filter((f) => f.endsWith('.png')) : []);

test('macOS Screen Recording revoked -> loud failure, nothing written, nothing enqueued', { skip: process.platform !== 'darwin' }, async () => {
  const helper = new ScreenshotHelper('queue');
  const prev = electronStub.systemPreferences.getMediaAccessStatus;
  electronStub.systemPreferences.getMediaAccessStatus = () => 'denied';
  try {
    await assert.rejects(() => helper.takeScreenshot(), /Screen Recording permission is denied/);
    assert.deepEqual(helper.getScreenshotQueue(), []);
    assert.deepEqual(pngsIn(), []);
  } finally { electronStub.systemPreferences.getMediaAccessStatus = prev; helper.clearQueues(); }
});

test('desktopCapturer.getSources rejects -> loud failure, nothing written, nothing enqueued', async () => {
  const helper = new ScreenshotHelper('queue');
  const prev = electronStub.desktopCapturer.getSources;
  electronStub.desktopCapturer.getSources = async () => { const e = new Error('nope'); e.name = 'NotAllowedError'; throw e; };
  try {
    await assert.rejects(() => helper.takeScreenshot(), /Screen capture permission denied|Failed to take screenshot/);
    assert.deepEqual(helper.getScreenshotQueue(), []);
    assert.deepEqual(pngsIn(), []);
  } finally { electronStub.desktopCapturer.getSources = prev; helper.clearQueues(); }
});

test('no screen sources -> loud failure', async () => {
  const helper = new ScreenshotHelper('queue');
  const prev = electronStub.desktopCapturer.getSources;
  electronStub.desktopCapturer.getSources = async () => [];
  try {
    await assert.rejects(() => helper.takeScreenshot(), /No screen sources available/);
    assert.deepEqual(pngsIn(), []);
  } finally { electronStub.desktopCapturer.getSources = prev; helper.clearQueues(); }
});

test('disk full (every writeFile rejects ENOSPC) -> capture still succeeds in memory, zero files', async () => {
  const helper = new ScreenshotHelper('queue');
  const real = originalWriteFile;
  const writes = [];
  fs.promises.writeFile = async (p) => { writes.push(String(p)); throw new Error('ENOSPC'); };
  try {
    const p = await helper.takeScreenshot();
    assert.deepEqual(writes, [], 'the capture path never writes');
    assert.deepEqual(helper.getScreenshotQueue(), [p]);
    assert.ok(vol.isVolatileImage(p), 'the frame is held in memory');
    assert.deepEqual(pngsIn(), [], 'no residual screen data on disk');
  } finally { fs.promises.writeFile = real; helper.clearQueues(); }
});
