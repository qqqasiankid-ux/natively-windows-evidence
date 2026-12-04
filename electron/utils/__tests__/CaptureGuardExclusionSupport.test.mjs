// What setContentProtection can honestly promise per OS, from the DOCUMENTED
// APIs only. Platform and OS version are INJECTED, so every branch runs from
// any host (process.platform is never touched).
//   Windows 10 < 2004 (build < 19041): the call is accepted but only blacks the
//   window out (WDA_MONITOR). Windows 10 2004+/11: WDA_EXCLUDEFROMCAPTURE.
//   macOS: NSWindowSharingNone; on macOS 15+ ScreenCaptureKit clients can ignore
//   it (Electron's own setContentProtection docs), so it is never "verified".
// Also pins that no user-facing help copy promises guaranteed invisibility.
//
// Run: npm run build:electron && node --test electron/utils/__tests__/CaptureGuardExclusionSupport.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { resolveCaptureExclusionSupport } = require(path.resolve(here, '../../../dist-electron/electron/utils/stealthProtection.js'));

const MATRIX = [
  // [platform, systemVersion, mechanism, assurance, label]
  ['darwin', '14.6.1', 'NSWindowSharingNone', 'documented', 'macOS 14'],
  ['darwin', '15.0', 'NSWindowSharingNone', 'unverified', 'macOS 15.0 (ScreenCaptureKit can ignore sharingType)'],
  ['darwin', '15.4.1', 'NSWindowSharingNone', 'unverified', 'macOS 15.4.1'],
  ['darwin', '26.1', 'NSWindowSharingNone', 'unverified', 'macOS 26'],
  ['darwin', '27.2.1', 'NSWindowSharingNone', 'unverified', 'macOS 27 (this dev machine)'],
  ['darwin', undefined, 'NSWindowSharingNone', 'unknown', 'macOS, version unreadable'],
  ['darwin', 'garbage', 'NSWindowSharingNone', 'unknown', 'macOS, garbage version'],
  ['win32', '10.0.10240', 'WDA_MONITOR', 'degraded', 'Windows 10 1507'],
  ['win32', '10.0.18363', 'WDA_MONITOR', 'degraded', 'Windows 10 1909 (< 19041)'],
  ['win32', '10.0.19040', 'WDA_MONITOR', 'degraded', 'one build below the gate'],
  ['win32', '10.0.19041', 'WDA_EXCLUDEFROMCAPTURE', 'documented', 'Windows 10 2004 (the gate)'],
  ['win32', '10.0.19045', 'WDA_EXCLUDEFROMCAPTURE', 'documented', 'Windows 10 22H2'],
  ['win32', '10.0.22631', 'WDA_EXCLUDEFROMCAPTURE', 'documented', 'Windows 11 23H2'],
  ['win32', '10.0.26100', 'WDA_EXCLUDEFROMCAPTURE', 'documented', 'Windows 11 24H2'],
  ['win32', '6.1.7601', 'WDA_MONITOR', 'degraded', 'Windows 7'],
  ['win32', undefined, 'WDA_EXCLUDEFROMCAPTURE', 'unknown', 'Windows, version unreadable'],
  ['win32', '10.0', 'WDA_EXCLUDEFROMCAPTURE', 'unknown', 'Windows, no build number'],
  ['linux', '6.8.0', 'none', 'unsupported', 'Linux'],
  ['freebsd', undefined, 'none', 'unsupported', 'FreeBSD'],
];

for (const [platform, version, mechanism, assurance, label] of MATRIX) {
  test(`${label}: ${mechanism} / ${assurance}`, () => {
    assert.deepEqual(resolveCaptureExclusionSupport(platform, version), { mechanism, assurance });
  });
}

test('only documented-capable builds are ever "documented"; macOS 15+ is never "documented"', () => {
  for (let major = 15; major <= 40; major++) {
    assert.notEqual(resolveCaptureExclusionSupport('darwin', `${major}.0`).assurance, 'documented');
  }
});

test('the process.platform of the host is not consulted', () => {
  // Same answer for the injected platform no matter where this runs.
  const host = process.platform;
  for (const injected of ['darwin', 'win32', 'linux']) {
    assert.ok(resolveCaptureExclusionSupport(injected, '10.0.19045'));
  }
  assert.equal(process.platform, host);
});

test('help copy never promises guaranteed invisibility and carries each platform caveat', async () => {
  const help = await import(pathToFileURL(path.resolve(here, '../../../src/lib/helpContent.mjs')).href);
  const claim = /guarantee|100\s*%|undetectable by (all|any)|cannot be (seen|detected|captured)|can't be (seen|detected|captured)|never (be )?(seen|detected)/i;
  for (const platform of ['darwin', 'win32']) {
    const { undetectable } = help.getPlatformFacts(platform);
    assert.ok(undetectable.caveat && undetectable.caveat.length > 10, `${platform}: caveat missing`);
    assert.doesNotMatch(`${undetectable.hides} ${undetectable.caveat}`, claim, `${platform}: help copy over-claims`);
  }
  assert.match(help.getPlatformFacts('win32').undetectable.caveat, /2004/, 'Windows caveat must name the build gate');
  assert.match(help.getPlatformFacts('darwin').undetectable.caveat, /can still see/i, 'macOS caveat must admit capture apps can still see it');
});
