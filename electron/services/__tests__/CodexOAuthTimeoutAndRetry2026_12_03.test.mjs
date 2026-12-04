// CodexOAuthService token endpoint: a hung or flapping auth.openai.com must not
// wedge the single-flight refresh forever (every Codex request awaits it), and a
// transient network/5xx blip must retry a bounded number of times.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/__tests__/CodexOAuthTimeoutAndRetry2026_12_03.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { CodexOAuthService } = require(path.resolve(__dirname, '../../../dist-electron/electron/services/CodexOAuthService.js'));

const ok = () => new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
const econnrefused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });

/** Run `body` with fetch stubbed and AbortSignal.timeout shrunk to 40 ms. */
async function withNetwork(fetchStub, body) {
  const realFetch = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  globalThis.fetch = fetchStub;
  AbortSignal.timeout = (ms) => realTimeout.call(AbortSignal, Math.min(ms, 40));
  try { return await body(); } finally { globalThis.fetch = realFetch; AbortSignal.timeout = realTimeout; }
}
const fresh = () => {
  const svc = CodexOAuthService.getInstance();
  svc.__resetForTest();
  svc.__setCachedTokensForTest({ accessToken: 'a1', refreshToken: 'r1', expiresAt: 0 });
  svc.saveToStorage = () => {}; svc.clearStorage = () => {}; // no CredentialsManager in a bare-node test
  return svc;
};
const within = (ms, p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`still pending after ${ms}ms (no timeout/abort)`)), ms))]);

test('hung token endpoint: refresh gives up (null) and does not wedge the single-flight', async () => {
  const svc = fresh();
  let calls = 0;
  const hang = (_url, init) => { calls++; return new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal.reason))); };
  await withNetwork(hang, async () => {
    assert.equal(await within(3000, svc.refreshTokens()), null);
    assert.equal(calls, 1, 'a timeout is not retried: a hung endpoint will hang again');
    assert.equal(svc.refreshInFlight, null, 'next refresh starts a fresh request');
  });
});

test('ECONNREFUSED then 200: one bounded retry recovers the session', async () => {
  const svc = fresh();
  const seq = [econnrefused, ok];
  let calls = 0;
  await withNetwork(async () => { const r = seq[calls++](); if (r instanceof Error) throw r; return r; }, async () => {
    const tokens = await within(4000, svc.refreshTokens());
    assert.equal(tokens?.accessToken, 'a2');
    assert.equal(calls, 2);
  });
});

test('503 forever: exactly 3 attempts then null; never an open-ended loop', async () => {
  const svc = fresh();
  let calls = 0;
  await withNetwork(async () => { calls++; return new Response('{}', { status: 503 }); }, async () => {
    assert.equal(await within(5000, svc.refreshTokens()), null);
    assert.equal(calls, 3);
  });
});

test('401 invalid_grant stays permanent: no retry', async () => {
  const svc = fresh();
  let calls = 0;
  await withNetwork(async () => { calls++; return new Response('{"error":"invalid_grant"}', { status: 400 }); }, async () => {
    assert.equal(await within(2000, svc.refreshTokens()), null);
    assert.equal(calls, 1);
  });
});

test('code exchange against a hung endpoint rejects instead of hanging the login', async () => {
  const svc = fresh();
  let signalSeen = false;
  const hang = (_url, init) => { signalSeen = !!init?.signal; return new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal.reason))); };
  await withNetwork(hang, async () => {
    await assert.rejects(within(3000, svc.exchangeCode('c', 'http://127.0.0.1:1455/auth/callback', 'v')), /network error/);
    assert.ok(signalSeen);
  });
});
