#!/usr/bin/env node
// Runs the Electron/main-process test suite.
//
// Why this exists: `npm test` used to pass the test globs straight to
// `electron --test`, including premium/** globs. In a checkout without the
// private premium submodule (fork PRs, this public repo) those files cannot
// resolve their imports, so the suite always failed for reasons that are not in
// this repository. The core suite is still a hard gate: every file that does
// not reach into premium/ must pass.
//
// When the submodule IS present, every test file runs unchanged.
//
// Cross-platform: paths are discovered with fs.walk (no shell), chunks keep the
// command line under the Windows limit, and the electron binary comes from
// scripts/run-with-env.mjs.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_DIRS = [
  'electron/services/__tests__',
  'electron/services/extensions/__tests__',
  'electron/services/meeting/__tests__',
  'electron/db/__tests__',
  'electron/lib/__tests__',
  'electron/llm/__tests__',
  'electron/llm/codeVerification/__tests__',
  'electron/audio/__tests__',
  'electron/audio/whisper/__tests__',
  'electron/audio/whisper/nemotron/__tests__',
  'electron/audio/whisper/parakeet/__tests__',
  'electron/rag/__tests__',
  'electron/utils/__tests__',
  'electron/update',
  'premium/electron/autoAnswer/__tests__',
  'premium/electron/autoAnswer/training/__tests__',
];

// The private submodule, not the local licenseVerifyPolicy dev shim.
const PREMIUM_PRESENT =
  fs.existsSync(path.join(root, 'premium/electron/knowledge/KnowledgeOrchestrator.ts')) ||
  fs.existsSync(path.join(root, 'premium/electron/autoAnswer/index.ts'));

function walk(dir, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.test.mjs')) out.push(path.relative(root, full));
  }
}

const files = [];
for (const dir of TEST_DIRS) walk(path.join(root, dir), files);
files.sort();

const usesPremium = (file) => {
  try {
    return /(?:^|[./\\"\'`])premium[/\\]/.test(fs.readFileSync(path.join(root, file), 'utf8'));
  } catch {
    return false;
  }
};
// These tests reach premium indirectly: they execute ipcHandlers/LicenseManager
// paths that `require` the private submodule at runtime without naming it in the
// test source (so the text filter above cannot see it). Without the submodule
// they fail on a missing module, not on this repo's behavior.
const RUNTIME_PREMIUM_ONLY = [
  'electron/services/__tests__/FunnelIpc2026_10_01.test.mjs',
  'electron/services/__tests__/RetrievalScaleLexical2026_09_19.test.mjs',
  'electron/services/__tests__/TrialEndByokHonest2026_09_26.test.mjs',
  'electron/services/__tests__/TrialEndsOnlyOnPurchaseOrByok2026_09_25.test.mjs',
  'electron/services/__tests__/TrialSupersededByPurchase2026_09_26.test.mjs',
];
const skipped = PREMIUM_PRESENT
  ? []
  : files.filter((f) => usesPremium(f) || RUNTIME_PREMIUM_ONLY.includes(f));
const selected = files.filter((f) => !skipped.includes(f));

if (!PREMIUM_PRESENT) {
  console.log(`[run-tests] private premium submodule absent — skipping ${skipped.length} premium-dependent test file(s); ${selected.length} core file(s) run.`);
} else {
  console.log(`[run-tests] ${selected.length} test file(s).`);
}

const CHUNK = 80;
let failed = 0;
for (let i = 0; i < selected.length; i += CHUNK) {
  const chunk = selected.slice(i, i + CHUNK);
  const result = spawnSync(
    process.execPath,
    [
      'scripts/run-with-env.mjs',
      '--default-tmpdir', 'NATIVELY_TEST_USERDATA=natively-test-userdata',
      '--default-tmpdir', 'CODEX_HOME=natively-test-codex-home',
      '--set', 'ELECTRON_RUN_AS_NODE=1',
      '--', 'electron', '--test', ...chunk,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.status !== 0) failed += 1;
}

if (failed) {
  console.error(`[run-tests] ${failed} chunk(s) failed.`);
  process.exit(1);
}
console.log('[run-tests] all selected tests passed.');
