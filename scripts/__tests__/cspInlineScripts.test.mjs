import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stampInlineScriptCsp } from '../cspInlineScripts.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function cspOf(html) {
  const m = html.match(/http-equiv="Content-Security-Policy"\s*content="([^"]*)"/);
  assert.ok(m, 'CSP meta tag');
  return m[1];
}

function directive(csp, name) {
  return csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' '));
}

test('renderer CSP blocks remote script hosts and unsafe-inline scripts', () => {
  const csp = cspOf(indexHtml);
  const scriptSrc = directive(csp, 'script-src');
  assert.equal(scriptSrc, "script-src 'self'");
  assert.doesNotMatch(scriptSrc, /unsafe-inline|googletagmanager/);
  assert.doesNotMatch(csp, /googletagmanager|google-analytics|campaign-sand/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /default-src 'self'/);
  // The <style> block and the body style attribute still need this.
  assert.match(directive(csp, 'style-src'), /'unsafe-inline'/);
});

test('stamped script-src allows the two boot scripts and nothing inline-unsafe', () => {
  const stamped = stampInlineScriptCsp(indexHtml);
  const scriptSrc = directive(cspOf(stamped), 'script-src');
  const bodies = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter((m) => !/\bsrc\s*=/i.test(m[1]) && m[2].trim())
    .map((m) => m[2]);
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    const hash = `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
    assert.ok(scriptSrc.includes(hash), hash);
  }
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  assert.match(scriptSrc, /script-src 'self'/);
});

test('external scripts are not hashed and an already-stamped policy is stable', () => {
  const html = `<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'; object-src 'none'"><script src="/ok.js"></script><script>var a = 1;</script>`;
  const once = stampInlineScriptCsp(html);
  const hash = `'sha256-${createHash('sha256').update('var a = 1;').digest('base64')}'`;
  assert.match(once, new RegExp(`script-src 'self' ${hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.doesNotMatch(once, /unsafe-inline/);
  assert.equal(stampInlineScriptCsp(once), once);
});

test('analytics does not load a remote script, and App waits for the telemetry switch', () => {
  const svc = fs.readFileSync(path.join(root, 'src/lib/analytics/analytics.service.ts'), 'utf8');
  assert.doesNotMatch(svc, /googletagmanager|gtag\/js|createElement\(\s*['"]script['"]\s*\)/);
  const app = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const at = app.indexOf('analytics.initAnalytics()');
  assert.ok(at > 0);
  const before = app.slice(Math.max(0, at - 600), at);
  assert.match(before, /getUsageStatistics/);
  assert.match(before, /=== false\) return/);
});
