// Regression: a screenshot WE capture (captureIfMissing) uses a throwaway
// ScreenshotHelper and writes userData/screenshots/<uuid>.png; it's not in any
// queue. understand() must securely wipe it on every return path; a
// caller-supplied imagePath must NOT be wiped. No provider needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module from 'node:module';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const bundlePath = path.resolve(repoRoot, 'dist-electron/electron/services/screen/ScreenUnderstandingService.js');

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-su-wipe-'));
const originalLoad = Module._load;
let ScreenUnderstandingService;

before(async () => {
  process.env.NATIVELY_TEST_USER_DATA = userDataDir;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { app: { getPath: () => userDataDir } };
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ScreenUnderstandingService } = await import(pathToFileURL(bundlePath).href));
});
after(() => { Module._load = originalLoad; fs.rmSync(userDataDir, { recursive: true, force: true }); });

async function png(p) { await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toFile(p); }

test('captureIfMissing-captured screenshot is securely wiped; nothing left behind', async () => {
  const s = new ScreenUnderstandingService();
  const shot = path.join(userDataDir, 'screenshots', 'captured.png');
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  await png(shot);
  s.captureScreenshot = async () => shot; // own capture path (normally throwaway ScreenshotHelper)

  await s.understand({
    modeId: 'x', transcript: '', userAction: 'manual_use_screen',
    captureIfMissing: true,
    providerPolicy: { __providersOverride: [], allowScreenshots: true },
  });

  assert.equal(fs.existsSync(shot), false, 'captured shot removed');
});

test('caller-supplied imagePath is NOT wiped', async () => {
  const s = new ScreenUnderstandingService();
  const user = path.join(userDataDir, 'user.png');
  await png(user);

  await s.understand({
    modeId: 'x', transcript: '', userAction: 'manual_use_screen',
    imagePaths: [user],
    providerPolicy: { __providersOverride: [], allowScreenshots: true },
  });

  assert.equal(fs.existsSync(user), true, 'caller image preserved');
  fs.rmSync(user, { force: true });
});
