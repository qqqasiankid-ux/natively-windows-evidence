// The real probes behind the connection check, against local servers — no
// internet, no OS store, so macOS and Windows run the same cases.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRealProbes } from '../connectivityProbes.ts';
import { classifyIssuer } from '../connectivityDiagnosis.ts';
import { makeFakeAvChain } from '../../utils/__tests__/fakeAvChain.mjs';

const chain = makeFakeAvChain();
let server; let port;
before(async () => {
  server = https.createServer({ key: chain.serverKeyPem, cert: chain.serverPem }, (req, res) => { res.setHeader('Date', new Date(2_000_000_000_000).toUTCString()); res.writeHead(401); res.end('{}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => new Promise((r) => server.close(r)));

const base = () => ({ port, caLists: { builtin: () => [], merged: () => [chain.rootPem] }, controlUrls: [`https://localhost:${port}/`], env: {}, resolveProxy: async () => 'DIRECT' });

describe('tls', () => {
  test('a root the list lacks → a certificate code, and who signed it', async () => {
    const r = await createRealProbes(base()).tls('localhost', 'builtin');
    assert.equal(r.ok, false);
    assert.match(r.code, /UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT/);
    assert.equal(r.issuer, 'Natively Test Antivirus Root');
  });
  test('the same server with the root in the list → ok', async () => {
    const r = await createRealProbes(base()).tls('localhost', 'merged');
    assert.equal(r.ok, true);
  });
  test('nothing listening → ECONNREFUSED, no issuer', async () => {
    const dead = await new Promise((res) => { const s = https.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
    const r = await createRealProbes({ ...base(), port: dead }).tls('localhost', 'merged');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'ECONNREFUSED');
    assert.equal(r.issuer, undefined);
  });
});

describe('the rest', () => {
  test('dns: a name that resolves is ok; one that does not names the error', async () => {
    const p = createRealProbes(base());
    assert.equal((await p.dns('localhost')).ok, true);
    const bad = await p.dns('no-such-host.invalid');
    assert.equal(bad.ok, false);
    assert.ok(['ENOTFOUND', 'EAI_AGAIN'].includes(bad.code), bad.code);
  });
  test('control: reachable without trusting anyone, with the server\'s own clock', async () => {
    const r = await createRealProbes(base()).control();
    assert.equal(r.ok, true);
    assert.equal(r.serverTime, 2_000_000_000_000);
  });
  test('control: nothing reachable → not ok', async () => {
    const r = await createRealProbes({ ...base(), controlUrls: ['https://no-such-host.invalid/'] }).control();
    assert.equal(r.ok, false);
  });
  test('control: switched off by an empty list → unknown, with no request made', async () => {
    const r = await createRealProbes({ ...base(), controlUrls: [] }).control();
    assert.deepEqual(r, { ok: false, unknown: true });
  });
  test('proxy: direct → none; a proxy chosen by the system → system; an environment proxy → env', async () => {
    assert.equal(await createRealProbes(base()).proxy(), 'none');
    assert.equal(await createRealProbes({ ...base(), resolveProxy: async () => 'PROXY corp:8080' }).proxy(), 'system');
    assert.equal(await createRealProbes({ ...base(), env: { HTTPS_PROXY: 'http://x:1' } }).proxy(), 'env');
    assert.equal(await createRealProbes({ ...base(), resolveProxy: async () => { throw new Error('x'); } }).proxy(), 'none');
  });
  test('the issuer found by tls is turned into a fixed name, never echoed', async () => {
    const r = await createRealProbes(base()).tls('localhost', 'builtin');
    assert.equal(classifyIssuer(r.issuer), 'other');
  });
});

// rejectUnauthorized:false is allowed in exactly these two probes because nothing
// secret ever travels on them. Pin that: no application bytes on the TLS probe, and
// no headers/body beyond a bare HEAD on the control probe.
describe('unverified TLS is reachability-only', () => {
  test('tls probe: handshake only, zero application bytes sent', async () => {
    const received = [];
    const spy = https.createServer({ key: chain.serverKeyPem, cert: chain.serverPem }, () => {});
    spy.on('secureConnection', (s) => { s.on('data', (d) => received.push(d)); s.on('error', () => {}); });
    await new Promise((r) => spy.listen(0, '127.0.0.1', r));
    try {
      const r = await createRealProbes({ ...base(), port: spy.address().port }).tls('localhost', 'merged');
      assert.equal(r.ok, true);
      await new Promise((r2) => setTimeout(r2, 100));
      assert.equal(Buffer.concat(received).length, 0, 'the TLS probe must not write to the socket');
    } finally { await new Promise((r) => spy.close(r)); }
  });

  test('control probe: a bare HEAD, no credential-bearing header, no body', async () => {
    const seen = [];
    const spy = https.createServer({ key: chain.serverKeyPem, cert: chain.serverPem }, (req, res) => {
      seen.push({ method: req.method, headers: { ...req.headers } });
      req.resume(); res.writeHead(204); res.end();
    });
    await new Promise((r) => spy.listen(0, '127.0.0.1', r));
    try {
      const url = `https://localhost:${spy.address().port}/`;
      await createRealProbes({ ...base(), controlUrls: [url] }).control();
      assert.equal(seen.length, 1);
      assert.equal(seen[0].method, 'HEAD');
      for (const h of ['authorization', 'cookie', 'x-api-key', 'x-natively-key', 'x-app-key', 'x-goog-api-key', 'content-length', 'transfer-encoding']) {
        assert.equal(seen[0].headers[h], undefined, `${h} must not be sent`);
      }
    } finally { await new Promise((r) => spy.close(r)); }
  });

  test('source pin: only connectivityProbes.ts disables certificate checks anywhere in electron/ (non-test)', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
        if (!/\.(ts|cjs|mjs|js)$/.test(e.name) || /\.test\./.test(e.name)) continue;
        const src = fs.readFileSync(p, 'utf8');
        if (/rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED|ignore-certificate-errors|setCertificateVerifyProc/.test(src)) hits.push(path.relative(root, p).split(path.sep).join('/'));
      }
    };
    walk(root);
    assert.deepEqual(hits, ['services/connectivityProbes.ts']);
  });
});
