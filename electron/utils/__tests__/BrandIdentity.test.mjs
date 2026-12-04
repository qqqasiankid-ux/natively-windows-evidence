// Rebrand (section 6): the user-visible product is "Vexl", while the on-disk
// stealth identity (executable / bundle / helpers) stays the system-daemon alias
// so a proctoring scanner does not read a product name. These pins keep the two
// deliberately separate.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const brand = require('../../../scripts/brand-name.cjs');

describe('brand identity', () => {
  test('the product name is a crisp 4–5 letter word', () => {
    assert.match(brand.displayName, /^[A-Z][a-z]{3,4}$/);
    assert.equal(brand.displayName, 'Vexl');
  });

  test('installer surfaces show the brand', () => {
    assert.equal(pkg.build?.mac?.extendInfo?.CFBundleDisplayName, brand.displayName);
    assert.equal(pkg.build?.nsis?.shortcutName, brand.displayName);
    assert.equal(pkg.build?.dmg?.title, brand.displayName);
  });

  test('the on-disk stealth identity is unchanged', () => {
    const disguise = require('../../../scripts/disguise-name.cjs');
    assert.equal(pkg.build?.productName, disguise.darwin);
    assert.equal(pkg.build?.win?.executableName, disguise.win32);
    // CFBundleName must stay the builder default (= productName) or Electron
    // cannot find its helper app at launch.
    assert.ok(!('CFBundleName' in (pkg.build?.mac?.extendInfo ?? {})));
  });

  test('the renderer transform brands text without touching identifiers or domains', () => {
    const vite = fs.readFileSync(path.join(ROOT, 'vite.config.mts'), 'utf8');
    assert.match(vite, /const BRAND_NAME = 'Vexl'/);
    assert.match(vite, /Natively\(\?!\[\\w-\]\)/);
    assert.match(vite, /plugins: \[brandRendererText\(\), react\(\)/);
  });

  test('native dialogs use the brand, and the neutral fallback is preserved', () => {
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
    assert.match(main, /const BRAND_DISPLAY_NAME = 'Vexl'/);
    assert.match(main, /branded\.replace\(\/\\bNatively\\b\/g, BRAND_DISPLAY_NAME\)/);
    assert.match(main, /brandedText\.replace\(\/\\bVexl\\b\/g, 'This app'\)/);
  });

  test('the ad-hoc signer brands only the display name', () => {
    const sign = fs.readFileSync(path.join(ROOT, 'scripts/ad-hoc-sign.js'), 'utf8');
    assert.match(sign, /BRAND_DISPLAY_NAME/);
    assert.match(sign, /Set :CFBundleDisplayName '\$\{BRAND_DISPLAY_NAME\}'/);
    assert.doesNotMatch(sign, /Set :CFBundleName ['"]\$\{BRAND_DISPLAY_NAME\}/);
  });
});
