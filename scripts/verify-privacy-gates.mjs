#!/usr/bin/env node
// Privacy gates (exit gate 2, evidence half):
//   1. NO PLAINTEXT PROVIDER/LICENCE KEYS on disk. Every credential the app
//      stores goes through safeStorage (Keychain/DPAPI) or the encrypted
//      fallback file; a raw key in settings.json / the DB is a regression.
//   2. NO REMOTE ANALYTICS PACKAGE. PostHog / Axiom / Sentry were removed;
//      only the local JSONL TelemetryService and the opt-in funnel remain.
//   3. The remote funnel is OPT-IN (a packaged install sends nothing unless
//      `telemetryEnabled === true`), so a default install makes no traffic to a
//      domain the user did not configure.
//
// Usage:  node scripts/verify-privacy-gates.mjs [--user-data <dir>] [--repo]
//   --user-data  also scan that folder (default: the platform app-data folder)
//   --repo       also scan tracked text files for committed keys
//
// Exit 0 = clean. Exit 1 = a finding. Never throws on an unreadable file.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// High-confidence, provider-prefixed key shapes. Deliberately NOT a generic
// "long random string" rule: install ids and encrypted blobs are not secrets.
const KEY_PATTERNS = [
  ['natively', /natively_sk_[A-Za-z0-9]{20,}/g],
  ['openai', /sk-(?:proj-)?[A-Za-z0-9_-]{40,}/g],
  ['anthropic', /sk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openrouter', /sk-or-v1-[A-Za-z0-9]{20,}/g],
  ['google', /AIza[0-9A-Za-z_-]{35}/g],
  ['groq', /gsk_[A-Za-z0-9]{30,}/g],
  ['xai', /xai-[A-Za-z0-9]{20,}/g],
  ['huggingface', /hf_[A-Za-z0-9]{30,}/g],
  ['nvidia', /nvapi-[A-Za-z0-9_-]{20,}/g],
];

const findings = [];
const note = (file, label, match) => {
  findings.push(`${path.relative(ROOT, file) || file}: ${label} key ${match.slice(0, 8)}…`);
};

function scanBuffer(file, buf) {
  const text = buf.toString('latin1');
  for (const [label, re] of KEY_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) note(file, label, m[0]);
  }
}

const MAX_BYTES = 64 * 1024 * 1024;
function scanDir(dir, { skip = new Set() } = {}) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (skip.has(entry.name)) continue;
    if (entry.isDirectory()) { scanDir(full, { skip }); continue; }
    if (!entry.isFile()) continue;
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    if (stat.size > MAX_BYTES) continue;
    try { scanBuffer(full, fs.readFileSync(full)); } catch { /* locked/permission: not a finding */ }
  }
}

// ── 1. on-disk keys ─────────────────────────────────────────────────────────
const explicit = argValue('--user-data');
const defaultUserData =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Natively')
    : process.platform === 'win32'
      ? path.join(process.env.APPDATA || os.homedir(), 'Natively')
      : path.join(os.homedir(), '.config', 'Natively');
const userData = explicit || (fs.existsSync(defaultUserData) ? defaultUserData : null);
if (userData && fs.existsSync(userData)) {
  scanDir(userData, { skip: new Set(['.git', 'node_modules', 'Cache', 'GPUCache', 'Code Cache']) });
  console.log(`[privacy] scanned user data: ${userData}`);
} else {
  console.log('[privacy] no user-data folder to scan (pass --user-data <dir> to check one)');
}

// ── 2. committed keys in the repo's own text files ──────────────────────────
if (args.includes('--repo')) {
  const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-electron', '.git', 'graft', 'release', 'premium', 'ml']);
  const EXT = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.json', '.md', '.yml', '.yaml', '.env', '.txt']);
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      // Test fixtures are synthetic keys the redaction tests must recognize.
      if (entry.name === '__tests__' || entry.name === 'fixtures' || entry.name === 'tests') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!EXT.has(path.extname(entry.name)) && entry.name !== '.env.example') continue;
      try { scanBuffer(full, fs.readFileSync(full)); } catch { /* unreadable */ }
    }
  };
  walk(ROOT);
  console.log('[privacy] scanned tracked source text');
}

// ── 3. no remote analytics SDKs ─────────────────────────────────────────────
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
for (const banned of ['posthog-node', 'posthog-js', '@sentry/node', '@sentry/electron', '@sentry/browser', 'axiom']) {
  if (deps[banned]) findings.push(`package.json: remote analytics dependency "${banned}" is back`);
}

// ── 4. remote funnel stays opt-in ───────────────────────────────────────────
const funnel = fs.readFileSync(path.join(ROOT, 'electron/services/FunnelTelemetry.ts'), 'utf8');
if (!/if \(setting !== true && !this\.devEndpoint\(\)\) return false;/.test(funnel)) {
  findings.push('electron/services/FunnelTelemetry.ts: remote funnel is no longer opt-in (telemetryEnabled must be true)');
}
for (const source of ['electron/services/FunnelTelemetry.ts', 'electron/main.ts', 'electron/preload.ts']) {
  const text = fs.readFileSync(path.join(ROOT, source), 'utf8');
  if (/posthog|PostHog|@sentry|sentry\.io|axiom\.co/i.test(text)) {
    findings.push(`${source}: third-party analytics sink still referenced`);
  }
}

// ── report ──────────────────────────────────────────────────────────────────
if (findings.length) {
  console.error(`\n[privacy] FAIL — ${findings.length} finding(s):`);
  for (const f of findings) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('[privacy] PASS — no plaintext keys, no remote analytics SDK, remote funnel opt-in.');
