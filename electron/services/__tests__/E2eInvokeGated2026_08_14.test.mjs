// F-117 regression pin (audit/autopilot-2026-08-14).
//
// preload's e2eInvoke was an UNCONDITIONAL passthrough:
// (channel, ...args) => ipcRenderer.invoke(channel, ...args). The inline
// comment claimed it was a no-op in shipped apps, but NATIVELY_E2E gates only
// the __e2e__:* HANDLERS — not the channel argument — so any renderer code
// could reach every production channel ('quit-app', 'set-openai-api-key',
// 'delete-meeting', …), defeating the curated bridge's containment.
// Live-reproduced in scripts/audit/F-117-repro.mjs (production channel
// invoked without the env pre-fix; undefined post-fix, still available under
// NATIVELY_E2E=1 for the e2e probes).
//
// Contract pinned here: the e2eInvoke implementation is exposed only behind
// NATIVELY_E2E === '1' AND an unpackaged build (process.defaultApp / dev binary).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'preload.ts'), 'utf8');

test('e2eInvoke is exposed only behind the NATIVELY_E2E gate', () => {
  const impl = preload.lastIndexOf('e2eInvoke: (channel');
  assert.notEqual(impl, -1, 'e2eInvoke implementation not found');
  const before = preload.slice(Math.max(0, impl - 700), impl);
  assert.ok(
    /process\.env\.NATIVELY_E2E === '1' && !isPackaged/.test(before),
    'e2eInvoke must sit inside the NATIVELY_E2E && !isPackaged spread — an unconditional passthrough reaches every production channel (F-117 / CRITICAL-6)'
  );
  assert.match(preload, /defaultApp/, 'preload packaged check must use process.defaultApp, not app.isPackaged');
});

test('packaged builds ignore NATIVELY_E2E handlers and NATIVELY_OPEN_DEVTOOLS', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', '..', 'ipcHandlers.ts'), 'utf8');
  const win = fs.readFileSync(path.join(__dirname, '..', '..', 'WindowHelper.ts'), 'utf8');
  assert.match(ipc, /if \(!app\.isPackaged && process\.env\.NATIVELY_E2E === '1'\)/);
  assert.match(win, /NATIVELY_OPEN_DEVTOOLS === '1' && !app\.isPackaged/);
});
