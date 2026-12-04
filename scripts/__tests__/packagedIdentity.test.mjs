// The packaged app must present the stealth alias on disk and Vexl where the
// user looks. Pure checks, shared by the macOS and Windows release workflows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMacIdentity, checkWindowsArtifacts } from '../verify-packaged-identity.mjs';

const disguise = 'corespeechd';
const brand = { displayName: 'Vexl', bundleId: 'ai.vexl.assistant' };

test('the intended macOS identity passes', () => {
  assert.deepEqual(checkMacIdentity({
    CFBundleIdentifier: 'ai.vexl.assistant', CFBundleName: 'corespeechd', CFBundleDisplayName: 'Vexl',
  }, disguise, brand), []);
});

test('a brand-named executable (helper lookup crash) fails', () => {
  const errors = checkMacIdentity({
    CFBundleIdentifier: 'ai.vexl.assistant', CFBundleName: 'Vexl', CFBundleDisplayName: 'Vexl',
  }, disguise, brand);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /CFBundleName/);
});

test('the old alias bundle id fails', () => {
  const errors = checkMacIdentity({
    CFBundleIdentifier: 'com.apple.corespeechd', CFBundleName: 'corespeechd', CFBundleDisplayName: 'Vexl',
  }, disguise, brand);
  assert.match(errors[0], /CFBundleIdentifier/);
});

test('Windows artifacts keep the stealth product name', () => {
  assert.deepEqual(checkWindowsArtifacts(['/x/corespeechd-Setup-3.2.1.exe', '/x/corespeechd-3.2.1-x64.exe'], 'corespeechd'), []);
  assert.equal(checkWindowsArtifacts(['/x/Vexl-Setup.exe'], 'corespeechd').length, 1);
  assert.equal(checkWindowsArtifacts(['/x/readme.txt'], 'corespeechd').length, 1);
});
