#!/usr/bin/env node
// preflight-doctor.mjs — single-command startup preflight for Natively.
//
// Runs with plain Node on Windows 10/11 AND macOS (no build needed):
//   node scripts/preflight-doctor.mjs      (or `npm run preflight`)
// Flags: --warnings-ok (warnings exit 0), --validate-api-keys (live dry run),
//        --skip-runtime (do not launch Electron), --json (machine-readable report on stdout).
// Exit 0 = safe to launch; exit 1 = hard blocker; exit 2 = warn (unless --warnings-ok).
//
// OS permissions/capabilities can only be read from inside Electron, so this spawns the
// repo's own electron binary on scripts/preflight-electron.cjs (headless, 15s hard timeout,
// never triggers a permission prompt) and merges its per-platform findings as `runtime:*`.
//
// STILL NOT CHECKED HERE (honest):
//   - API keys saved in-app: they live in credentials.enc, encrypted with Electron safeStorage
//     (macOS Keychain / Windows DPAPI key bound to the app identity). Reading them needs the app's
//     own Electron session and would raise a Keychain prompt, so only env-var keys are dry-run.
//   - The macOS 14.2+ System Audio Recording grant (private TCC read inside the native module).
//   - zero third-party telemetry / outbound-endpoint allowlist (not provable statically here).
//
// NOTHING here reads or prints secret VALUES.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { runtimeChecks, validateApiKey } from './preflight-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // repo root
const allowWarnings = process.argv.includes('--warnings-ok'); // setup: warnings don't block one-command setup; hard blockers still do
const validateApiKeys = process.argv.includes('--validate-api-keys'); // minimal live dry run; never prints secrets
const skipRuntime = process.argv.includes('--skip-runtime'); // do not launch Electron
const jsonOut = process.argv.includes('--json'); // JSON report on stdout instead of text (CI artifact)
const MIN_NODE = [22, 13, 0]; // package.json engines.node >= 22.13.0

const KNOWN_KEY_NAMES = [
  'GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_API_KEY',
  'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'NVIDIA_NIM_API_KEY',
  'OPENROUTER_API_KEY', 'LITELLM_API_KEY', 'NINEROUTER_API_KEY',
  'NATIVELY_API_KEY',
];

const results = [];
const add = (level, name, detail, remediation) => results.push({ level, name, detail, remediation });
const parseVersion = (v) => { const m = String(v || '').replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/); return m ? [+m[1], +m[2], +m[3]] : null; };
const gte = (a, b) => { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

// 1. Node version
const nodeV = parseVersion(process.version);
if (!nodeV) add('warn', 'node-version', `could not parse ${process.version}`, 'Install Node >= 22.13.0 (engines.node).');
else if (gte(nodeV, MIN_NODE)) add('ok', 'node-version', `Node ${process.version} >= ${MIN_NODE.join('.')}`);
else add('fail', 'node-version', `Node ${process.version} < ${MIN_NODE.join('.')}`, 'Install Node >= 22.13.0. Windows: winget install OpenJS.NodeJS.LTS ; macOS: brew install node');

// 2. Platform support (Windows 10/11 + macOS target)
const platform = process.platform; const arch = process.arch;
if (platform === 'darwin') add('ok', 'platform', `macOS ${os.release()} ${arch}`, 'Grant Screen Recording + Accessibility in System Settings > Privacy & Security; restart after granting Screen Recording.');
else if (platform === 'win32') {
  add('ok', 'platform', `Windows ${os.release()} ${arch}`, 'Use per-monitor-v2 DPI; update graphics drivers; screen capture can be blocked by policy.');
} else add('warn', 'platform', `${platform} ${arch} is not a shipped target`, 'Supported: Windows 10/11, macOS. Linux capture is limited; not guaranteed.');

// 3. Required files / install
const hasNodeModules = fs.existsSync(path.join(root, 'node_modules'));
add(hasNodeModules ? 'ok' : 'fail', 'node_modules', hasNodeModules ? 'installed' : 'missing', 'One-command setup: npm ci (then `npm run rebuild:native` if native modules need rebuilding).');
add(fs.existsSync(path.join(root, 'package.json')) ? 'ok' : 'fail', 'package.json', 'present');
const hasLock = fs.existsSync(path.join(root, 'package-lock.json'));
add(hasLock ? 'ok' : 'warn', 'lockfile', hasLock ? 'package-lock.json present' : 'no package-lock.json', 'Commit a lockfile; install with `npm ci`.');

// 3b. OS permissions / capabilities via Electron (headless). Needs the install, so skipped when node_modules is missing.
if (skipRuntime) add('warn', 'runtime', 'skipped (--skip-runtime): OS permissions and capabilities NOT checked', 'Re-run without --skip-runtime.');
else if (hasNodeModules) for (const r of await runtimeChecks({ root, platform })) add(r.level, r.name, r.detail, r.remediation);

// 4. Optional private submodules (not fatal; core-smoke externalizes them)
const premium = fs.existsSync(path.join(root, 'premium', 'electron'));
add(premium ? 'ok' : 'warn', 'premium-submodule', premium ? 'present' : 'empty/absent', 'Private submodule: `git submodule update --init premium`, or core build `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js`.');
const apiDir = path.join(root, 'natively-api');
const apiHas = fs.existsSync(apiDir) && fs.readdirSync(apiDir).length > 0;
add(apiHas ? 'ok' : 'warn', 'natively-api-submodule', apiHas ? 'present' : 'optional', 'Private submodule; not required for a core build.');

// 5. API key PRESENCE (never value). Warning only — keys may be in OS keychain.
const present = KNOWN_KEY_NAMES.filter((k) => typeof process.env[k] === 'string' && process.env[k].length > 0);
if (present.length) add('ok', 'api-key-presence', `${present.length} known key name(s) set in env (values not read)`, 'Still validate with a minimal dry run.');
else add('warn', 'api-key-presence', 'no known API key name set in env', 'Set a provider key OR store it in the OS keychain in-app. Validate with a minimal dry run. Not a hard blocker.');

if (validateApiKeys) {
  if (present.length === 0) {
    add('warn', 'api-key-validity', 'no known env API key to dry-run', 'Keys saved in Settings > AI Providers cannot be read outside the app (safeStorage); validate them there, or set a known env key.');
  } else {
    const outcomes = await Promise.all(present.map((name) => validateApiKey(name, process.env[name])));
    present.forEach((name, i) => add(outcomes[i].level, `api-key-validity:${name}`, outcomes[i].detail, outcomes[i].remediation));
  }
} else {
  add('warn', 'api-key-validity', 'not checked here; run `npm run preflight -- --validate-api-keys` for a minimal dry run', 'A minimal dry run needs a configured provider + network; no secret is printed.');
}

// 6. .env safety (we do NOT read it)
add('ok', 'env-file', fs.existsSync(path.join(root, '.env')) ? '.env present (not read)' : 'no .env', 'Never commit .env; it is gitignored. Prefer OS keychain in packaged builds.');

// ---- report ----
const order = { fail: 0, warn: 1, ok: 2 };
results.sort((a, b) => order[a.level] - order[b.level]);
const fails = results.filter((r) => r.level === 'fail').length;
const warns = results.filter((r) => r.level === 'warn').length;
const verdict = fails > 0 ? 'BLOCKED' : warns > 0 ? 'OK with warnings' : 'OK';
const exitCode = fails > 0 ? 1 : warns > 0 && !allowWarnings ? 2 : 0;
if (jsonOut) {
  process.stdout.write(`${JSON.stringify({ schema: 1, platform, arch, node: process.version, verdict, exitCode, summary: { fail: fails, warn: warns, ok: results.length - fails - warns }, results }, null, 2)}\n`);
} else {
  const tag = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
  for (const r of results) {
    process.stdout.write(`[${tag[r.level]}] ${r.name}: ${r.detail}\n`);
    if (r.remediation && r.level !== 'ok') process.stdout.write(`       -> ${r.remediation}\n`);
  }
  process.stdout.write(`\nsummary: ${fails} fail, ${warns} warn, ${results.length - fails - warns} ok\n`);
  process.stdout.write(`not checked here: ${skipRuntime ? 'OS permissions/capabilities (runtime skipped), ' : ''}${validateApiKeys ? '' : 'API key validity (minimal dry run), '}keys saved in-app, zero-telemetry, outbound allowlist.\n`);
  process.stdout.write(`PREFLIGHT: ${verdict}\n`);
}
process.stdout.write('', () => process.exit(exitCode)); // flush first: stdout pipes are async on Windows
