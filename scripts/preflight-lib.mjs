// preflight-lib.mjs — injectable helpers behind scripts/preflight-doctor.mjs
// (API-key dry run + the Electron runtime probe). Plain Node, Windows + macOS.
// NOTHING here prints a secret: errors are reduced to whitelisted codes, never `err.message`
// (undici puts the offending header VALUE, i.e. the key, in some messages).

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARKER = 'NATIVELY_PREFLIGHT_JSON:'; // keep in sync with preflight-electron.cjs
const KEYCHAIN_ITEM = 'natively-preflight Safe Storage'; // created by safeStorage in the probe (macOS)

// ---------- API key dry run ----------

export function apiKeyProbeFor(name, key) {
  const auth = { Authorization: `Bearer ${key}` };
  switch (name) {
    case 'GEMINI_API_KEY':
      return { url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: { 'x-goog-api-key': key } };
    case 'GROQ_API_KEY':
      return { url: 'https://api.groq.com/openai/v1/models', headers: auth };
    case 'OPENAI_API_KEY':
      return { url: 'https://api.openai.com/v1/models', headers: auth };
    case 'ANTHROPIC_API_KEY':
    case 'CLAUDE_API_KEY':
      return { url: 'https://api.anthropic.com/v1/models', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } };
    case 'DEEPSEEK_API_KEY':
      return { url: 'https://api.deepseek.com/models', headers: auth };
    case 'NVIDIA_NIM_API_KEY':
      return { url: 'https://integrate.api.nvidia.com/v1/models', headers: auth };
    case 'OPENROUTER_API_KEY':
      return { url: 'https://openrouter.ai/api/v1/models', headers: auth };
    default:
      return null;
  }
}

/** Test-only redirect of probes to a local stand-in server. Needs BOTH env vars and a loopback host, so a key can never leave the machine this way. */
export function probeBaseOverride(env = process.env) {
  if (env.NATIVELY_PREFLIGHT_TEST !== '1' || !env.NATIVELY_PREFLIGHT_PROBE_BASE_URL) return undefined;
  try {
    const u = new URL(env.NATIVELY_PREFLIGHT_PROBE_BASE_URL);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.origin : undefined;
  } catch { return undefined; }
}

const REJECTED_FIX = 'Re-enter a valid key in Settings > AI Providers (or fix the environment variable); the key value is never printed.';
const RETRY_FIX = 'Provider or network unavailable, so the key is NOT confirmed either way; retry later. Behind a proxy? Node ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY=1 (Node 22.21+).';

/** Minimal dry run: one GET of the provider's model list. Returns {level: ok|warn|fail, detail, remediation}. 401/403 = key rejected (fail); everything inconclusive = warn. */
export async function validateApiKey(name, key, { fetchImpl = globalThis.fetch, baseUrl = probeBaseOverride(), timeoutMs = 5_000 } = {}) {
  const req = apiKeyProbeFor(name, key);
  if (!req) return { level: 'ok', detail: 'no live probe for this key name; not validated', remediation: 'Validate in-app or with the provider CLI.' };
  const url = baseUrl ? new URL(new URL(req.url).pathname, baseUrl).href : req.url;
  try {
    // redirect:'error' — never replay the key to a redirect target.
    const res = await fetchImpl(url, { method: 'GET', headers: req.headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    try { await res.body?.cancel(); } catch { /* body is never read */ }
    const s = res.status;
    if (res.ok) return { level: 'ok', detail: `minimal dry run OK (${s})`, remediation: '' };
    // Google answers a bad key with 400 API_KEY_INVALID; for every other provider 400/404 is ambiguous.
    if (s === 401 || s === 403 || (s === 400 && name === 'GEMINI_API_KEY')) return { level: 'fail', detail: `key rejected (${s})`, remediation: REJECTED_FIX };
    if (s === 429) return { level: 'warn', detail: 'rate limited (429); key not confirmed', remediation: RETRY_FIX };
    if (s >= 500) return { level: 'warn', detail: `provider error (${s}); key not confirmed`, remediation: RETRY_FIX };
    return { level: 'warn', detail: `unexpected status (${s}); key not confirmed`, remediation: 'The provider endpoint may have changed; validate the key in Settings > AI Providers.' };
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return { level: 'warn', detail: `timed out after ${timeoutMs / 1000}s; key not confirmed`, remediation: RETRY_FIX };
    // A TypeError with no `cause` is fetch refusing the request itself (invalid header value), not a network fault.
    if (err instanceof TypeError && !err.cause) return { level: 'warn', detail: 'key contains characters not allowed in an HTTP header (stray quote, space or newline?)', remediation: 'Re-copy the key without surrounding quotes or whitespace.' };
    const code = String(err?.cause?.code || err?.code || '');
    return { level: 'warn', detail: `could not reach provider${/^[A-Z0-9_]{3,40}$/.test(code) ? ` (${code})` : ''}; key not confirmed`, remediation: RETRY_FIX };
  }
}

// ---------- Electron runtime probe ----------

/** Kill the whole tree: Electron spawns helper processes. taskkill /T on Windows, process group on POSIX. */
export function killTree(child, platform = process.platform) {
  try {
    if (platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/** Locate the Electron binary WITHOUT require('electron'): since Electron 42+ that require downloads the binary on first use (and logs to stdout). */
function resolveElectronBinary(root, env = process.env) {
  const dir = path.join(root, 'node_modules', 'electron');
  if (!fs.existsSync(path.join(dir, 'package.json'))) return { missing: 'package' };
  try {
    const rel = fs.readFileSync(path.join(dir, 'path.txt'), 'utf8').trim() || 'electron'; // the install records where the binary is
    const bin = path.join(env.ELECTRON_OVERRIDE_DIST_PATH || path.join(dir, 'dist'), rel);
    if (fs.existsSync(bin)) return { bin };
  } catch { /* not downloaded yet */ }
  return { missing: 'binary' };
}

const clip = (s, n = 600) => String(s ?? '').slice(0, n);
const LEVELS = new Set(['ok', 'warn', 'fail']);

/** Spawn `electron preflight-electron.cjs --json` (array args, no shell, hard timeout, tree kill) and parse its marker line. */
export function runElectronProbe({ electronPath, scriptPath, timeoutMs = 15_000, platform = process.platform, env = process.env, spawnImpl = spawn, killImpl = killTree } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-preflight-')); // keeps Chromium state out of any real profile
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE; // set by some hosts (even this IDE); it would make Electron behave as plain Node
  return new Promise((resolve) => {
    let out = ''; let err = ''; let settled = false; let timer;
    const done = (r) => {
      if (settled) return; settled = true; clearTimeout(timer);
      try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* Windows may still hold a lock */ }
      resolve(r);
    };
    let child;
    try {
      child = spawnImpl(electronPath, [scriptPath, '--json', `--user-data-dir=${userData}`], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false, detached: platform !== 'win32' });
    } catch (e) { return done({ status: 'error', detail: `could not launch Electron (${clip(e?.code || e?.name, 40)})` }); }
    child.stdout?.on('data', (d) => { if (out.length < 1_000_000) out += d; });
    child.stderr?.on('data', (d) => { if (err.length < 20_000) err += d; });
    child.on('error', (e) => done({ status: 'error', detail: `could not launch Electron (${clip(e?.code || e?.name, 40)})` }));
    child.on('close', (code) => {
      const line = out.split(/\r?\n/).find((l) => l.startsWith(MARKER));
      if (line) { try { return done({ status: 'ok', report: JSON.parse(line.slice(MARKER.length)) }); } catch { /* fall through */ } }
      const tail = clip(err.trim().split(/\r?\n/).pop(), 200);
      done({ status: 'error', detail: `Electron exited ${code} without a report${tail ? `: ${tail}` : ''}` });
    });
    timer = setTimeout(() => { killImpl(child, platform); done({ status: 'timeout', timeoutMs }); }, timeoutMs);
  });
}

/** Run the probe and return doctor results [{level,name,detail,remediation}], all prefixed `runtime:`. */
export async function runtimeChecks({ root, platform = process.platform, ...opts }) {
  const found = opts.electronPath ? { bin: opts.electronPath } : resolveElectronBinary(root);
  const electronPath = found.bin;
  if (!electronPath) {
    return found.missing === 'package'
      ? [{ level: 'fail', name: 'runtime:electron-binary', detail: 'electron package not installed (node_modules/electron missing)', remediation: 'Run `npm ci` (or `npm run setup`), then re-run.' }]
      : [{ level: 'warn', name: 'runtime:electron-binary', detail: 'Electron binary not downloaded yet (Electron fetches it on first use, not during `npm ci`); OS permissions NOT checked', remediation: 'Run `node node_modules/electron/install.js` (needs network; `npm run setup` does it for you), then re-run.' }];
  }
  const r = await runElectronProbe({ electronPath, scriptPath: opts.scriptPath ?? path.join(root, 'scripts', 'preflight-electron.cjs'), platform, ...opts });
  if (platform === 'darwin' && !opts.electronPath) spawnSync('/usr/bin/security', ['delete-generic-password', '-s', KEYCHAIN_ITEM], { stdio: 'ignore', timeout: 5_000 }); // safeStorage leaves one keychain item behind
  if (r.status === 'ok' && Array.isArray(r.report?.checks)) {
    return r.report.checks.filter((c) => c && typeof c === 'object').map((c) => ({
      level: LEVELS.has(c.level) ? c.level : 'warn', name: `runtime:${clip(c.name, 60)}`, detail: clip(c.detail), remediation: clip(c.remediation, 800),
    }));
  }
  if (r.status === 'timeout') {
    const hint = platform === 'darwin' ? 'A macOS Keychain/permission dialog may be waiting behind other windows: dismiss it and re-run.'
      : platform === 'win32' ? 'Antivirus or SmartScreen may be blocking electron.exe: allow it and re-run.' : 'Re-run; check that a display is available.';
    return [{ level: 'warn', name: 'runtime:electron-probe', detail: `Electron probe timed out after ${r.timeoutMs / 1000}s (killed); OS permissions NOT checked`, remediation: `${hint} Skip with --skip-runtime.` }];
  }
  return [{ level: 'warn', name: 'runtime:electron-probe', detail: `${r.detail || 'Electron probe returned no usable report'}; OS permissions NOT checked`, remediation: 'Re-run `npm run preflight`; if it persists run `npm ci` to reinstall Electron.' }];
}
