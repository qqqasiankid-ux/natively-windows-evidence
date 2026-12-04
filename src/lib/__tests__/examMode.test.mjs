import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enableExamMode } from '../examMode.mjs';

test('exam mode toggle applies the stealth bundle and restores overlay protections when turned off', () => {
  const calls = [];
  const setters = {
    setUndetectable: (v) => calls.push(['undetectable', v]),
    setDisguise: (v) => calls.push(['disguise', v]),
    setContentProtection: (v) => calls.push(['contentProtection', v]),
    setFastResponse: (v) => calls.push(['fastResponse', v]),
    setExamMode: (v) => calls.push(['examMode', v]),
  };

  enableExamMode(true, setters);
  assert.deepEqual(calls, [
    ['disguise', 'activity'],
    ['undetectable', true],
    ['contentProtection', true],
    ['fastResponse', true],
    ['examMode', true],
  ]);

  calls.length = 0;
  enableExamMode(false, setters);
  assert.deepEqual(calls, [
    ['disguise', 'none'],
    ['contentProtection', false],
    ['examMode', false],
  ]);
});
