// OcrProvider hygiene. OCR used to write a temp PNG to os.tmpdir() (both for
// recognizeBuffer and for the downscaled copy of a large screenshot). It now
// works on bytes only: nothing is written, so there is nothing to wipe.
// This tests hygiene only (no recognition: tesseract needs its language data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const vol = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/screen/volatileImages.js')).href);
const mod = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/screen/OcrProvider.js')).href);

const OK = { text: 'x', lines: [], confidence: 1, provider: 'stub', durationMs: 0 };

class StubAdapter extends mod.TesseractOcrAdapter {
  got = null;
  async recognizeBuffer(b) { this.got = Buffer.from(b); return OK; }
}

const tmpOcr = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('ocr-') && f.endsWith('.png') || f.startsWith('app-ocr-') && f.endsWith('.png'));

test('recognize(path) of an in-memory frame hands the bytes straight over; no temp file, no write', async () => {
  const before = tmpOcr();
  const a = new StubAdapter();
  const frame = path.join(os.tmpdir(), 'app-vision-optimized', 'frame-under-test.png');
  vol.putVolatileImage(frame, Buffer.alloc(32, 5));
  const writes = [];
  const real = fs.promises.writeFile;
  fs.promises.writeFile = async (p, ...r) => { writes.push(String(p)); throw new Error('ENOSPC'); };
  try {
    await a.recognize(frame);
    assert.ok(a.got && a.got.equals(Buffer.alloc(32, 5)), 'recognizer received the frame bytes');
    assert.deepEqual(writes, [], 'nothing written');
    assert.deepEqual(tmpOcr(), before, 'no temp left');
  } finally { fs.promises.writeFile = real; vol.wipeVolatileImage(frame); }
});

test('static guard: OcrProvider never touches the filesystem for image bytes', () => {
  const src = fs.readFileSync(path.resolve(repoRoot, 'electron/services/screen/OcrProvider.ts'), 'utf8');
  assert.doesNotMatch(src, /tmpdir\(\)|writeFile|\.toFile\(|createWriteStream/);
});
