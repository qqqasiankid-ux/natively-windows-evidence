// The macOS stealth harness must keep checking the OS's own view: accessory
// activation policy, sanitized titles, and the disguise alias.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = fs.readFileSync(path.join(ROOT, 'scripts/verify-macos-stealth.mjs'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('it checks activation policy through lsappinfo', () => {
  assert.match(src, /type="UIElement"/);
  assert.match(src, /lsappinfo.*find.*pid=/);
});

test('it rejects any branded window title and allows the dev bundle name', () => {
  assert.match(src, /scripts', 'brand-name\.cjs'/);
  assert.match(src, /scripts', 'disguise-name\.cjs'/);
  assert.match(src, /allowed\.has\(title\)/);
  assert.match(src, /devName/);
});

test('it is wired as a repeatable check and boots the real app', () => {
  assert.equal(pkg.scripts['test:stealth:mac'], 'node scripts/verify-macos-stealth.mjs --seconds=60');
  assert.match(src, /NATIVELY_AGENT_USER_DATA/);
  assert.match(src, /isUndetectable: true/);
});
