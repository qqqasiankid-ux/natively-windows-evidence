import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const mod = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/secureWipe.js')).href);

test('zeroBuffer zeroes in place; safe on null/undefined', () => {
  const b = Buffer.from([1, 2, 3, 255]);
  mod.zeroBuffer(b);
  assert.deepEqual([...b], [0, 0, 0, 0]);
  mod.zeroBuffer(null); mod.zeroBuffer(undefined); // no throw
  const u = new Uint8Array([9, 9]); mod.zeroBuffer(u); assert.deepEqual([...u], [0, 0]);
});

test('secureWipeFile zeroes then removes; returns true; no throw on missing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wipe-'));
  try {
    const p = path.join(dir, 'secret.png');
    await fs.writeFile(p, Buffer.from([0xde, 0xad, 0xbe, 0xef, 0xff, 0x00, 0x11]));
    assert.equal(await mod.secureWipeFile(p), true);
    await assert.rejects(fs.access(p)); // gone
    assert.equal(await mod.secureWipeFile(p), true); // already gone, no throw
    assert.equal(await mod.secureWipeFile(path.join(dir, 'nope')), true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('secureWipeFile on large file removes it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wipe-'));
  try {
    const p = path.join(dir, 'big');
    await fs.writeFile(p, Buffer.alloc(3 * 1024 * 1024, 0xab));
    assert.equal(await mod.secureWipeFile(p), true);
    assert.equal(await fs.access(p).then(() => false).catch(() => true), true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('secureWipeFileSync removes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wipe-'));
  try {
    const p = path.join(dir, 'x');
    await fs.writeFile(p, Buffer.alloc(10, 1));
    assert.equal(mod.secureWipeFileSync(p), true);
    assert.equal(mod.secureWipeFileSync(p), true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
