// Same-window navigation must not hand a remote page the preload bridge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

const outfile = path.join(os.tmpdir(), `windowOpenPolicy-${process.pid}.cjs`);
esbuild.buildSync({
  entryPoints: [path.join(repoRoot, 'electron/utils/windowOpenPolicy.ts')],
  outfile,
  bundle: true,
  format: 'cjs',
  platform: 'node',
});
const { allowsInAppNavigation, isAppPreloadOrigin, shouldOpenExternally } = require(outfile);

const APP_HTTP = 'http://127.0.0.1:5180/?window=launcher';
const APP_FILE = 'file:///Users/x/dist/index.html?window=overlay';

test('in-app http and file navigations stay, foreign origins do not', () => {
  assert.equal(allowsInAppNavigation(APP_HTTP, 'http://127.0.0.1:5180/?window=notes'), true);
  assert.equal(allowsInAppNavigation(APP_HTTP, 'http://localhost:5180/'), false);
  assert.equal(allowsInAppNavigation(APP_HTTP, 'https://evil.example/phish'), false);
  assert.equal(allowsInAppNavigation(APP_HTTP, 'data:text/html,<script>1</script>'), false);
  assert.equal(allowsInAppNavigation(APP_HTTP, 'javascript:alert(1)'), false);
  assert.equal(allowsInAppNavigation(APP_FILE, 'file:///Users/x/dist/index.html?window=notes'), true);
  assert.equal(allowsInAppNavigation(APP_FILE, 'file:///Users/x/dist/other.html'), true);
  assert.equal(allowsInAppNavigation(APP_FILE, 'file:///tmp/evil.html'), false);
  assert.equal(allowsInAppNavigation(APP_FILE, 'file:///Users/x/dist-evil/index.html'), false);
  assert.equal(allowsInAppNavigation(APP_FILE, 'file:///Users/x/dist/../tmp/evil.html'), false);
  assert.equal(allowsInAppNavigation('file:///index.html', 'file:///tmp/evil.html'), false);
  assert.equal(allowsInAppNavigation('file:///index.html', 'file:///index.html?window=notes'), true);
  assert.equal(allowsInAppNavigation(APP_FILE, 'https://evil.example/'), false);
  assert.equal(allowsInAppNavigation(APP_FILE, 'data:text/html,hi'), false);
  assert.equal(allowsInAppNavigation(APP_HTTP, 'not a url'), false);
  assert.equal(allowsInAppNavigation('not a url', APP_HTTP), false);
});

test('preload exposes the bridge only on app pages, including the data: catcher', () => {
  assert.equal(isAppPreloadOrigin(APP_HTTP), true);
  assert.equal(isAppPreloadOrigin('http://localhost:5180/?window=settings'), true);
  assert.equal(isAppPreloadOrigin(APP_FILE), true);
  assert.equal(isAppPreloadOrigin('data:text/html;charset=utf-8,hi'), true);
  assert.equal(isAppPreloadOrigin('https://evil.example/'), false);
  assert.equal(isAppPreloadOrigin('http://127.0.0.1.evil.example/'), false);
  assert.equal(isAppPreloadOrigin('http://evil.example/?q=http://127.0.0.1:5180'), false);
  assert.equal(isAppPreloadOrigin('javascript:alert(1)'), false);
  assert.equal(shouldOpenExternally('https://natively.software/docs'), true);
  assert.equal(shouldOpenExternally('http://evil.example/'), false);
});

test('main cancels foreign navigations and redirects, and blocks webviews', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const start = src.indexOf("app.on('web-contents-created'");
  const handler = src.slice(start, src.indexOf("app.on('browser-window-created'", start));
  const denyAt = handler.indexOf("return { action: 'deny' };");
  assert.equal((handler.slice(0, denyAt).match(/shell\.openExternal\(/g) || []).length, 1);
  for (const event of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    assert.ok(handler.indexOf(event) > denyAt, event);
  }
  const nav = handler.slice(handler.indexOf("contents.on('will-navigate'"), handler.indexOf("contents.on('will-redirect'"));
  assert.match(nav, /allowsInAppNavigation\(contents\.getURL\(\), url\)/);
  assert.match(nav, /event\.preventDefault\(\)/);
  assert.match(nav, /shouldOpenExternally\(url\)/);
  assert.match(nav, /catch \{[^}]*event\.preventDefault\(\)/);
  const redirect = handler.slice(handler.indexOf("contents.on('will-redirect'"), handler.indexOf("contents.on('will-attach-webview'"));
  assert.equal(redirect.includes('openExternal'), false);
  assert.match(redirect, /event\.preventDefault\(\)/);
});

test('preload gates electronAPI, and chat links leave the window', () => {
  const preload = fs.readFileSync(path.join(repoRoot, 'electron/preload.ts'), 'utf8');
  const expose = preload.indexOf("contextBridge.exposeInMainWorld('electronAPI'");
  const gate = preload.lastIndexOf('isAppPreloadOrigin(', expose);
  assert.ok(gate !== -1 && gate < expose);
  const md = fs.readFileSync(path.join(repoRoot, 'src/components/chatMarkdown.tsx'), 'utf8');
  assert.match(md, /target: '_blank', rel: 'noopener noreferrer'/);
});
