#!/usr/bin/env node
// Deterministic screen -> vision-LLM token replay benchmark.
//
//   NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js   # once, builds dist-electron
//   node scripts/bench-token-replay.mjs [--frames=60] [--size=1920x1080] [--seed=1337]
//        [--scenarios=static,static_noise,...,tray_duplicates,tray_duplicates_k3,tray_mixed]
//        [--strategies=baseline,proposed,shipped[,batch_dedupe]]
//        [--profile=balanced|fast|technical|best] [--no-roi] [--prepass] [--min-blocks=8]
//        [--dhash=6] [--json=<path>] [--print-json] [--assert]
//
// Strategies: baseline = today; shipped = collapseNearDuplicateFrames over each request's attachment
// tray (older near-identical captures dropped, newest kept: the shipped change); proposed = a
// cross-turn change gate (documented UPPER BOUND, not shipped); batch_dedupe = the existing dHash dedupe.
// Tray scenarios count REQUESTS with --frames (each carries K captures).
//
// What is REAL: the built ImageOptimizer, ScreenUnderstandingService (hash, cache, prompts,
// fallback chain), preparedJpeg and PerceptualHash code, plus sharp. What is FAKE: the provider
// (counts tokens with the published formulas; nothing leaves the process). Frames are synthetic,
// generated in memory, and written only under the work dir (default /tmp/audit/token-replay).
// See benchmarks/screen-token-replay/README.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, TRAY_SCENARIOS, trayK } from '../benchmarks/screen-token-replay/fixtures.mjs';
import { PROVIDER_RULES, HEADLINE_PROVIDERS, profileCeiling, OPTIMIZER_PROFILES } from '../benchmarks/screen-token-replay/tokenModel.mjs';
import { loadDist, runBenchmark, formatTables, DEFAULT_ASSUMPTIONS } from '../benchmarks/screen-token-replay/replay.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
if (args.help) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

const [width, height] = String(args.size || '1920x1080').split('x').map(Number);
const frames = Number(args.frames || 60);
const seed = Number(args.seed || 1337);
const profile = String(args.profile || 'balanced');
if (!(width > 0 && height > 0 && frames > 0 && OPTIMIZER_PROFILES[profile])) { console.error('bad --size/--frames/--profile'); process.exit(2); }
const KNOWN = [...SCENARIOS, ...TRAY_SCENARIOS];
const scenarios = String(args.scenarios || KNOWN.join(',')).split(',');
for (const s of scenarios) if (!KNOWN.includes(s)) { console.error(`unknown scenario ${s}; known: ${KNOWN.join(', ')}`); process.exit(2); }
const strategyNames = String(args.strategies || 'baseline,proposed,shipped').split(',');
for (const s of strategyNames) if (!['baseline', 'proposed', 'shipped', 'batch_dedupe', 'cross_turn'].includes(s)) { console.error(`unknown strategy ${s}`); process.exit(2); }
const gate = {
  ...(args['min-blocks'] ? { minChangedBlocks: Number(args['min-blocks']) } : {}),
  ...(args.dhash ? { dhashThreshold: Number(args.dhash) } : {}),
  ...(args['no-roi'] ? { roi: false } : {}),
};
const strategies = strategyNames.map((name) => ({ name, profile, gate, prepass: Boolean(args.prepass) }));

const distRoot = path.join(root, 'dist-electron/electron');
if (!fs.existsSync(path.join(distRoot, 'services/screen/ScreenUnderstandingService.js'))) {
  console.error('dist-electron is missing. Build first:  NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js');
  process.exit(2);
}

// Synthetic frames are screen-like pixels: keep them under /tmp/audit (never the repo or userData).
const baseDir = process.env.NATIVELY_BENCH_DIR || (process.platform === 'win32' ? path.join(os.tmpdir(), 'natively-token-replay') : '/tmp/audit/token-replay');
fs.mkdirSync(baseDir, { recursive: true });
const workDir = fs.mkdtempSync(path.join(baseDir, 'run-'));
fs.mkdirSync(path.join(workDir, 'userData', 'screenshots'), { recursive: true });
const cleanup = () => fs.rmSync(workDir, { recursive: true, force: true });
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));

const dist = await loadDist({ distRoot, userData: path.join(workDir, 'userData') });
const started = Date.now();
const result = await runBenchmark({
  dist, workDir, scenarios, strategies, size: { width, height }, frames, seed,
  onProgress: (m) => process.stderr.write(`  ... ${m}\n`),
});
dist.restore();

// Budget verdicts. (a) duplicate/static screens, (b) per-call image ceiling, (c) local latency,
// (d) the shipped collapse never drops a different screen, (e) tray_duplicates attachments shrink by
// >= (K-1)/K, (f) one collapse call stays under a second.
const sequentialRows = result.rows.filter((r) => !TRAY_SCENARIOS.includes(r.scenario));
const trayRows = result.rows.filter((r) => TRAY_SCENARIOS.includes(r.scenario));
const dupRows = sequentialRows.filter((r) => (r.scenario === 'static' || r.scenario === 'static_noise') && r.proposed);
const proposedRows = result.rows.filter((r) => r.proposed?.tokens);
const shippedRows = result.rows.filter((r) => r.shipped);
const crossTurnRows = result.rows.filter((r) => r.cross_turn?.tokens);
const verdicts = {
  ...(proposedRows.length ? {
    a_dupReductionAtLeast70_proposedUpperBound: dupRows.length === 0 ? null : dupRows.every((r) => HEADLINE_PROVIDERS.every((p) => (r.delta.proposed?.tokenReductionPct[p] ?? 0) >= 70)),
    b_imageTokenCeilingHeld: proposedRows.every((r) => Object.keys(PROVIDER_RULES).every((p) => r.proposed.maxImageTokens[p] <= profileCeiling(p, profile))),
    c_localLatencyUnder1s: proposedRows.every((r) => r.proposed.latencyMs.totalLocal.p95 < 1000 && r.proposed.latencyMs.criticalPath.p95 < 1000),
  } : {}),
  ...(crossTurnRows.length ? {
    h_crossTurnZeroVisionTokensOnUnchangedScreens: crossTurnRows
      .filter((r) => r.scenario === 'static' || r.scenario === 'static_noise')
      .every((r) => r.cross_turn.framesSent <= 1),
    i_crossTurnNeverMissesARealChange: crossTurnRows.every((r) => r.cross_turn.missedReal === 0),
    j_crossTurnPayloadBounded: crossTurnRows.every((r) =>
      !r.cross_turn.maxImagePx || Object.keys(PROVIDER_RULES).every((p) => r.cross_turn.maxImageTokens[p] <= profileCeiling(p, 'technical'))),
  } : {}),
  ...(shippedRows.length ? {
    d_shippedNeverDropsADifferentScreen: shippedRows.every((r) => r.shipped.lostStates === 0 && r.shipped.newestAlwaysKept !== false),
    e_trayDuplicatesAttachReductionAtLeast_Kminus1_over_K: (() => {
      const rows = trayRows.filter((r) => r.scenario !== 'tray_mixed' && r.shipped?.tokens && r.baseline?.tokens);
      return rows.length === 0 ? null : rows.every((r) => HEADLINE_PROVIDERS.every((p) => r.delta.shipped.attachImageReductionPct[p] >= ((trayK(r.scenario) - 1) / trayK(r.scenario)) * 100 - 0.05));
    })(),
    // shipped/baseline answers upload the app's 1536 px JPEG (processImage); the record image is the 1280 'balanced' one
    g_shippedImageCeiling1536Held: shippedRows.every((r) => !r.shipped.maxImageTokens || Object.keys(PROVIDER_RULES).every((p) => r.shipped.maxImageTokens[p] <= profileCeiling(p, 'technical'))),
    f_collapseUnder1s: shippedRows.every((r) => r.shipped.latencyMs.collapse.max < 1000),
  } : {}),
  note: 'c/f cover local stages only: decode -> hash/grid -> crop -> resize/JPEG encode; excludes desktopCapturer and overlay IPC',
};
const ceilings = Object.fromEntries(Object.keys(OPTIMIZER_PROFILES).map((pr) => [pr, Object.fromEntries(Object.keys(PROVIDER_RULES).map((p) => [p, profileCeiling(p, pr)]))]));
const output = { generatedAt: new Date().toISOString(), node: process.version, platform: `${process.platform}-${process.arch}`, elapsedMs: Date.now() - started, ...result, profileCeilings: ceilings, verdicts, defaultAssumptions: DEFAULT_ASSUMPTIONS };

const jsonPath = String(args.json || path.join(baseDir, `results-${width}x${height}-${frames}f-${profile}.json`));
fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
fs.writeFileSync(jsonPath, JSON.stringify(output, null, 2));
if (args['print-json']) console.log(JSON.stringify(output, null, 2));
else {
  console.log(formatTables(result));
  console.log('\nassumptions:', JSON.stringify(result.assumptions));
  console.log('verdicts:', JSON.stringify(verdicts));
  console.log(`elapsed ${(output.elapsedMs / 1000).toFixed(1)}s, json -> ${jsonPath}`);
}
if (args.assert && Object.entries(verdicts).some(([k, v]) => k !== 'note' && v === false)) process.exit(1);
