// Gate 4 (display-refresh): a monitor change must put the overlay back on a
// real display and keep the 3:2 launcher shape, and main must re-assert capture
// exclusion + stealth after it. The bounds math is pure (same code on Windows
// and macOS); the wiring pins prove both sides are actually called.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const { intersectsArea, isWindowOnAnyDisplay, recoverBoundsForDisplayChange } =
  require('../../../dist-electron/electron/utils/displayRecovery.js');

const primary = { x: 0, y: 25, width: 1440, height: 850 };
const secondary = { x: -1920, y: -1000, width: 1920, height: 950 };

describe('bounds recovery', () => {
  test('overlap is strict: a window parked exactly beside a display is off it', () => {
    assert.equal(intersectsArea({ x: 0, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 100, height: 100 }), false);
    assert.equal(intersectsArea({ x: 99, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 100, height: 100 }), true);
  });

  test('a window on a removed display is centered on the surviving one', () => {
    const gone = { x: -1800, y: -900, width: 1200, height: 800 };
    assert.equal(isWindowOnAnyDisplay(gone, [primary]), false);
    assert.deepEqual(recoverBoundsForDisplayChange(gone, primary, false, { launcher: true }), {
      x: 120, y: 50, width: 1200, height: 800,
    });
  });

  test('a window still on a display keeps its position when it fits', () => {
    const bounds = { x: 120, y: 50, width: 1200, height: 800 };
    assert.equal(isWindowOnAnyDisplay(bounds, [primary, secondary]), true);
    assert.deepEqual(recoverBoundsForDisplayChange(bounds, primary, true, { launcher: true }), bounds);
  });

  test('a shrunk work area clamps the window back inside it', () => {
    const bounds = { x: 900, y: 700, width: 1000, height: 700 };
    assert.deepEqual(recoverBoundsForDisplayChange(bounds, { x: 0, y: 0, width: 800, height: 600 }, true, { launcher: true }), {
      x: 0, y: 67, width: 800, height: 533,
    });
  });

  test('the overlay (non-launcher) keeps its 3:2-free size while clamped', () => {
    const bounds = { x: 1400, y: 800, width: 900, height: 400 };
    assert.deepEqual(recoverBoundsForDisplayChange(bounds, primary, true), {
      x: 540, y: 475, width: 900, height: 400,
    });
  });
});

describe('wiring', () => {
  const helper = fs.readFileSync(path.join(ROOT, 'electron/WindowHelper.ts'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');

  test('WindowHelper recovers the launcher and the overlay group', () => {
    assert.match(helper, /public recoverAfterDisplayChange\(\): void/);
    assert.match(helper, /recoverBoundsForDisplayChange\(/);
    assert.match(helper, /clampOverlayGroupIntoWorkArea\(\)/);
  });

  test('main debounces display-metrics-changed and re-asserts stealth', () => {
    assert.match(main, /screen\.on\('display-metrics-changed', recoverOnDisplayMetricsChange\)/);
    assert.match(main, /displayRecoveryTimer = setTimeout\([\s\S]{0,600}\}, 250\)/);
    assert.match(main, /public recoverAfterDisplayChange\(\): void \{[\s\S]{0,600}reassertAllContentProtection\(\)[\s\S]{0,600}reassertUndetectableStealth\(\)/);
  });
});
