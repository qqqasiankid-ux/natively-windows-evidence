// The per-meeting AI budget must be configurable in the GUI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const src = fs.readFileSync(path.join(ROOT, 'src/components/SettingsOverlay.tsx'), 'utf8');

test('the settings panel reads and writes sessionTokenCap', () => {
  assert.match(src, /const \[sessionTokenCap, setSessionTokenCap\] = useState\(0\)/);
  assert.match(src, /getSetting\?\.\('sessionTokenCap'\)/);
  assert.match(src, /setSetting\?\.\('sessionTokenCap', sessionTokenCap\)/);
});

test('the panel shows live spend/refusals from get-session-budget', () => {
  assert.match(src, /getSessionBudget\?\.\(\)/);
  assert.match(src, /setInterval\(load, 5000\)/);
  assert.match(src, /calls refused/);
});

test('the control is bounded and explained', () => {
  assert.match(src, /min=\{0\}/);
  assert.match(src, /max=\{10000000\}/);
  assert.match(src, /t\('Meeting AI budget'\)/);
  assert.match(src, /0 means unlimited/);
});
