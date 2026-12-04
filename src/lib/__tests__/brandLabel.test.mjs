import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandOrNeutral, isRendererUndetectable, neutralizeBrandText, setRendererUndetectable } from '../brandLabel.ts';

test('brandOrNeutral follows renderer undetectable mode', () => {
  setRendererUndetectable(false);
  assert.equal(isRendererUndetectable(), false);
  assert.equal(brandOrNeutral('Natively'), 'Natively');
  assert.equal(brandOrNeutral('Natively API', 'Managed API'), 'Natively API');
  setRendererUndetectable(true);
  assert.equal(isRendererUndetectable(), true);
  assert.equal(brandOrNeutral('Natively'), 'App');
  assert.equal(brandOrNeutral('Natively API', 'Managed API'), 'Managed API');
  assert.equal(brandOrNeutral('Natively Pro', 'Pro'), 'Pro');
  assert.equal(neutralizeBrandText('Start Natively with Natively API and Natively Pro'), 'Start App with Managed API and Pro');
  setRendererUndetectable(false);
});
