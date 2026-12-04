// FrameChangeGate: collapse near-identical screenshots WITHIN one request (the attachment tray).
//
// Frames are synthetic (benchmarks/screen-token-replay/fixtures.mjs, seeded) and live only in the
// in-memory store (volatileImages): no file is ever created. Needs dist-electron (the repo's test
// script builds first).

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateScenario } from '../../../benchmarks/screen-token-replay/fixtures.mjs';
import { DEFAULT_GATE as BENCH_GATE } from '../../../benchmarks/screen-token-replay/changeGate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const screenDir = path.join(root, 'dist-electron/electron/services/screen');
const gate = await import(pathToFileURL(path.join(screenDir, 'FrameChangeGate.js')).href);
const store = await import(pathToFileURL(path.join(screenDir, 'volatileImages.js')).href);

const { collapseNearDuplicateFrames, computeFrameSignature, decideGate, diffGrids, DEFAULT_GATE } = gate;
const SIZE = { width: 640, height: 360 };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const virtual = (name) => path.join(root, 'screenshots-virtual', `fcg-${process.pid}-${name}.png`); // names no file
const registered = [];
const put = (name, bytes) => { const p = virtual(name); store.putVolatileImage(p, bytes); registered.push(p); return p; };
after(() => { for (const p of registered) store.wipeVolatileImage(p); });

const scenarios = new Map();
async function frames(name, count) {
  const key = `${name}:${count}`;
  if (!scenarios.has(key)) scenarios.set(key, await generateScenario(name, { ...SIZE, frames: count, seed: 11 }));
  return scenarios.get(key).frames;
}
/** Tray of the given scenario frames, registered in the store under unique virtual paths. */
async function tray(name, count, indexes, tag = name) {
  const fs = await frames(name, count);
  return indexes.map((i) => put(`${tag}-${count}-${i}`, fs[i].png));
}

describe('collapse: what is dropped', () => {
  test('byte-identical captures collapse to the newest (identical shortcut, no decode needed)', async () => {
    const paths = await tray('static', 6, [0, 1, 2, 3]);
    const r = await collapseNearDuplicateFrames(paths);
    assert.deepEqual(r.kept, [paths[3]]);
    assert.deepEqual(r.dropped.map((d) => [d.path, d.duplicateOf, d.reason]), paths.slice(0, 3).map((p) => [p, paths[3], 'identical']));
  });

  test('clock tick + caret blink + codec noise collapse to the newest capture', async () => {
    const paths = await tray('static_noise', 8, [0, 1, 2, 3, 4]);
    const r = await collapseNearDuplicateFrames(paths);
    assert.deepEqual(r.kept, [paths[4]]);
    assert.ok(r.dropped.every((d) => d.reason === 'near' && d.duplicateOf === paths[4]));
    assert.equal(r.dropped.length, 4);
  });

  test('non-adjacent duplicates collapse: A, B, A -> [B, A] in the original order', async () => {
    const fs = await frames('window_switch', 14);
    assert.deepEqual([fs[4].state, fs[8].state, fs[13].state], ['0:0', '1:0', '0:0'], 'fixture drifted');
    const [a, b, a2] = await tray('window_switch', 14, [4, 8, 13]);
    const r = await collapseNearDuplicateFrames([a, b, a2]);
    assert.deepEqual(r.kept, [b, a2]);
    assert.deepEqual(r.dropped, [{ path: a, duplicateOf: a2, reason: 'near' }]);
  });
});

describe('collapse: real changes are kept', () => {
  const cases = [
    ['a new paragraph', 'periodic_change', 24, [9, 10]],
    ['a dialog opening', 'dialog_burst', 24, [7, 8]],
    ['a window switch', 'window_switch', 14, [5, 6]],
    ['a scroll step', 'scroll', 8, [3, 4]],
    ['a new typed line', 'typing', 12, [3, 4]],
  ];
  for (const [label, name, count, idx] of cases) {
    test(`${label}: both frames survive`, async () => {
      const fs = await frames(name, count);
      assert.notEqual(fs[idx[0]].state, fs[idx[1]].state, `${name}: fixture frames must differ in state`);
      const paths = await tray(name, count, idx);
      const r = await collapseNearDuplicateFrames(paths);
      assert.deepEqual(r.kept, paths, `${label} was collapsed (${JSON.stringify(r.dropped)})`);
      assert.deepEqual(r.dropped, []);
    });
  }

  test('uniform black vs uniform white are different screens (mean-luma guard; dHash alone calls them equal)', async () => {
    const solid = (v) => sharp({ create: { width: 64, height: 36, channels: 3, background: { r: v, g: v, b: v } } }).png().toBuffer();
    const black = put('black', await solid(0));
    const white = put('white', await solid(255));
    const r = await collapseNearDuplicateFrames([black, white]);
    assert.deepEqual(r.kept, [black, white]);
  });

  test('every dropped frame shows the same screen as its keeper, over every sliding tray of every scenario', async () => {
    for (const [name, count] of [['static_noise', 16], ['periodic_change', 24], ['typing', 24], ['scroll', 12], ['window_switch', 24], ['dialog_burst', 24], ['mixed', 36]]) {
      const fs = await frames(name, count);
      const paths = fs.map((f, i) => put(`${name}-${count}-${i}`, f.png));
      for (let end = 1; end <= paths.length; end++) {
        const win = paths.slice(Math.max(0, end - 5), end);
        const r = await collapseNearDuplicateFrames(win);
        const stateOf = (p) => fs[paths.indexOf(p)].state;
        for (const d of r.dropped) assert.equal(stateOf(d.path), stateOf(d.duplicateOf), `${name}: dropped a different screen at window end ${end}`);
        assert.ok(r.kept.includes(win[win.length - 1]), 'the newest capture is always kept');
      }
    }
  });
});

describe('collapse: safety', () => {
  test('0 and 1 path return immediately, even when the path does not exist', async () => {
    assert.deepEqual(await collapseNearDuplicateFrames([]), { kept: [], dropped: [] });
    assert.deepEqual(await collapseNearDuplicateFrames(['/no/such/frame.png']), { kept: ['/no/such/frame.png'], dropped: [] });
  });

  test('an unreadable path and a non-image are ALWAYS kept, alongside real duplicates', async () => {
    const [a, a2] = await tray('static_noise', 4, [0, 1]);
    const garbage = put('garbage', Buffer.from('definitely not an image'));
    const garbage2 = put('garbage2', Buffer.from('definitely not an image')); // identical bytes: still both kept
    const missing = virtual('missing-never-registered');
    const r = await collapseNearDuplicateFrames([missing, garbage, a, garbage2, a2]);
    assert.deepEqual(r.kept, [missing, garbage, garbage2, a2]);
    assert.deepEqual(r.dropped.map((d) => d.path), [a]);
  });

  test('more than 5 paths are left untouched (work is capped)', async () => {
    const [p] = await tray('static', 2, [0]);
    const six = Array(6).fill(p);
    assert.deepEqual(await collapseNearDuplicateFrames(six), { kept: six, dropped: [] });
  });

  test('buffers held by the store are never mutated or wiped', async () => {
    const paths = await tray('static_noise', 4, [0, 1, 2]);
    const before = paths.map((p) => sha(store.readVolatileImage(p)));
    await collapseNearDuplicateFrames(paths);
    assert.deepEqual(paths.map((p) => sha(store.readVolatileImage(p))), before);
    assert.ok(paths.every((p) => store.isVolatileImage(p)), 'collapse must not wipe frames');
  });

  test('never throws on garbage input', async () => {
    const inputs = [undefined, null, 'x', 42, {}, [null, undefined], [1, 2], ['', ''], [{}, []], ['/', '/'], [path.join(root, 'package.json'), path.join(root, 'package.json')], ['\u0000', 'a\u0000b'], Array(5).fill('x'.repeat(5000))];
    for (const input of inputs) {
      const r = await collapseNearDuplicateFrames(input); // a throw fails the test
      assert.ok(Array.isArray(r.kept) && Array.isArray(r.dropped));
    }
    const [a] = await tray('static', 2, [0]);
    await collapseNearDuplicateFrames([a, a], { gate: null });
    await collapseNearDuplicateFrames([a, a], { gate: { dhashThreshold: Number.NaN } });
  });

  test('deterministic: the same tray gives the same answer every time', async () => {
    const paths = await tray('mixed', 36, [20, 21, 22, 23, 24], 'det');
    const first = await collapseNearDuplicateFrames(paths);
    for (let i = 0; i < 3; i++) assert.deepEqual(await collapseNearDuplicateFrames(paths), first);
  });

  test('an undefined / NaN / non-number override never loosens the gate', async () => {
    const paths = await tray('periodic_change', 24, [9, 10]);
    for (const bad of [{ dhashThreshold: undefined }, { minChangedBlocks: Number.NaN }, { blockEps: '99' }, { lumaEps: null }, { dhashThreshold: Infinity, minChangedBlocks: undefined }]) {
      const r = await collapseNearDuplicateFrames(paths, { gate: bad });
      assert.deepEqual(r.kept, paths, `override ${JSON.stringify(bad)} dropped a real change`);
    }
  });

  test('gate options override the defaults (a loosened gate collapses a real change)', async () => {
    const paths = await tray('periodic_change', 24, [9, 10]);
    const loose = await collapseNearDuplicateFrames(paths, { gate: { dhashThreshold: 64, minChangedBlocks: 1e9, lumaEps: 255 } });
    assert.deepEqual(loose.kept, [paths[1]]);
  });
});

describe('signature and gate primitives', () => {
  test('computeFrameSignature: shape, determinism, input untouched', async () => {
    const [png] = (await frames('static_noise', 2)).map((f) => f.png);
    const before = sha(png);
    const a = await computeFrameSignature(png);
    const b = await computeFrameSignature(png);
    assert.match(a.hash, /^[0-9a-f]{16}$/);
    assert.equal(a.grid.length, 64 * 36);
    assert.ok(a.meanLuma > 0 && a.meanLuma < 255);
    assert.deepEqual(a, b);
    assert.equal(sha(png), before, 'the caller owns the input buffer');
    await assert.rejects(() => computeFrameSignature(Buffer.from('nope')));
  });

  test('decideGate: first / dhash / blocks / luma / unchanged', () => {
    const grid = new Uint8Array(64 * 36).fill(100);
    const sig = (over = {}) => ({ hash: '0000000000000000', grid: Uint8Array.from(grid), meanLuma: 100, ...over });
    assert.equal(decideGate(null, sig()).reason, 'first');
    assert.equal(decideGate(sig(), sig()).send, false);
    assert.equal(decideGate(sig(), sig({ hash: 'ffffffffffffffff' })).reason, 'dhash');
    const moved = Uint8Array.from(grid); for (let i = 0; i < DEFAULT_GATE.minChangedBlocks; i++) moved[i] += DEFAULT_GATE.blockEps + 1;
    assert.equal(decideGate(sig(), sig({ grid: moved })).reason, 'blocks');
    const fewer = Uint8Array.from(grid); for (let i = 0; i < DEFAULT_GATE.minChangedBlocks - 1; i++) fewer[i] += 40;
    assert.equal(decideGate(sig(), sig({ grid: fewer })).send, false, 'a clock-tick-sized change must not send');
    assert.equal(decideGate(sig(), sig({ meanLuma: 100 + DEFAULT_GATE.lumaEps + 0.5 })).reason, 'luma');
    assert.deepEqual(diffGrids(grid, moved, DEFAULT_GATE.blockEps).bbox, { x0: 0, y0: 0, x1: DEFAULT_GATE.minChangedBlocks - 1, y1: 0 });
  });

  test('the shipped thresholds equal the benchmark gate they were tuned with', () => {
    for (const k of ['dhashThreshold', 'blockEps', 'minChangedBlocks']) assert.equal(DEFAULT_GATE[k], BENCH_GATE[k], k);
    assert.equal(Object.isFrozen(DEFAULT_GATE), true);
  });
});
