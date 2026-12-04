// In-memory screen-frame store: copy-out semantics, zeroing, bounded memory, the fs facade,
// and secureWipe* recognising stored frames. Pure node:fs/path; identical on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (...p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron', ...p)).href;
const vol = await import(dist('services/screen/volatileImages.js'));
const imageFsMod = await import(dist('services/screen/imageFs.js'));
const imageFs = imageFsMod.default?.default ?? imageFsMod.default; // CJS bundle: module.exports = { default }
const wipe = await import(dist('services/secureWipe.js'));

const p = (name) => path.join(os.tmpdir(), 'vol-test', name);
const clean = () => vol.wipeAllVolatileImages();

test('readers get a private copy; zeroing it does not damage the stored frame', async () => {
  clean();
  vol.putVolatileImage(p('a.png'), Buffer.from([1, 2, 3, 4]));
  const first = await vol.readImageBytes(p('a.png'));
  first.fill(0);
  assert.deepEqual([...(await vol.readImageBytes(p('a.png')))], [1, 2, 3, 4]);
  assert.deepEqual([...vol.readImageBytesSync(p('a.png'))], [1, 2, 3, 4]);
  clean();
});

test('put copies by default; adopt takes ownership and wipe zeroes the adopted buffer in place', () => {
  clean();
  const src = Buffer.from([9, 9, 9]);
  vol.putVolatileImage(p('copy.png'), src);
  src.fill(0);
  assert.deepEqual([...vol.readVolatileImage(p('copy.png'))], [9, 9, 9], 'default put keeps its own copy');

  const owned = Buffer.from([7, 7, 7]);
  vol.putVolatileImage(p('own.png'), owned, { adopt: true });
  assert.equal(vol.wipeVolatileImage(p('own.png')), true);
  assert.deepEqual([...owned], [0, 0, 0], 'the adopted buffer itself was zeroed');
  assert.equal(vol.isVolatileImage(p('own.png')), false);
  assert.equal(vol.wipeVolatileImage(p('own.png')), false, 'second wipe is a no-op');
  clean();
});

test('replacing an entry zeroes the old bytes; stats track entries and bytes', () => {
  clean();
  const first = Buffer.alloc(10, 5);
  vol.putVolatileImage(p('r.png'), first, { adopt: true });
  vol.putVolatileImage(p('r.png'), Buffer.alloc(4, 6));
  assert.deepEqual([...first], new Array(10).fill(0));
  assert.deepEqual(vol.volatileImageStats(), { entries: 1, bytes: 4 });
  clean();
  assert.deepEqual(vol.volatileImageStats(), { entries: 0, bytes: 0 });
});

test('bounded: more than VOLATILE_MAX_ENTRIES evicts (and zeroes) the OLDEST first', () => {
  clean();
  const oldest = Buffer.alloc(8, 1);
  vol.putVolatileImage(p('0.png'), oldest, { adopt: true });
  for (let i = 1; i <= vol.VOLATILE_MAX_ENTRIES; i++) vol.putVolatileImage(p(`${i}.png`), Buffer.alloc(8, 2));
  assert.equal(vol.volatileImageStats().entries, vol.VOLATILE_MAX_ENTRIES);
  assert.equal(vol.isVolatileImage(p('0.png')), false, 'oldest evicted');
  assert.deepEqual([...oldest], new Array(8).fill(0), 'and zeroed');
  assert.ok(vol.isVolatileImage(p(`${vol.VOLATILE_MAX_ENTRIES}.png`)), 'newest kept');
  clean();
});

test('bounded: a frame larger than the byte budget evicts older ones but is itself kept', () => {
  clean();
  vol.putVolatileImage(p('small.png'), Buffer.alloc(16, 1));
  vol.putVolatileImage(p('huge.png'), Buffer.alloc(vol.VOLATILE_MAX_BYTES + 1, 2), { adopt: true });
  assert.equal(vol.isVolatileImage(p('small.png')), false);
  assert.ok(vol.isVolatileImage(p('huge.png')), 'the frame being added is never the one dropped');
  clean();
});

test('stat / exists / header helpers answer for stored frames and fall through for real files', async () => {
  clean();
  vol.putVolatileImage(p('s.png'), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(100, 1)]));
  assert.equal(vol.imageExists(p('s.png')), true);
  assert.equal((await vol.statImage(p('s.png'))).size, 104);
  assert.equal(vol.statImageSync(p('s.png')).isFile(), true);
  assert.deepEqual([...vol.readImageHeaderSync(p('s.png'), 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual([...(await vol.readImageHeader(p('s.png'), 4))], [0x89, 0x50, 0x4e, 0x47]);

  const real = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vol-real-')), 'f.bin');
  fs.writeFileSync(real, Buffer.from([1, 2, 3, 4, 5]));
  try {
    assert.equal(vol.imageExists(real), true);
    assert.equal((await vol.statImage(real)).size, 5);
    assert.deepEqual([...(await vol.readImageBytes(real))], [1, 2, 3, 4, 5]);
    assert.deepEqual([...(await vol.readImageHeader(real, 3))], [1, 2, 3]);
    assert.equal(vol.imageExists(p('missing.png')), false);
    await assert.rejects(() => vol.statImage(p('missing.png')), /ENOENT/);
  } finally { fs.rmSync(path.dirname(real), { recursive: true, force: true }); clean(); }
});

test('imageFs facade: stored frames answer existsSync/statSync/readFile(+encoding); everything else is the real fs', async () => {
  clean();
  vol.putVolatileImage(p('f.png'), Buffer.from('hello'));
  assert.equal(imageFs.existsSync(p('f.png')), true);
  assert.equal(imageFs.statSync(p('f.png')).isFile(), true);
  assert.equal(imageFs.statSync(p('f.png')).size, 5);
  assert.equal((await imageFs.promises.readFile(p('f.png'))).toString(), 'hello');
  assert.equal(await imageFs.promises.readFile(p('f.png'), 'base64'), Buffer.from('hello').toString('base64'));
  assert.equal(await imageFs.promises.readFile(p('f.png'), { encoding: 'utf8' }), 'hello');
  assert.equal(imageFs.readFileSync(p('f.png'), 'utf8'), 'hello');
  assert.equal((await imageFs.promises.stat(p('f.png'))).size, 5);
  // not stored -> real behaviour, including its errors
  assert.equal(imageFs.existsSync(p('nope.png')), false);
  assert.throws(() => imageFs.statSync(p('nope.png')), /ENOENT/);
  await assert.rejects(() => imageFs.promises.readFile(p('nope.png')), /ENOENT/);
  assert.equal(imageFs.existsSync(os.tmpdir()), true);
  assert.equal(typeof imageFs.mkdtempSync, 'function', 'other fs members pass through');
  clean();
});

test('secureWipeFile / secureWipeFileSync zero and drop a stored frame; real files still get zero+unlink', async () => {
  clean();
  const a = Buffer.alloc(6, 3);
  vol.putVolatileImage(p('w1.png'), a, { adopt: true });
  assert.equal(await wipe.secureWipeFile(p('w1.png')), true);
  assert.deepEqual([...a], new Array(6).fill(0));
  assert.equal(vol.isVolatileImage(p('w1.png')), false);

  vol.putVolatileImage(p('w2.png'), Buffer.alloc(6, 3));
  assert.equal(wipe.secureWipeFileSync(p('w2.png')), true);
  assert.equal(vol.isVolatileImage(p('w2.png')), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vol-wipe-'));
  const f = path.join(dir, 'x.png');
  fs.writeFileSync(f, Buffer.alloc(32, 8));
  assert.equal(await wipe.secureWipeFile(f), true);
  assert.equal(fs.existsSync(f), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('state is shared through globalThis so every bundled copy of the module sees one store', () => {
  clean();
  vol.putVolatileImage(p('g.png'), Buffer.from('x'));
  const state = globalThis[Symbol.for('natively.volatileImages.v1')];
  assert.ok(state && state.store instanceof Map);
  assert.equal(state.store.size, 1);
  clean();
});

test('bounded: derived frames (optimizer outputs, crops) are evicted BEFORE the user\'s own captures', () => {
  clean();
  const primary = Buffer.alloc(8, 7);
  vol.putVolatileImage(p('primary.png'), primary, { adopt: true }); // the OLDEST entry, a real capture
  for (let i = 0; i < vol.VOLATILE_MAX_ENTRIES + 10; i++) vol.putVolatileImage(p(`d${i}.jpg`), Buffer.alloc(8, 1), { derived: true });
  assert.ok(vol.isVolatileImage(p('primary.png')), 'a long run of derived outputs must not push the attached screenshot out');
  assert.deepEqual([...primary], new Array(8).fill(7), 'and it is untouched');
  assert.equal(vol.volatileImageStats().entries, vol.VOLATILE_MAX_ENTRIES);
  assert.equal(vol.isVolatileImage(p('d0.jpg')), false, 'the oldest derived entry went first');
  // with nothing derived left, the oldest primary is the one to go
  for (let i = 0; i < vol.VOLATILE_MAX_ENTRIES; i++) vol.putVolatileImage(p(`c${i}.png`), Buffer.alloc(8, 2));
  assert.equal(vol.isVolatileImage(p('primary.png')), false);
  clean();
});
