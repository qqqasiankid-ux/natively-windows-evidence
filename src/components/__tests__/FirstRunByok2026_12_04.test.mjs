// First-run BYOK (section 6): a fresh install can go straight to Settings › AI
// Providers from the welcome screen — no .env editing, no plan required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the welcome screen offers the BYOK path', () => {
  const welcome = read('src/components/onboarding/WelcomeScreen.tsx');
  assert.match(welcome, /onUseOwnKeys\?: \(\) => void/);
  assert.match(welcome, /tr\('Use my own API keys'\)/);
  assert.match(welcome, /onClick=\{onUseOwnKeys\}/);
});

test('it opens AI Providers and finishes onboarding', () => {
  const flow = read('src/components/onboarding/WelcomeFlow.tsx');
  assert.match(flow, /openSettingsTab\?\.\('ai-providers'\)/);
  assert.match(flow, /<WelcomeLeft onGetStarted=\{startTour\} onUseOwnKeys=\{openOwnKeys\} \/>/);
});

test('the copy is translated in all four languages', () => {
  const dict = read('src/i18n.onboarding.ts');
  assert.match(dict, /'Use my own API keys': \['[^']+', '[^']+', '[^']+', '[^']+'\]/);
});
