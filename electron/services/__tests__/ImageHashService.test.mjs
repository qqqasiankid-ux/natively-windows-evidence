// ImageHashService — perceptual hash output shape + correctness.
// Pure Node (no electron); runs on built dist-electron output.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const mod = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/screen/ImageHashService.js')).href);

test('computeHash returns packed 64-hex-char hash; identical images match; NOT ASCII 0/1 hex', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihs-'));
  try {
    const p1 = path.join(dir, 'a.png');
    const p2 = path.join(dir, 'b.png');
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 12, g: 34, b: 56 } } })
      .composite([{ input: await sharp({ create: { width: 32, height: 64, channels: 3, background: { r: 250, g: 250, b: 250 } } }).png().toBuffer(), left: 32, top: 0 }])
      .png().toFile(p1);
    await sharp(p1).png().toFile(p2); // re-encode same pixels

    const svc = new mod.ImageHashService();
    const h1 = await svc.computeHash(p1);
    const h2 = await svc.computeHash(p2);

    assert.match(h1, /^[0-9a-f]{64}$/, `expected 64-hex packed hash, got len ${h1.length}`);
    assert.equal(h1.length, 64);
    assert.equal(h1, h2, 'identical pixels -> identical hash');
    // Regression for buggy `Buffer.from(hash,'binary').toString('hex')`:
    assert.ok(!h1.includes('3031'), 'not ASCII 0/1 hex');
    assert.ok(/^[0-9a-f]+$/.test(h1));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('quickHash still works', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihs-'));
  try {
    const p = path.join(dir, 'x.png');
    await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toFile(p);
    const svc = new mod.ImageHashService();
    assert.match(await svc.quickHash(p), /^[0-9a-f]{32}$/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
