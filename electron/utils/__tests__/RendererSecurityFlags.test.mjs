// Section 5: renderer security flags. Every BrowserWindow must isolate the
// renderer; the shell CSP must deny object/base injection and inline eval.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const electronSources = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full); }
    else if (entry.name.endsWith('.ts')) electronSources.push(full);
  }
})(path.join(ROOT, 'electron'));

describe('BrowserWindow isolation', () => {
  test('no window enables node integration or disables context isolation', () => {
    for (const file of electronSources) {
      const src = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(src, /nodeIntegration:\s*true/, path.relative(ROOT, file));
      assert.doesNotMatch(src, /contextIsolation:\s*false/, path.relative(ROOT, file));
    }
  });

  test('every webPreferences block states both flags explicitly', () => {
    let blocks = 0;
    for (const file of electronSources) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/webPreferences:\s*\{([\s\S]{0,500}?)\}/g)) {
        blocks++;
        assert.match(m[1], /contextIsolation:\s*true/, `${path.relative(ROOT, file)}: contextIsolation`);
        assert.match(m[1], /nodeIntegration:\s*false/, `${path.relative(ROOT, file)}: nodeIntegration`);
      }
    }
    assert.ok(blocks >= 10, `expected the known window set, found ${blocks}`);
  });
});

describe('shell CSP', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  test('no eval, no object, no base injection', () => {
    assert.doesNotMatch(html, /unsafe-eval/);
    assert.match(html, /object-src 'none'/);
    assert.match(html, /base-uri 'none'/);
  });

  test('scripts are hash/served-only (no unsafe-inline in script-src)', () => {
    const scriptSrc = /script-src([^;]*)/.exec(html)?.[1] ?? '';
    assert.ok(scriptSrc.length > 0, 'script-src present');
    assert.doesNotMatch(scriptSrc, /unsafe-inline/);
    assert.doesNotMatch(scriptSrc, /https:/);
  });

  test('the capture fallback page is locked down', () => {
    const capture = fs.readFileSync(path.join(ROOT, 'electron/audio/fallback/capture.html'), 'utf8');
    assert.match(capture, /default-src 'none'/);
    assert.match(capture, /worker-src blob:/);
  });
});
