// electron/utils/retry.ts — bounded retry with jitter, driven against REAL local
// sockets (a closed port, a 429/503 server, a server that never answers). No
// internet, no fake fetch.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/utils/__tests__/RetryWithBackoff2026_12_03.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { retryWithBackoff, backoffDelayMs, parseRetryAfterMs, RetryableHttpError } =
  require(path.resolve(__dirname, '../../../dist-electron/electron/utils/retry.js'));

const servers = [];
function serve(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve({ s, url: `http://127.0.0.1:${s.address().port}` }));
  });
}
after(() => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } });

/** One GET; non-2xx 429/5xx become the typed retryable error. */
async function get(url, signal) {
  const res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300)]) : AbortSignal.timeout(300) });
  if (res.status === 429 || res.status >= 500) {
    throw new RetryableHttpError(res.status, /* seconds */ res.headers.get('retry-after') ? Number(res.headers.get('retry-after')) * 1000 : undefined);
  }
  return res.status;
}
const fast = { baseMs: 5, maxMs: 40 };

test('backoff delay is exponential, capped, jittered inside [exp/2, exp], never above max', () => {
  for (let attempt = 0; attempt < 12; attempt++) {
    const exp = Math.min(1000, 100 * 2 ** attempt);
    for (const r of [0, 0.5, 0.999999]) {
      const d = backoffDelayMs(attempt, 100, 1000, () => r);
      assert.ok(d >= Math.floor(exp / 2) && d <= exp, `attempt ${attempt} r=${r}: ${d} not in [${exp / 2}, ${exp}]`);
    }
  }
  assert.equal(parseRetryAfterMs('2'), 2000);
  assert.equal(parseRetryAfterMs('garbage'), undefined);
  assert.equal(parseRetryAfterMs('-5'), undefined);
});

test('ECONNREFUSED (closed local port): exactly maxAttempts calls, then the last typed error', async () => {
  const { s, url } = await serve((_q, r) => r.end('x'));
  await new Promise((r) => s.close(r)); // port is now closed
  let calls = 0;
  await assert.rejects(
    retryWithBackoff(() => { calls++; return get(url); }, { ...fast, maxAttempts: 4 }),
    (e) => (e.cause?.code ?? e.code) === 'ECONNREFUSED',
  );
  assert.equal(calls, 4);
});

test('503 then 200: recovers; 500 forever: gives up after maxAttempts', async () => {
  let n = 0;
  const flaky = await serve((_q, r) => { r.statusCode = ++n < 3 ? 503 : 200; r.end('ok'); });
  assert.equal(await retryWithBackoff(() => get(flaky.url), { ...fast, maxAttempts: 5 }), 200);
  assert.equal(n, 3);

  let m = 0;
  const dead = await serve((_q, r) => { m++; r.statusCode = 500; r.end(); });
  await assert.rejects(retryWithBackoff(() => get(dead.url), { ...fast, maxAttempts: 3 }), RetryableHttpError);
  assert.equal(m, 3);
});

test('429 with Retry-After is honoured but clamped to maxMs; without it, jittered backoff is used', async () => {
  const delays = [];
  let n = 0;
  const lim = await serve((_q, r) => { r.statusCode = ++n === 1 ? 429 : 200; if (n === 1) r.setHeader('retry-after', '3600'); r.end(); });
  await retryWithBackoff(() => get(lim.url), { ...fast, onRetry: (_e, _a, d) => delays.push(d) });
  assert.deepEqual(delays, [40], 'a 1h Retry-After must not park the caller for 1h');

  let k = 0;
  const lim2 = await serve((_q, r) => { r.statusCode = ++k === 1 ? 429 : 200; r.end(); });
  const d2 = [];
  await retryWithBackoff(() => get(lim2.url), { ...fast, onRetry: (_e, _a, d) => d2.push(d) });
  assert.ok(d2[0] >= 3 && d2[0] <= 5, `base 5ms jittered, got ${d2[0]}`);
});

test('hung socket: each attempt is bounded by its own timeout and the total stays bounded', async () => {
  let hits = 0;
  const hung = await serve(() => { hits++; /* never answers */ });
  const t0 = Date.now();
  await assert.rejects(
    retryWithBackoff(() => get(hung.url), { ...fast, maxAttempts: 3 }),
    (e) => e.name === 'TimeoutError',
  );
  assert.equal(hits, 3);
  assert.ok(Date.now() - t0 < 3000, 'finite, not an open-ended hang');
});

test('abort during backoff rejects promptly with the abort reason and makes no further call', async () => {
  const dead = await serve((_q, r) => { r.statusCode = 503; r.end(); });
  const ac = new AbortController();
  let calls = 0;
  const t0 = Date.now();
  const p = retryWithBackoff(() => { calls++; return get(dead.url); }, { baseMs: 10_000, maxMs: 10_000, maxAttempts: 5, signal: ac.signal });
  setTimeout(() => ac.abort(new Error('user cancelled')), 100);
  await assert.rejects(p, /user cancelled/);
  assert.equal(calls, 1);
  assert.ok(Date.now() - t0 < 2000, 'did not sit out the 5-10 s backoff');
});

test('a non-transient error is not retried; an already-aborted signal makes zero calls', async () => {
  let calls = 0;
  await assert.rejects(retryWithBackoff(() => { calls++; throw new Error('bad request body'); }, fast), /bad request body/);
  assert.equal(calls, 1);
  const ac = new AbortController(); ac.abort(new Error('nope'));
  await assert.rejects(retryWithBackoff(() => { calls++; return Promise.resolve(1); }, { signal: ac.signal }), /nope/);
  assert.equal(calls, 1);
});
