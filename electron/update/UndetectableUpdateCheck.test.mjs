// Undetectable mode must not reach the update feed. The 10s auto check and the
// Settings button (checkForUpdates → GitHub API or electron-updater) are both
// gated. Normal mode still checks.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');

function slice(from, to) {
  const start = main.indexOf(from);
  const end = main.indexOf(to, start + from.length);
  assert.ok(start !== -1 && end !== -1, `slice not found: ${from} … ${to}`);
  return main.slice(start, end);
}

test('undetectable mode skips both update-feed checks', () => {
  const auto = slice('Start checking for updates', 'private async checkForUpdatesManual');
  assert.ok(
    auto.indexOf('this.isUndetectable') < auto.indexOf('checkForUpdatesAndNotify'),
    'the startup check must see isUndetectable before it requests the feed',
  );

  const manual = slice('public async checkForUpdates(', 'checkForUpdates failed');
  // The gate also covers exam mode (same no-network-egress rule), hence the `||`.
  const gate = manual.indexOf('if (this.isUndetectable || this.getExamMode())');
  assert.ok(gate !== -1, 'checkForUpdates must gate on isUndetectable');
  assert.ok(gate < manual.indexOf('checkForUpdatesManual'), 'dev GitHub API path must stay behind the gate');
  assert.ok(gate < manual.indexOf('checkForUpdatesAndNotify'), 'packaged feed path must stay behind the gate');
  assert.match(manual, /if \(!app\.isPackaged\)/, 'normal mode still branches on app.isPackaged');
  assert.doesNotMatch(manual, /process\.env\.NODE_ENV/);
});
