// Token-replay benchmark harness: determinism, token-model fidelity, gate behaviour, and the
// "duplicates in => >= 70% fewer tokens out" budget on the REAL built modules (fake provider).
//
// Strategies under test: `shipped` (collapseNearDuplicateFrames over each request's attachment tray:
// what ships), `proposed` (a cross-turn change gate: the documented UPPER BOUND, not shipped) and
// `baseline` (today). The baseline reduction is RECORDED (t.diagnostic) but never asserted: it is
// today's behaviour, and this test must not turn into a snapshot of it.
//
// Needs `dist-electron` (the repo's test script builds first); the module-backed tests skip
// themselves when it is absent. Frames are synthetic and written only under /tmp/audit.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32, generateScenario, SCENARIOS, TRAY_SCENARIOS, trayK } from '../../../benchmarks/screen-token-replay/fixtures.mjs';
import * as T from '../../../benchmarks/screen-token-replay/tokenModel.mjs';
import { GRID_W, GRID_H, DEFAULT_GATE, decideGate, diffGrids, roiRect } from '../../../benchmarks/screen-token-replay/changeGate.mjs';
import { loadDist, runBenchmark } from '../../../benchmarks/screen-token-replay/replay.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const distRoot = path.join(root, 'dist-electron/electron');
const distBuilt = fs.existsSync(path.join(distRoot, 'services/screen/ScreenUnderstandingService.js'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const SMALL = { width: 640, height: 360 };

describe('harness determinism (seeded PRNG)', () => {
  test('mulberry32 is a pure function of its seed', () => {
    const run = (seed) => { const r = mulberry32(seed); return Array.from({ length: 8 }, () => r()); };
    assert.deepEqual(run(42), run(42));
    assert.notDeepEqual(run(42), run(43));
    assert.ok(run(42).every((v) => v >= 0 && v < 1));
  });

  test('a (scenario, size, frames, seed) tuple yields byte-identical frames and ground truth', async () => {
    for (const name of ['static_noise', 'mixed']) {
      const a = await generateScenario(name, { ...SMALL, frames: 12, seed: 7 });
      const b = await generateScenario(name, { ...SMALL, frames: 12, seed: 7 });
      assert.deepEqual(a.frames.map((f) => sha(f.png)), b.frames.map((f) => sha(f.png)), `${name}: bytes differ between runs`);
      assert.deepEqual(a.frames.map((f) => f.real), b.frames.map((f) => f.real));
    }
    const c = await generateScenario('static_noise', { ...SMALL, frames: 4, seed: 8 });
    const d = await generateScenario('static_noise', { ...SMALL, frames: 4, seed: 7 });
    assert.notEqual(sha(c.frames[1].png), sha(d.frames[1].png), 'a different seed must change the pixels');
  });

  test('noise frames differ byte-for-byte (so an exact-bytes cache misses) while a static capture repeats', async () => {
    const noisy = await generateScenario('static_noise', { ...SMALL, frames: 6, seed: 1 });
    assert.equal(new Set(noisy.frames.map((f) => sha(f.png))).size, 6);
    const still = await generateScenario('static', { ...SMALL, frames: 6, seed: 1 });
    assert.equal(new Set(still.frames.map((f) => sha(f.png))).size, 1);
  });

  test('tray scenarios: requests partition the captures, ground-truth states are deterministic', async () => {
    for (const name of TRAY_SCENARIOS) {
      const a = await generateScenario(name, { ...SMALL, frames: 6, seed: 5 });
      const b = await generateScenario(name, { ...SMALL, frames: 6, seed: 5 });
      const K = trayK(name);
      assert.equal(a.K, K);
      assert.equal(a.frames.length, 6 * K);
      assert.deepEqual(a.requests.flat(), a.frames.map((_, i) => i), `${name}: requests must tile the captures in order`);
      assert.deepEqual(a.frames.map((f) => [sha(f.png), f.state]), b.frames.map((f) => [sha(f.png), f.state]));
    }
    const dup = await generateScenario('tray_duplicates', { ...SMALL, frames: 4, seed: 5 });
    assert.equal(new Set(dup.requests[1].map((i) => sha(dup.frames[i].png))).size, 1, 'odd requests hold byte-identical captures');
    assert.ok(new Set(dup.requests[0].map((i) => sha(dup.frames[i].png))).size > 1, 'even requests hold noisy captures');
    const mixed = await generateScenario('tray_mixed', { ...SMALL, frames: 4, seed: 5 });
    assert.ok(mixed.requests.every((r) => new Set(r.map((i) => mixed.frames[i].state)).size === 2), 'tray_mixed: exactly one distinct screen per tray');
  });

  test('every scenario labels its first frame real and carries a consistent version', async () => {
    for (const name of SCENARIOS) {
      const s = await generateScenario(name, { ...SMALL, frames: 20, seed: 3 });
      assert.equal(s.frames[0].real, true, name);
      let v = 0;
      for (const f of s.frames) { if (f.real) v++; assert.equal(f.version, v, `${name} version`); }
    }
  });
});

describe('token model reproduces the vendors\' published tables', () => {
  test('Anthropic 28px patches (platform.claude.com vision, 2026-12-03)', () => {
    const std = (w, h) => T.anthropicPatchTokens(w, h);
    const hi = (w, h) => T.anthropicPatchTokens(w, h, { maxLong: 2576, maxTokens: 4784 });
    assert.deepEqual([200, 1000, 1092].map((n) => std(n, n)), [64, 1296, 1521]);
    assert.deepEqual([std(1920, 1080), std(2000, 1500), std(3840, 2160)], [1560, 1564, 1560]);
    assert.deepEqual([hi(1920, 1080), hi(2000, 1500), hi(3840, 2160)], [2691, 3888, 4784]);
  });

  test('OpenAI patch (gpt-6-astra high worked examples) and tile rules (images-vision, 2026-12-03)', () => {
    const astra = { maxDim: 65535, patchBudget: 2500, multiplier: 1.2 };
    assert.deepEqual([T.openAiPatchTokens(1024, 1024, astra), T.openAiPatchTokens(2048, 2048, astra), T.openAiPatchTokens(4096, 512, astra)], [1229, 3000, 2458]);
    assert.equal(T.openAiTileTokens(1024, 1024), 85 + 170 * 4); // short side -> 768, 2x2 tiles
    assert.equal(T.openAiTileTokens(4000, 3000, { detail: 'low' }), 85);
  });

  test('Gemini tiles (ai.google.dev image-understanding): doc example 960x540 = 6 tiles', () => {
    assert.equal(T.geminiTokens(960, 540), 6 * 258);
    assert.equal(T.geminiTokens(384, 300), 258);
  });

  test('profile ceilings are real ceilings: no shape the optimizer can emit exceeds them', () => {
    for (const profile of Object.keys(T.OPTIMIZER_PROFILES)) {
      for (const id of Object.keys(T.PROVIDER_RULES)) {
        const ceil = T.profileCeiling(id, profile);
        for (const [w, h] of [[3840, 2160], [2880, 1800], [2560, 1440], [1920, 1080], [1080, 1920], [3440, 1440]]) {
          const d = T.profileDims(profile, w, h);
          assert.ok(T.imageTokens(id, d.w, d.h) <= ceil, `${id}/${profile} ${w}x${h}`);
        }
      }
    }
  });
});

describe('change gate (pure)', () => {
  const flat = (v) => new Uint8Array(GRID_W * GRID_H).fill(v);
  const sig = (grid, hash = '0000000000000000') => ({ hash, grid });
  const hamming = (a, b) => (a === b ? 0 : 64);
  const withCells = (base, n, delta) => { const g = Uint8Array.from(base); for (let i = 0; i < n; i++) g[i] = Math.min(255, g[i] + delta); return g; };

  test('first frame is sent; clock/caret-sized noise is absorbed; a real edit and a dHash flip are sent', () => {
    const base = flat(120);
    assert.equal(decideGate(null, sig(base), hamming).send, true);
    const last = sig(base);
    assert.equal(decideGate(last, sig(withCells(base, 3, 40)), hamming).send, false, 'a clock tick (3 cells) must not send');
    assert.equal(decideGate(last, sig(withCells(base, DEFAULT_GATE.minChangedBlocks, 40)), hamming).reason, 'blocks');
    assert.equal(decideGate(last, sig(withCells(base, 6, 6)), hamming).send, false, 'sub-eps drift must not send');
    assert.equal(decideGate(last, sig(base, 'ffffffffffffffff'), hamming).reason, 'dhash');
  });

  test('diffGrids reports the bounding box of the changed cells', () => {
    const a = flat(10), b = Uint8Array.from(a);
    b[2 * GRID_W + 5] = 200; b[4 * GRID_W + 9] = 200;
    assert.deepEqual(diffGrids(a, b, 10), { count: 2, bbox: { x0: 5, y0: 2, x1: 9, y1: 4 } });
  });

  test('roiRect stays inside the frame, honours the minimum size, and refuses large regions', () => {
    const r = roiRect({ x0: 10, y0: 10, x1: 14, y1: 11 }, 1920, 1080, DEFAULT_GATE);
    assert.ok(r.left >= 0 && r.top >= 0 && r.left + r.width <= 1920 && r.top + r.height <= 1080);
    assert.ok(r.width >= DEFAULT_GATE.roiMinW && r.height >= DEFAULT_GATE.roiMinH);
    assert.equal(roiRect({ x0: 0, y0: 0, x1: 63, y1: 35 }, 1920, 1080, DEFAULT_GATE), null);
    assert.equal(roiRect(null, 1920, 1080, DEFAULT_GATE), null);
  });
});

describe('replay on the real built modules (fake provider, no network)', { skip: !distBuilt && 'dist-electron not built' }, () => {
  const workDir = path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp/audit', `token-replay-test-${process.pid}`);
  let dist;
  before(async () => {
    fs.mkdirSync(path.join(workDir, 'userData', 'screenshots'), { recursive: true });
    dist = await loadDist({ distRoot, userData: path.join(workDir, 'userData') });
  });
  after(() => { dist?.restore(); fs.rmSync(workDir, { recursive: true, force: true }); });

  const run = (scenarios) => runBenchmark({
    dist, workDir, scenarios, size: SMALL, frames: 16, seed: 99,
    strategies: [{ name: 'baseline', profile: 'balanced' }, { name: 'proposed', profile: 'balanced' }],
  });
  const runTrays = (scenarios, requests = 6) => runBenchmark({
    dist, workDir, scenarios, size: SMALL, frames: requests, seed: 99,
    strategies: [{ name: 'baseline', profile: 'balanced' }, { name: 'shipped', profile: 'balanced' }, { name: 'proposed', profile: 'balanced' }],
  });
  // Everything except wall-clock/latency/RSS/CPU: those legitimately vary run to run.
  const stable = (r) => JSON.stringify(r.rows.map((row) => ['baseline', 'proposed', 'shipped'].filter((s) => row[s]?.tokens).map((s) => [row[s].framesSent, row[s].missedReal, row[s].calls, row[s].tokens, row[s].payloadBytes > 0, row[s].gateReasons])));

  test('duplicates in => >= 70% fewer tokens with the proposed gate, for every headline provider', async (t) => {
    const res = await run(['static', 'static_noise']);
    for (const row of res.rows) {
      assert.equal(row.proposed.framesSent, 1, `${row.scenario}: one image for a screen that never changed`);
      assert.equal(row.proposed.missedReal, 0);
      for (const id of T.HEADLINE_PROVIDERS) {
        assert.ok(row.delta.proposed.tokenReductionPct[id] >= 70, `${row.scenario}/${id}: ${row.delta.proposed.tokenReductionPct[id]}%`);
      }
      // Recorded, not asserted: today's behaviour answers every capture (and re-reads a noisy screen every time).
      t.diagnostic(`${row.scenario}: baseline sent ${row.baseline.framesSent}/${row.baseline.framesIn} images, ${row.baseline.calls.answer} answer + ${row.baseline.calls.record} record calls, ${row.baseline.tokens.openai_gpt54.total} openai-est tokens; proposed ${row.proposed.tokens.openai_gpt54.total} (${row.delta.proposed.tokenReductionPct.openai_gpt54}% fewer)`);
    }
  });

  test('the gate never drops the first frame of a real change in a periodic-change session', async () => {
    const res = await run(['periodic_change']);
    assert.equal(res.rows[0].proposed.missedReal, 0);
    assert.ok(res.rows[0].proposed.framesSent >= res.rows[0].proposed.realFrames);
  });

  test('SHIPPED: >= (K-1)/K fewer attachment image tokens on tray_duplicates, for every provider rule', async (t) => {
    const res = await runTrays(['tray_duplicates', 'tray_duplicates_k3']);
    for (const row of res.rows) {
      const K = trayK(row.scenario);
      assert.equal(row.shipped.imagesAttached, row.shipped.requestsIn, `${row.scenario}: one image per request survives`);
      assert.equal(row.shipped.lostStates, 0);
      for (const id of Object.keys(T.PROVIDER_RULES)) {
        const attach = row.delta.shipped.attachImageReductionPct[id];
        assert.ok(attach >= ((K - 1) / K) * 100 - 0.05, `${row.scenario}/${id}: attachment image tokens only ${attach}% lower, wanted >= ${(((K - 1) / K) * 100).toFixed(1)}%`);
      }
      const d = row.delta.shipped;
      // Honest accounting, recorded not asserted: the record call and the answer prompt are untouched by a collapse.
      t.diagnostic(`${row.scenario} K=${K} (openai rule): attachments -${d.attachImageReductionPct.openai_gpt54}%, screen tokens (images + record) -${d.screenTokenReductionPct.openai_gpt54}%, whole turn -${d.tokenReductionPct.openai_gpt54}%; cross-turn upper bound (proposed) whole turn -${row.delta.proposed.tokenReductionPct.openai_gpt54}%`);
      assert.ok(d.screenTokenReductionPct.openai_gpt54 > 0 && d.tokenReductionPct.openai_gpt54 > 0);
    }
  });

  test('SHIPPED: a tray with one distinct screen keeps exactly the distinct screens (>= (K-2)/K fewer attachment tokens)', async () => {
    const res = await runTrays(['tray_mixed']);
    const row = res.rows[0];
    assert.equal(row.shipped.imagesAttached, row.shipped.neededImages, 'kept exactly the distinct screens');
    assert.equal(row.shipped.lostStates, 0);
    assert.ok(row.delta.shipped.attachImageReductionPct.openai_gpt54 >= (3 / 5) * 100 - 0.05);
  });

  test('SHIPPED never drops a different screen: every scenario, every sliding 5-capture tray', async () => {
    const res = await runBenchmark({ dist, workDir, scenarios: [...SCENARIOS, ...TRAY_SCENARIOS], size: SMALL, frames: 6, seed: 99, strategies: [{ name: 'shipped', profile: 'balanced' }] });
    for (const row of res.rows) {
      assert.equal(row.shipped.lostStates, 0, `${row.scenario}: collapsed away a different screen`);
      assert.equal(row.shipped.missedReal, 0, row.scenario);
      if (row.shipped.safety) assert.equal(row.shipped.newestAlwaysKept, true, `${row.scenario}: the newest capture must always survive`);
    }
  });

  test('SHIPPED collapse of 5 frames stays under a second at 1080p and 2880x1800 (local stage only)', async () => {
    for (const [width, height] of [[1920, 1080], [2880, 1800]]) {
      const s = await generateScenario('static_noise', { width, height, frames: 5, seed: 3 });
      const paths = s.frames.map((f, i) => path.join(workDir, 'userData', 'screenshots', `latency-${width}-${i}.png`));
      s.frames.forEach((f, i) => dist.volatile.putVolatileImage(paths[i], f.png));
      try {
        const t0 = performance.now();
        const r = await dist.FrameChangeGate.collapseNearDuplicateFrames(paths);
        const ms = performance.now() - t0;
        assert.deepEqual(r.kept, [paths[4]]);
        assert.ok(ms < 1000, `${width}x${height}: collapse of 5 frames took ${ms.toFixed(0)} ms`);
      } finally { paths.forEach((p) => dist.volatile.wipeVolatileImage(p)); }
    }
  });

  test('per-call image tokens stay under the profile ceiling and the replay is deterministic', async () => {
    const a = await run(['mixed']);
    const b = await run(['mixed']);
    assert.equal(stable(a), stable(b), 'two runs must agree on frames sent, calls and token counts');
    assert.equal(stable(await runTrays(['tray_mixed'])), stable(await runTrays(['tray_mixed'])), 'tray replays are deterministic too');
    for (const id of Object.keys(T.PROVIDER_RULES)) {
      assert.ok(a.rows[0].proposed.maxImageTokens[id] <= T.profileCeiling(id, 'balanced'), id);
    }
  });
});
