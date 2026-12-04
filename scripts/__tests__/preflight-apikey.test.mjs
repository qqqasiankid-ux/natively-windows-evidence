// API-key dry run, fault-injected against a local http server standing in for the provider.
// Contract: 401/403 = key rejected (fail); 429/5xx/timeout/offline/redirect = inconclusive (warn, never fail);
// the key is never echoed; redirects are never followed; the base-URL override is test-only and loopback-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { validateApiKey, probeBaseOverride } from '../preflight-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const KEY = 'sk-SECRET-do-not-print-0123456789';
const seen = []; // every request the stand-in provider received
let respond = (_req, res) => res.writeHead(200).end('{}');
const server = http.createServer((req, res) => { seen.push({ url: req.url, auth: req.headers.authorization, goog: req.headers['x-goog-api-key'] }); respond(req, res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });

const run = (name, key = KEY, opts = {}) => validateApiKey(name, key, { baseUrl, timeoutMs: 1000, ...opts });
const status = (code) => { respond = (_q, res) => res.writeHead(code).end('{"error":"x"}'); seen.length = 0; };

test('200 -> ok, and the key reaches the provider in the provider-specific header', async () => {
  status(200);
  assert.equal((await run('OPENAI_API_KEY')).level, 'ok');
  assert.deepEqual(seen.map((s) => [s.url, s.auth]), [['/v1/models', `Bearer ${KEY}`]]);
  assert.equal((await run('GEMINI_API_KEY')).level, 'ok');
  assert.equal(seen.at(-1).goog, KEY);
});

test('401 and 403 -> fail (key rejected)', async () => {
  for (const code of [401, 403]) { status(code); const r = await run('GROQ_API_KEY'); assert.equal(r.level, 'fail'); assert.match(r.detail, new RegExp(`rejected \\(${code}\\)`)); }
});

test('Gemini answers a bad key with 400 (fail); for other providers 400/404 are inconclusive (warn)', async () => {
  status(400);
  assert.equal((await run('GEMINI_API_KEY')).level, 'fail');
  assert.equal((await run('OPENAI_API_KEY')).level, 'warn');
  status(404);
  assert.equal((await run('OPENAI_API_KEY')).level, 'warn');
});

test('429 and 5xx -> warn, not fail: a rate limit or provider outage must not block setup', async () => {
  for (const code of [429, 500, 502, 503]) { status(code); const r = await run('OPENAI_API_KEY'); assert.equal(r.level, 'warn', `HTTP ${code}`); assert.match(r.detail, /not confirmed/); }
});

test('connection refused (offline) -> warn with the error code, never fail', async () => {
  const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const deadBase = `http://127.0.0.1:${dead.address().port}`; await new Promise((r) => dead.close(r));
  const r = await run('OPENAI_API_KEY', KEY, { baseUrl: deadBase });
  assert.equal(r.level, 'warn');
  assert.match(r.detail, /could not reach provider \(ECONNREFUSED\)/);
});

test('a provider that never answers is cut off at the timeout -> warn', async () => {
  respond = () => {}; // hang
  const t0 = Date.now();
  const r = await run('OPENAI_API_KEY', KEY, { timeoutMs: 150 });
  assert.equal(r.level, 'warn');
  assert.match(r.detail, /timed out/);
  assert.ok(Date.now() - t0 < 2000);
});

test('redirects are never followed (the key must not be replayed to another host) -> warn', async () => {
  seen.length = 0;
  respond = (req, res) => { if (req.url === '/leak') res.writeHead(200).end(); else res.writeHead(302, { Location: `${baseUrl}/leak` }).end(); };
  const r = await run('OPENAI_API_KEY');
  assert.equal(r.level, 'warn');
  assert.ok(!seen.some((s) => s.url === '/leak'), 'followed the redirect');
});

test('the key is never printed, on any path (200, 401, 500, offline, timeout, invalid header value)', async () => {
  const outcomes = [];
  for (const code of [200, 401, 500]) { status(code); outcomes.push(await run('OPENAI_API_KEY')); }
  respond = () => {}; outcomes.push(await run('OPENAI_API_KEY', KEY, { timeoutMs: 100 }));
  outcomes.push(await run('OPENAI_API_KEY', KEY, { baseUrl: 'http://127.0.0.1:1' }));
  // undici quotes the offending header VALUE in its TypeError message: that is the leak this guards.
  const bad = await run('OPENAI_API_KEY', `${KEY}\n"`);
  assert.equal(bad.level, 'warn');
  outcomes.push(bad);
  for (const o of outcomes) assert.ok(!JSON.stringify(o).includes('SECRET'), JSON.stringify(o));
});

test('unknown key names are reported as not validated (ok), without any request', async () => {
  seen.length = 0;
  const r = await run('LITELLM_API_KEY');
  assert.equal(r.level, 'ok');
  assert.match(r.detail, /not validated/);
  assert.equal(seen.length, 0);
});

test('the base-URL override works only with NATIVELY_PREFLIGHT_TEST=1 and a loopback host', () => {
  const U = 'http://127.0.0.1:9';
  assert.equal(probeBaseOverride({ NATIVELY_PREFLIGHT_PROBE_BASE_URL: U }), undefined);
  assert.equal(probeBaseOverride({ NATIVELY_PREFLIGHT_TEST: '1' }), undefined);
  assert.equal(probeBaseOverride({ NATIVELY_PREFLIGHT_TEST: '1', NATIVELY_PREFLIGHT_PROBE_BASE_URL: U }), U);
  assert.equal(probeBaseOverride({ NATIVELY_PREFLIGHT_TEST: '1', NATIVELY_PREFLIGHT_PROBE_BASE_URL: 'https://evil.example.com' }), undefined);
  assert.equal(probeBaseOverride({ NATIVELY_PREFLIGHT_TEST: '1', NATIVELY_PREFLIGHT_PROBE_BASE_URL: 'not a url' }), undefined);
});

// ---- CLI end-to-end: exit codes and JSON, with the stand-in provider ----
const KNOWN = ['GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'NVIDIA_NIM_API_KEY', 'OPENROUTER_API_KEY', 'LITELLM_API_KEY', 'NINEROUTER_API_KEY', 'NATIVELY_API_KEY'];
async function doctor(...flags) {
  const env = { ...process.env, NATIVELY_PREFLIGHT_TEST: '1', NATIVELY_PREFLIGHT_PROBE_BASE_URL: baseUrl, OPENAI_API_KEY: KEY };
  for (const k of KNOWN) if (k !== 'OPENAI_API_KEY') delete env[k];
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(root, 'scripts', 'preflight-doctor.mjs'), '--skip-runtime', '--validate-api-keys', '--warnings-ok', ...flags], { env, cwd: root });
    return { code: 0, stdout };
  } catch (e) { return { code: e.code, stdout: e.stdout }; }
}

test('doctor CLI: rejected key blocks (exit 1); provider outage only warns (exit 0); key never in output; --json parses', async () => {
  status(401);
  let r = await doctor();
  assert.equal(r.code, 1);
  assert.match(r.stdout, /\[FAIL\] api-key-validity:OPENAI_API_KEY: key rejected \(401\)/);
  assert.match(r.stdout, /PREFLIGHT: BLOCKED/);
  assert.ok(!r.stdout.includes('SECRET'));

  status(503);
  r = await doctor('--json');
  assert.equal(r.code, 0);
  const report = JSON.parse(r.stdout);
  assert.equal(report.verdict, 'OK with warnings');
  assert.equal(report.results.find((x) => x.name === 'api-key-validity:OPENAI_API_KEY').level, 'warn');
  assert.ok(!r.stdout.includes('SECRET'));
});
