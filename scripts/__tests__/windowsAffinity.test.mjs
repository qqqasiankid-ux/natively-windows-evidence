// Pure parsing for the Windows capture-exclusion harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseProbeOutput, isCaptureExcluded,
  WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WDA_NONE, WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE,
} from '../lib/windows-affinity.mjs';

test('the PowerShell probe line is parsed into flags', () => {
  const p = parseProbeOutput('True|17|128\n');
  assert.equal(p.ok, true);
  assert.equal(p.affinity, WDA_EXCLUDEFROMCAPTURE);
  assert.equal(p.hasToolWindow, true);
  assert.equal(p.hasNoActivate, false);
});

test('NOACTIVATE and TOOLWINDOW are read from the ex-style', () => {
  const p = parseProbeOutput(`True|0|${WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE}`);
  assert.equal(p.hasToolWindow, true);
  assert.equal(p.hasNoActivate, true);
});

test('capture exclusion accepts both documented values', () => {
  assert.equal(isCaptureExcluded(WDA_EXCLUDEFROMCAPTURE), true);
  assert.equal(isCaptureExcluded(WDA_MONITOR), true);
  assert.equal(isCaptureExcluded(WDA_NONE), false);
  assert.equal(isCaptureExcluded(0x10), false);
});
