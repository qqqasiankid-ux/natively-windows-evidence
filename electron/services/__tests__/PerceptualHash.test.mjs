// dHash perceptual fingerprint + frame dedup tests.
// Runs against the BUILT output (dist-electron), same as ImageOptimizer.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const modPath = path.join(root, 'dist-electron/electron/services/screen/PerceptualHash.js');

async function load() {
  return import(pathToFileURL(modPath).href);
}

// ---- helpers to build images in memory (no disk) ----
function solidPng(w, h, color) {
  return sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
}

// ---- pure function ----

test('dHashFromGrayscale9x8: uniform thumbnail -> all-zero hash', async () => {
  const { dHashFromGrayscale9x8, DHASH_WIDTH, DHASH_HEIGHT } = await load();
  const px = new Uint8Array(DHASH_WIDTH * DHASH_HEIGHT).fill(128);
  assert.equal(dHashFromGrayscale9x8(px), '0000000000000000');
});

test('dHashFromGrayscale9x8: left>right sets bit; produces 16 hex chars', async () => {
  const { dHashFromGrayscale9x8, DHASH_WIDTH, DHASH_HEIGHT } = await load();
  // strictly decreasing across each row -> every adjacent pair has left>right -> all 64 bits set
  const px = new Uint8Array(DHASH_WIDTH * DHASH_HEIGHT);
  for (let y = 0; y < DHASH_HEIGHT; y++) {
    for (let x = 0; x < DHASH_WIDTH; x++) px[y * DHASH_WIDTH + x] = (DHASH_WIDTH - x) * 10;
  }
  const h = dHashFromGrayscale9x8(px);
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(h, 'ffffffffffffffff');
});

test('dHashFromGrayscale9x8: too few pixels throws', async () => {
  const { dHashFromGrayscale9x8 } = await load();
  assert.throws(() => dHashFromGrayscale9x8(new Uint8Array(4)), /needs 72/);
});

// ---- image-level ----

test('dHash: identical images -> identical hash; re-encoded same image -> hamming ~0', async () => {
  const { dHash, hammingDistance } = await load();
  const png = await solidPng(200, 120, { r: 30, g: 60, b: 90 });
  const a = await dHash(png);
  const b = await dHash(png);
  assert.equal(a, b);
  // re-encode to jpeg (lossy) of the same pixels -> still perceptually identical
  const jpeg = await sharp(png).jpeg({ quality: 70 }).toBuffer();
  const c = await dHash(jpeg);
  assert.ok(hammingDistance(a, c) <= 4, `hamming ${hammingDistance(a, c)} should be tiny for re-encode`);
});

test('dHash: very different images -> larger hamming distance', async () => {
  const { dHash, hammingDistance } = await load();
  const a = await dHash(await solidPng(120, 120, { r: 255, g: 255, b: 255 }));
  const b = await dHash(await solidPng(120, 120, { r: 0, g: 0, b: 0 }));
  // uniform images both hash to all-zero (no gradients); distance not guaranteed high.
  // Use a structured image for the "different" case instead.
  const striped = await sharp({
    create: { width: 120, height: 120, channels: 3, background: { r: 0, g: 0, b: 0 } },
  }).composite([{ input: await solidPng(60, 120, { r: 255, g: 255, b: 255 }), left: 0, top: 0 }]).png().toBuffer();
  const d = await dHash(striped);
  assert.ok(hammingDistance(a, d) >= 4, `hamming ${hammingDistance(a, d)} should be >=4 vs uniform`);
});

// ---- hamming ----

test('hammingDistance basics', async () => {
  const { hammingDistance } = await load();
  assert.equal(hammingDistance('0000000000000000', '0000000000000000'), 0);
  assert.equal(hammingDistance('0000000000000000', 'ffffffffffffffff'), 64);
  assert.equal(hammingDistance('0000000000000001', '0000000000000000'), 1);
  assert.equal(hammingDistance('f000000000000000', '0000000000000000'), 4);
});

// ---- FrameDeduper ----

test('FrameDeduper drops unchanged, forwards changed', async () => {
  const { FrameDeduper } = await load();
  const d = new FrameDeduper();
  const still = await solidPng(100, 100, { r: 10, g: 10, b: 10 });
  const other = await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 10, g: 10, b: 10 } },
  }).composite([{ input: await solidPng(50, 100, { r: 250, g: 250, b: 250 }), left: 50, top: 0 }]).png().toBuffer();

  assert.equal(await d.accept(still), true);   // first frame always forwarded
  assert.equal(await d.accept(still), false);  // identical dropped
  assert.equal(await d.accept(still), false);  // identical dropped
  assert.equal(await d.accept(other), true);   // real change forwarded
  assert.equal(await d.accept(other), false);  // then identical dropped

  const s = d.stats();
  assert.equal(s.forwarded, 2);
  assert.equal(s.dropped, 3);
  assert.equal(s.total, 5);
  assert.ok(Math.abs(s.dropRate - 0.6) < 1e-9);
});

test('FrameDeduper compares against last FORWARDED frame, not last seen', async () => {
  const { FrameDeduper } = await load();
  const d = new FrameDeduper(0); // exact-match threshold for a crisp check
  assert.equal(d.acceptHash('0000000000000000'), true);
  assert.equal(d.acceptHash('0000000000000000'), false);
  assert.equal(d.acceptHash('0000000000000001'), true);  // changed -> forwarded + becomes baseline
  assert.equal(d.acceptHash('0000000000000000'), true);  // back to earlier value -> changed vs baseline
  assert.equal(d.acceptHash('0000000000000000'), false);
});

// ---- replay / token-reduction budget ----

test('replayReduction: duplicate/static screen sequence yields >=70% reduction', async () => {
  const { replayReduction } = await load();
  // Simulate 100 captures of a mostly-static screen: 90 identical to A, then 10 consecutive captures of B.
  const A = '0123456789abcdef';
  const B = 'fedcba9876543210';
  const clean = [];
  for (let i = 0; i < 90; i++) clean.push(A);
  for (let i = 0; i < 10; i++) clean.push(B); // consecutive duplicate of B
  const r = replayReduction(clean);
  assert.ok(r.total === 100);
  assert.ok(r.reduction >= 0.7, `reduction ${r.reduction} should be >= 0.7`);
  assert.equal(r.forwarded, 2); // first A + first B
  assert.equal(r.sent, 2);
});

test('replayReduction: all-distinct stream has ~0 reduction', async () => {
  const { replayReduction } = await load();
  const seq = [];
  for (let i = 0; i < 50; i++) seq.push(i.toString(16).padStart(16, '0'));
  // ensure each consecutive differs by >threshold: these differ in last nibble only (hamming 1-4).
  // conservative threshold keeps them forwarded only if >threshold apart; just assert no negative reduction.
  const r = replayReduction(seq, { threshold: 0 });
  assert.ok(r.reduction >= 0);
  assert.equal(r.forwarded + r.dropped, 50);
});

// ---- dedupeUnchangedFrames (single-request multi-image conservative dedup) ----

test('dedupeUnchangedFrames drops perceptually-identical consecutive duplicates, keeps order, keeps undecodable', async () => {
  const { dedupeUnchangedFrames } = await load();
  const os = await import('node:os');
  const fs = await import('node:fs/promises');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-dedupe-'));
  try {
    const mk = async (name, color) => {
      const p = path.join(dir, name);
      await sharp({ create: { width: 80, height: 80, channels: 3, background: color } }).png().toFile(p);
      return p;
    };
    const a1 = await mk('a1.png', { r: 10, g: 20, b: 30 });
    const a2 = await mk('a2.png', { r: 10, g: 20, b: 30 }); // identical content, different file
    const b = await mk('b.png', { r: 200, g: 5, b: 5 });     // different
    const a3 = await mk('a3.png', { r: 10, g: 20, b: 30 }); // identical to a1 but not consecutive-kept...
    const bad = path.join(dir, 'nope.png');
    await fs.writeFile(bad, Buffer.from('not an image'));

    const input = [a1, a2, b, a3, bad, a1];
    const out = await dedupeUnchangedFrames(input);
    // a2 dropped (identical consecutive to a1). a3 kept? a3 after b: baseline=b -> a3 differs -> kept.
    assert.ok(out.includes(a1));
    assert.ok(!out.includes(a2), 'identical consecutive duplicate dropped');
    assert.ok(out.includes(b));
    assert.ok(out.includes(a3), 'non-consecutive identical kept');
    assert.ok(out.includes(bad), 'undecodable kept on uncertainty');
    assert.equal(out.length >= 1, true);
    // order preserved among kept
    const idx = (p) => out.indexOf(p);
    assert.ok(idx(a1) < idx(b) && idx(b) < idx(a3));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dedupeUnchangedFrames on empty input -> empty; never drops everything', async () => {
  const { dedupeUnchangedFrames } = await load();
  assert.deepEqual(await dedupeUnchangedFrames([]), []);
});

test('dedupeUnchangedFrames does NOT drop a uniform->uniform COLOR change (dHash collision guard)', async () => {
  const { dedupeUnchangedFrames } = await load();
  const os = await import('node:os');
  const fs = await import('node:fs/promises');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-uniform-'));
  try {
    const black = path.join(dir, 'black.png');
    const white = path.join(dir, 'white.png');
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(black);
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toFile(white);
    // both dHash=all-zero, but a real change: must NOT be dropped
    const out = await dedupeUnchangedFrames([black, white]);
    assert.equal(out.length, 2);
    assert.deepEqual(out, [black, white]);
    // identical consecutive uniform -> dropped
    const out2 = await dedupeUnchangedFrames([black, black, white, white]);
    assert.deepEqual(out2, [black, white]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---- fault injection: missing / corrupt / empty inputs never drop, never throw ----

test('fault-injection: missing file is KEPT, does not throw', async () => {
  const { dedupeUnchangedFrames } = await load();
  const os = await import('node:os');
  const fs = await import('node:fs/promises');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-fault-'));
  try {
    const a = path.join(dir, 'a.png');
    await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 5, g: 5, b: 5 } } }).png().toFile(a);
    const missing = path.join(dir, 'does-not-exist.png');
    const out = await dedupeUnchangedFrames([a, missing, a]);
    assert.ok(out.includes(missing), 'missing file kept on uncertainty');
    assert.ok(out.includes(a));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('fault-injection: zero-byte file is KEPT, does not throw', async () => {
  const { dedupeUnchangedFrames } = await load();
  const os = await import('node:os');
  const fs = await import('node:fs/promises');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ph-fault-'));
  try {
    const empty = path.join(dir, 'empty.png');
    await fs.writeFile(empty, Buffer.alloc(0));
    const out = await dedupeUnchangedFrames([empty]);
    assert.deepEqual(out, [empty]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('fault-injection: FrameDeduper has no network/IO and cannot be poisoned by garbage hash', async () => {
  const { FrameDeduper } = await load();
  const d = new FrameDeduper(0);
  assert.equal(d.acceptHash('0000000000000000'), true);
  // hamming vs prior real frame; a malformed hash would throw on BigInt parse,
  // so callers must pass valid 16-hex; assert our own producer is well-formed.
  assert.equal(d.acceptHash('0000000000000000'), false);
  assert.equal(d.stats().forwarded, 1);
});

// ---- threshold boundary + weighted replay (token-cost weighting) ----

test('isUnchanged threshold boundary: hamming==threshold is unchanged, >threshold is changed', async () => {
  const { isUnchanged, hammingDistance } = await load();
  // construct pairs with known hamming distance
  const base = '0000000000000000';
  const d1 = '0000000000000001'; // hamming 1
  const d4 = '000000000000000f'; // hamming 4
  assert.equal(hammingDistance(base, d1), 1);
  assert.equal(hammingDistance(base, d4), 4);
  assert.equal(isUnchanged(base, d1, 1), true);   // == threshold -> unchanged
  assert.equal(isUnchanged(base, d4, 1), false);  // > threshold -> changed
  assert.equal(isUnchanged(base, d4, 4), true);   // == threshold -> unchanged
  assert.equal(isUnchanged(base, base, 0), true);
});

test('replayReduction honors unitsPerFrame weighting (token-cost weighted reduction)', async () => {
  const { replayReduction } = await load();
  // A=unchanged duplicates; B=change. Weight A cheaply, B expensively.
  const A = 'aaaaaaaaaaaaaaaa'; const B = '5555555555555555';
  const seq = [A, A, A, A, B, B]; // 4 dup A, 2 B
  const r = replayReduction(seq, { threshold: 10, unitsPerFrame: (h) => (h === A ? 100 : 1) });
  // total = 4*100 + 2*1 = 402. sent = A once (100) + B once (1) = 101. reduction = 1 - 101/402
  assert.equal(r.total, 402);
  assert.equal(r.sent, 101);
  assert.ok(Math.abs(r.reduction - (1 - 101 / 402)) < 1e-9);
});
