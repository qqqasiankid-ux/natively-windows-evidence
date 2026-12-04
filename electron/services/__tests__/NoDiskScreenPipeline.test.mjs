// Disk-trace for the screen pipeline: capture -> queue -> preview -> dHash dedupe ->
// optimizer -> vision provider -> usage preview -> cleanup. Every filesystem WRITE
// primitive is traced; the run must produce ZERO writes and leave no file anywhere
// under the (temp) userData dir or the OS temp dir namespaces older builds used.
// Covers the invariant "captured frames live only in volatile memory" with the real
// compiled modules and a mocked Electron surface. Platform-agnostic (node:path/fs only).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const dist = (...p) => pathToFileURL(path.resolve(repoRoot, 'dist-electron', 'electron', ...p)).href;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-nodisk-'));
process.env.NATIVELY_TEST_USER_DATA = userDataDir;

// A real 1600x900 PNG with structure (so dHash/JPEG have something to chew on).
async function makeFrame(seed) {
  const w = 1600, h = 900;
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    // seed 0: brightness rises left->right; seed 1 mirrors it. dHash compares horizontal neighbours, so the two differ.
    const gx = seed === 0 ? x : w - 1 - x;
    raw[i] = (gx * 255 / w) | 0; raw[i + 1] = (y * 255 / h) & 255; raw[i + 2] = (gx ^ y) & 255;
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

const DISPLAY = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1600, height: 900 } };
let currentPng;
const electronStub = {
  app: { getPath: () => userDataDir, isReady: () => true, on: () => {}, isPackaged: false },
  desktopCapturer: {
    getSources: async () => [{
      id: 'screen:0', name: 'Entire Screen', display_id: '1',
      thumbnail: { getSize: () => ({ width: 1600, height: 900 }), crop() { return this; }, toPNG: () => Buffer.from(currentPng), isEmpty: () => false },
    }],
  },
  screen: { getPrimaryDisplay: () => DISPLAY, getAllDisplays: () => [DISPLAY] },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
};

// ── write tracer ──────────────────────────────────────────────────────────────
const writes = [];
const restores = [];
function trace(obj, name, label = name) {
  const real = obj[name];
  if (typeof real !== 'function') return;
  obj[name] = function traced(...args) {
    writes.push(`${label}:${String(args[0])}`);
    return real.apply(this, args);
  };
  restores.push(() => { obj[name] = real; });
}
function traceOpen(obj, name, label) {
  const real = obj[name];
  obj[name] = function traced(p, flags, ...rest) {
    if (typeof flags === 'string' && /[wa+]/.test(flags)) writes.push(`${label}(${flags}):${String(p)}`);
    return real.call(this, p, flags, ...rest);
  };
  restores.push(() => { obj[name] = real; });
}

const originalLoad = Module._load;
let ScreenshotHelper, mods;

before(async () => {
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronStub;
    return originalLoad.call(this, request, parent, isMain);
  };
  ({ ScreenshotHelper } = await import(dist('ScreenshotHelper.js')));
  mods = {
    vol: await import(dist('services/screen/volatileImages.js')),
    hash: await import(dist('services/screen/PerceptualHash.js')),
    opt: await import(dist('services/screen/ImageOptimizer.js')),
    imageHash: await import(dist('services/screen/ImageHashService.js')),
    prepared: await import(dist('services/screen/preparedJpeg.js')),
    previews: await import(dist('services/meeting/usagePreviews.js')),
    store: await import(dist('services/screen/ScreenshotDescriptionStore.js')),
    sus: await import(dist('services/screen/ScreenUnderstandingService.js')),
  };
  for (const n of ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream', 'copyFile', 'copyFileSync', 'rename', 'renameSync', 'mkdir', 'mkdirSync', 'mkdtemp', 'mkdtempSync', 'symlink', 'symlinkSync', 'truncate', 'truncateSync']) trace(fs, n, `fs.${n}`);
  for (const n of ['writeFile', 'appendFile', 'copyFile', 'rename', 'mkdir', 'mkdtemp', 'symlink', 'truncate']) trace(fs.promises, n, `fs.promises.${n}`);
  traceOpen(fs, 'openSync', 'fs.openSync');
  traceOpen(fs, 'open', 'fs.open');
  traceOpen(fs.promises, 'open', 'fs.promises.open');
  trace(Object.getPrototypeOf(sharp()), 'toFile', 'sharp.toFile');
});

after(() => {
  Module._load = originalLoad;
  for (const r of restores.reverse()) r();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

const listTree = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }) : []);

test('capture -> preview -> dedupe -> optimize -> vision -> usage preview -> cleanup writes ZERO bytes to disk', async () => {
  // Older builds left optimizer output in <tmp>/app-vision-optimized (this machine had 398 such files
  // before the fix); the purge test below covers removing them. Here: the run must ADD nothing.
  const legacyOptDir = path.join(os.tmpdir(), 'app-vision-optimized');
  const optBefore = listTree(legacyOptDir).sort();
  const helper = new ScreenshotHelper('queue');
  const optimizer = new mods.opt.ImageOptimizer();
  const sentToProvider = [];

  // Three captures: A, A again (duplicate), B (changed).
  currentPng = await makeFrame(0);
  const a1 = await helper.takeScreenshot();
  const a2 = await helper.takeScreenshot();
  currentPng = await makeFrame(1);
  const b = await helper.takeScreenshot();
  for (const p of [a1, a2, b]) {
    assert.ok(mods.vol.isVolatileImage(p), 'frame held in memory');
    assert.equal(fs.existsSync(p), false, 'no file at the frame path');
  }

  // Preview the overlay shows.
  const preview = await helper.getImagePreview(a1);
  assert.match(preview, /^data:image\/jpeg;base64,/);

  // dHash dedupe drops the exact duplicate, keeps the changed frame.
  const kept = await mods.hash.dedupeUnchangedFrames([a1, a2, b]);
  assert.deepEqual(kept, [a1, b]);
  assert.equal(typeof (await mods.imageHash.ImageHashService.prototype.computeHash.call({}, a1)), 'string');
  assert.ok(await mods.imageHash.ImageHashService.prototype.quickHash.call({}, a1));
  assert.ok(await mods.store.hashImageFileAsync(a1));
  assert.ok(mods.store.hashImageFile(a1));

  // The provider call path: ScreenUnderstandingService -> chain -> optimizer -> provider.invoke.
  const service = new mods.sus.ScreenUnderstandingService(optimizer);
  const result = await service.understand({
    modeId: 'm', userAction: 'manual_use_screen', qualityMode: 'balanced', imagePaths: kept,
    providerPolicy: {
      __providersOverride: [{
        id: 'fake', displayName: 'Fake', isLocal: false, isConfigured: true, supportsVision: true,
        scopeAllowsScreenshots: true, hint: 'generic',
        invoke: async ({ optimized }) => {
          const b64 = await optimizer.getBase64(optimized);
          sentToProvider.push(b64.length);
          return '{"visibleSummary":"ok","extractedText":"ok","screenType":"ui"}';
        },
      }],
    },
  });
  assert.equal(result.status, 'available', JSON.stringify(result.warnings));
  assert.equal(sentToProvider.length, 1);
  assert.ok(sentToProvider[0] > 100, 'the provider received real JPEG bytes');

  // Prewarmed upload JPEG + usage preview (both decode the frame).
  const jpeg = await mods.prepared.preparedJpeg(b, { edge: 1280, quality: 80 });
  assert.ok(jpeg.length > 100);
  const usage = await mods.previews.makeUsagePreviews([a1, b]);
  assert.equal(usage.length, 2);

  // Cleanup: queue clear + optimizer clear leaves nothing held.
  await optimizer.cleanupAll();
  helper.clearQueues();
  mods.vol.wipeAllVolatileImages();
  assert.deepEqual(mods.vol.volatileImageStats(), { entries: 0, bytes: 0 });

  // THE DISK TRACE.
  assert.deepEqual(writes, [], `no filesystem write may occur on the screen path:\n${writes.join('\n')}`);
  assert.deepEqual(listTree(userDataDir), [], 'userData stays empty: no screenshots/ or extra_screenshots/ directory');
  assert.deepEqual(listTree(legacyOptDir).sort(), optBefore, 'the optimizer wrote nothing to its old temp directory');
});

test('legacy residue from older builds is zeroed and removed at start-up', async () => {
  const { purgeLegacyScreenArtifacts } = await import(dist('services/screen/legacyScreenArtifacts.js'));
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-legacy-ud-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-legacy-tmp-'));
  try {
    fs.mkdirSync(path.join(ud, 'screenshots'));
    fs.mkdirSync(path.join(ud, 'extra_screenshots'));
    fs.mkdirSync(path.join(tmp, 'app-vision-optimized'));
    fs.writeFileSync(path.join(ud, 'screenshots', 'a.png'), Buffer.alloc(1024, 1));
    fs.writeFileSync(path.join(ud, 'extra_screenshots', 'b.png'), Buffer.alloc(1024, 2));
    fs.writeFileSync(path.join(tmp, 'app-vision-optimized', 'c.jpg'), Buffer.alloc(1024, 3));
    const uuid = '123e4567-e89b-12d3-a456-426614174000';
    fs.writeFileSync(path.join(tmp, `app-ocr-${uuid}.png`), Buffer.alloc(16, 4));
    fs.writeFileSync(path.join(tmp, `ocr-${uuid}.png`), Buffer.alloc(16, 5));
    fs.writeFileSync(path.join(tmp, 'someone-elses.png'), Buffer.alloc(16, 6)); // not ours: must survive
    fs.writeFileSync(path.join(ud, 'keep.json'), '{}'); // not a screenshot dir: must survive

    const n = await purgeLegacyScreenArtifacts(ud, tmp);
    assert.equal(n, 5);
    assert.equal(fs.existsSync(path.join(ud, 'screenshots')), false);
    assert.equal(fs.existsSync(path.join(ud, 'extra_screenshots')), false);
    assert.equal(fs.existsSync(path.join(tmp, 'app-vision-optimized')), false);
    assert.equal(fs.existsSync(path.join(tmp, `app-ocr-${uuid}.png`)), false);
    assert.equal(fs.existsSync(path.join(tmp, `ocr-${uuid}.png`)), false);
    assert.ok(fs.existsSync(path.join(tmp, 'someone-elses.png')), 'foreign temp files are never touched');
    assert.ok(fs.existsSync(path.join(ud, 'keep.json')), 'non-screenshot userData is never touched');
    assert.equal(await purgeLegacyScreenArtifacts(ud, tmp), 0, 'idempotent');
  } finally {
    fs.rmSync(ud, { recursive: true, force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
