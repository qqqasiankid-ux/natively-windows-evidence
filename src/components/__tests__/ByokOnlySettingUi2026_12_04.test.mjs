// The BYOK-only setting must have a GUI switch, not just an env var.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const src = fs.readFileSync(path.join(ROOT, 'src/components/SettingsOverlay.tsx'), 'utf8');

test('the settings panel reads and writes byokOnly', () => {
  assert.match(src, /const \[byokOnly, setByokOnly\] = useState\(false\)/);
  assert.match(src, /getSetting\?\.\('byokOnly'\)/);
  assert.match(src, /setSetting\?\.\('byokOnly', next\)/);
});

test('the switch says what it does', () => {
  assert.match(src, /t\('BYOK only'\)/);
  assert.match(src, /managed-backend call locally/i);
});
