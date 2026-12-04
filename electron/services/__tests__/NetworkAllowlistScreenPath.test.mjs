// Network trace for the screen path: a captured frame goes to the CONFIGURED AI endpoint and nowhere else.
//
// Every socket the process opens (net.Socket.connect, tls.connect, dgram send/connect) and every DNS
// query (dns.lookup / resolve*) is recorded while a held-in-memory frame is sent through the real
// custom-provider adapter (optimizer + request builder + HTTP client) to a local server standing in
// for the user's AI endpoint. The assertion is an ALLOWLIST: the only destination is that endpoint.
// No third-party host (analytics, error reporting, model hubs) may be contacted on this path, and
// the modules that implement the screen path may not even name one.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);
const { LLMHelper } = require(dist('LLMHelper.js'));
const vol = require(dist('services/screen/volatileImages.js'));

let server; let port; const served = [];
const attempts = []; // every outbound attempt the process makes while tracing
const restores = [];

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      served.push({ url: req.url, bytes: body.length, hasImage: /data:image\/(jpeg|png)/.test(body) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { answer: 'ok' } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;

  const wrap = (obj, name, describe) => {
    const real = obj[name];
    obj[name] = function traced(...args) { attempts.push(describe(args)); return real.apply(this, args); };
    restores.push(() => { obj[name] = real; });
  };
  // TCP/TLS: Node funnels both through Socket.prototype.connect.
  wrap(net.Socket.prototype, 'connect', (a) => {
    // net normalises its arguments to [options, cb] before this runs (and may nest them one level)
    let o = a[0];
    if (Array.isArray(o)) o = o[0];
    if (o && typeof o === 'object') return `tcp ${o.host ?? o.path ?? 'unknown'}:${o.port ?? ''}`;
    return `tcp ${a[1] ?? 'localhost'}:${o}`;
  });
  wrap(dgram.Socket.prototype, 'send', (a) => `udp send ${JSON.stringify(a.slice(-2))}`);
  wrap(dgram.Socket.prototype, 'connect', (a) => `udp connect ${a[1]}:${a[0]}`);
  for (const fn of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny']) wrap(dns, fn, (a) => `dns ${fn} ${a[0]}`);
  const realFetch = globalThis.fetch;
  globalThis.fetch = function tracedFetch(input, ...rest) { attempts.push(`fetch ${typeof input === 'string' ? input : input?.url}`); return realFetch.call(this, input, ...rest); };
  restores.push(() => { globalThis.fetch = realFetch; });
});

after(async () => {
  for (const r of restores.reverse()) r();
  await new Promise((r) => server.close(r));
  vol.wipeAllVolatileImages();
});

function helperFor(provider) {
  const h = Object.create(LLMHelper.prototype);
  h.assertOutboundScopes = () => {};
  h.isProviderDisabled = () => false;
  h.customProvider = provider;
  h.isLocalOnlyMode = false;
  return h;
}

test('a held-in-memory frame reaches the configured endpoint, and the ONLY destination is that endpoint', async () => {
  const frame = path.join(os.tmpdir(), 'natively-net-test', 'screenshots', 'frame.png');
  const png = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 30, g: 60, b: 90 } } }).png().toBuffer();
  vol.putVolatileImage(frame, png, { adopt: true });
  assert.equal(fs.existsSync(frame), false, 'the frame exists only in memory');

  const endpoint = `http://127.0.0.1:${port}/v1/chat/completions`;
  const tpl = `curl ${endpoint} -H 'Content-Type: application/json' -d '{"model":"m","messages":[{"role":"user","content":"{{TEXT}}"}]}'`;
  attempts.length = 0;
  const answer = await helperFor({ id: 'p', name: 'p', curlCommand: tpl }).executeCustomProvider(tpl, 'combined', 'sys', 'user', '', frame);

  assert.ok(typeof answer === 'string');
  assert.equal(served.length >= 1, true, 'the endpoint received the request');
  assert.ok(served.some((s) => s.hasImage), 'and it carried the frame as an image');

  const hosts = new Set(attempts.filter((a) => a.startsWith('tcp') || a.startsWith('udp') || a.startsWith('dns') || a.startsWith('fetch'))
    .map((a) => (a.startsWith('tcp') ? a.slice(4).replace(/:\d+$/, '') + `:${a.split(':').pop()}` : a)));
  const unexpected = [...hosts].filter((h) => !(h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `fetch ${endpoint}`));
  assert.deepEqual(unexpected, [], `outbound destinations other than the configured endpoint: ${unexpected.join(', ')}`);
  assert.ok(![...hosts].some((h) => h.startsWith('dns') || h.startsWith('udp')), 'no DNS lookups or UDP traffic (a literal IP endpoint needs neither)');
});

test('static guard: the screen path names no remote host (analytics, error reporting, model hubs)', () => {
  const files = [
    'electron/ScreenshotHelper.ts', 'electron/screenshotDisplay.ts', 'electron/genieSnapshots.ts',
    ...fs.readdirSync(path.join(repoRoot, 'electron/services/screen')).filter((f) => f.endsWith('.ts')).map((f) => `electron/services/screen/${f}`),
  ];
  const offenders = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(repoRoot, f), 'utf8');
    // strip comments so documentation URLs do not count; only code may name a host
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const m of code.matchAll(/https?:\/\/[^\s'"`)]+/g)) offenders.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(offenders, [], `the screen path must not hard-code a remote host:\n${offenders.join('\n')}`);
});

test('static guard: no third-party telemetry/error-reporting SDK or host anywhere in electron/', () => {
  const banned = /posthog|app\.axiom|api\.axiom|sentry\.io|@sentry\/|mixpanel|amplitude\.com|segment\.io|datadoghq|bugsnag|google-analytics|googletagmanager|hotjar|clarity\.ms/i;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
      if (!/\.(ts|tsx|js|mjs|cjs)$/.test(e.name)) continue;
      const code = fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (banned.test(code)) hits.push(path.relative(repoRoot, p));
    }
  };
  walk(path.join(repoRoot, 'electron'));
  assert.deepEqual(hits, [], `third-party telemetry reference in non-test code:\n${hits.join('\n')}`);
});

test('canary: the tracer is not blind — a stray connection, a DNS lookup and a fetch ARE recorded', async () => {
  const other = http.createServer((_q, res) => res.end('x'));
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  const otherPort = other.address().port;
  attempts.length = 0;
  await fetch(`http://127.0.0.1:${otherPort}/`).then((r) => r.text());
  await new Promise((resolve) => dns.lookup('localhost', () => resolve()));
  await new Promise((r) => other.close(r));
  assert.ok(attempts.some((a) => a === `tcp 127.0.0.1:${otherPort}`), `stray TCP connect recorded: ${attempts.join(' | ')}`);
  assert.ok(attempts.some((a) => a.startsWith('fetch ')), 'fetch recorded');
  assert.ok(attempts.some((a) => a === 'dns lookup localhost'), 'dns recorded');
});
