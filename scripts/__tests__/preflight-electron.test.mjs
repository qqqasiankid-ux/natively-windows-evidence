// The Electron half of the preflight doctor: OS-specific logic is pure and injectable, so
// BOTH the 'darwin' and 'win32' branches run here on any host (process.platform is never touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { gather, evaluate } = require('../preflight-electron.cjs');

const okModules = ['sharp', 'better-sqlite3', 'keytar', 'sqlite-vec'].map((name) => ({ name, ok: true }));
const mac = (over = {}) => ({ platform: 'darwin', arch: 'arm64', electron: '43.0.0', systemVersion: '15.1.0', screen: 'granted', screenSources: 1, microphone: 'granted', accessibility: true,
  displays: [{ id: 1, scaleFactor: 2 }], safeStorage: true, modules: okModules, ...over });
const win = (over = {}) => ({ platform: 'win32', arch: 'x64', electron: '43.0.0', systemVersion: '10.0.22631', microphone: 'granted',
  gpu: { gpu_compositing: 'enabled', webgl: 'enabled_on', video_decode: 'disabled_software' }, displays: [{ id: 1, scaleFactor: 1.25 }], safeStorage: true, modules: okModules, ...over });
const by = (checks, name) => checks.find((c) => c.name === name);
const text = (checks) => JSON.stringify(checks);
const MAC_WORDS = /System Settings|Keychain|xcode-select|Accessibility|Screen Recording|macOS/i;
const WIN_WORDS = /Windows|DPAPI|Visual Studio|Settings > System|WDA_/i;

test('darwin: healthy machine is all ok, and remediation is macOS-only', () => {
  const checks = evaluate(mac());
  assert.deepEqual(checks.filter((c) => c.level !== 'ok'), []);
  assert.doesNotMatch(text(checks), WIN_WORDS);
});

test('darwin: ungranted Screen Recording / Microphone / Accessibility warn with System Settings paths and the restart advice', () => {
  const checks = evaluate(mac({ screen: 'denied', screenSources: undefined, microphone: 'not-determined', accessibility: false, safeStorage: false }));
  assert.equal(by(checks, 'screen-recording').level, 'warn');
  assert.match(by(checks, 'screen-recording').remediation, /Privacy & Security > Screen & System Audio Recording[\s\S]*restart the app after granting Screen Recording/);
  assert.match(by(checks, 'microphone').remediation, /Privacy & Security > Microphone/);
  assert.match(by(checks, 'accessibility').remediation, /Privacy & Security > Accessibility/);
  assert.match(by(checks, 'secure-storage').remediation, /Keychain Access/);
  assert.doesNotMatch(text(checks), WIN_WORDS);
});

test('darwin: granted but zero capture sources is flagged (stale grant until relaunch)', () => {
  assert.equal(by(evaluate(mac({ screenSources: 0 })), 'screen-recording').level, 'warn');
});

test('darwin: macOS < 14.2 names Screen Recording as the system-audio grant, >= 14.2 the Core Audio tap', () => {
  assert.match(by(evaluate(mac({ systemVersion: '14.1.2' })), 'os-version').detail, /ScreenCaptureKit/);
  assert.match(by(evaluate(mac({ systemVersion: '14.2.0' })), 'os-version').detail, /Core Audio tap/);
});

test('win32: Win11 and Win10 are told apart by build; < 19041 warns that capture-exclusion falls back to a black rectangle', () => {
  assert.match(by(evaluate(win({ systemVersion: '10.0.22631' })), 'os-version').detail, /^Windows 11 build 22631/);
  assert.match(by(evaluate(win({ systemVersion: '10.0.19045' })), 'os-version').detail, /^Windows 10 build 19045/);
  const old = by(evaluate(win({ systemVersion: '10.0.18363' })), 'os-version');
  assert.equal(old.level, 'warn');
  assert.match(old.detail, /19041[\s\S]*black rectangle/);
  assert.match(old.remediation, /Windows Update/);
  assert.equal(by(evaluate(win({ systemVersion: 'garbage' })), 'os-version').level, 'warn');
});

test('win32: healthy machine is all ok, and nothing mentions macOS', () => {
  const checks = evaluate(win());
  assert.deepEqual(checks.filter((c) => c.level !== 'ok'), []);
  assert.doesNotMatch(text(checks), MAC_WORDS);
  assert.equal(by(checks, 'screen-recording'), undefined);
  assert.equal(by(checks, 'accessibility'), undefined);
});

test('win32: mixed DPI, software compositing, denied microphone and missing DPAPI each warn with Windows-only advice', () => {
  const checks = evaluate(win({
    displays: [{ id: 1, scaleFactor: 1 }, { id: 2, scaleFactor: 1.5 }], gpu: { gpu_compositing: 'disabled_software' }, microphone: 'denied', safeStorage: false,
  }));
  assert.match(by(checks, 'display-scaling').detail, /mixed DPI.*1x, 1\.5x/);
  assert.match(by(checks, 'display-scaling').remediation, /Settings > System > Display/);
  assert.equal(by(checks, 'gpu').level, 'warn');
  assert.match(by(checks, 'gpu').remediation, /graphics driver/);
  assert.match(by(checks, 'microphone').remediation, /Settings > Privacy & security > Microphone/);
  assert.match(by(checks, 'secure-storage').detail, /DPAPI/);
  assert.doesNotMatch(text(checks), MAC_WORDS);
});

test('a native module that fails to load is a hard fail with a per-platform rebuild recipe', () => {
  const modules = [...okModules.slice(0, 1), { name: 'better-sqlite3', ok: false, error: 'ERR_DLOPEN_FAILED' }];
  const m = by(evaluate(mac({ modules })), 'native-modules');
  assert.equal(m.level, 'fail');
  assert.match(m.detail, /better-sqlite3 \(ERR_DLOPEN_FAILED\)/);
  assert.match(m.remediation, /rebuild:native[\s\S]*xcode-select/);
  assert.doesNotMatch(m.remediation, /Visual Studio/);
  const w = by(evaluate(win({ modules })), 'native-modules');
  assert.match(w.remediation, /rebuild:native[\s\S]*Visual Studio Build Tools/);
  assert.doesNotMatch(w.remediation, /xcode/);
});

test('gather(darwin) never prompts: Accessibility asked with false, no capture probe unless Screen Recording is already granted', async () => {
  const calls = [];
  const deps = (screen) => ({
    platform: 'darwin', arch: 'arm64', electronVersion: '43.0.0', getSystemVersion: () => '15.1.0', getAllDisplays: () => [{ id: 1, scaleFactor: 2, bounds: { width: 1, height: 1 } }],
    safeStorage: { isEncryptionAvailable: () => true },
    systemPreferences: {
      getMediaAccessStatus: (t) => { calls.push(`status:${t}`); return t === 'screen' ? screen : 'granted'; },
      isTrustedAccessibilityClient: (prompt) => { calls.push(`ax:${prompt}`); return false; },
    },
    getScreenSourceCount: async () => { calls.push('getSources'); return 2; },
    requireModule: (n) => (n === 'better-sqlite3' ? class { close() {} } : { getLoadablePath: () => '/x' }),
  });
  const denied = await gather(deps('denied'));
  assert.deepEqual(calls.filter((c) => c.startsWith('ax')), ['ax:false']);
  assert.ok(!calls.includes('getSources'), 'getSources would trigger the Screen Recording prompt');
  assert.equal(denied.screenSources, undefined);
  const granted = await gather(deps('granted'));
  assert.equal(granted.screenSources, 2);
  assert.equal(calls.filter((c) => c === 'getSources').length, 1);
});

test('gather(win32) reads no macOS-only state, survives throwing getters, and opens better-sqlite3 (a bare require would miss an ABI mismatch)', async () => {
  const calls = [];
  const facts = await gather({
    platform: 'win32', arch: 'x64', electronVersion: '43.0.0', getSystemVersion: () => { throw new Error('boom'); }, getAllDisplays: () => [{ id: 1, scaleFactor: 1, bounds: { width: 1920, height: 1080 } }],
    safeStorage: { isEncryptionAvailable: () => { throw new Error('boom'); } },
    systemPreferences: { getMediaAccessStatus: (t) => { calls.push(t); return 'granted'; }, isTrustedAccessibilityClient: () => { calls.push('ax'); return true; } },
    getGPUFeatureStatus: () => ({ gpu_compositing: 'enabled' }),
    requireModule: (n) => { if (n === 'better-sqlite3') return class { constructor() { throw Object.assign(new Error('wrong ABI'), { code: 'ERR_DLOPEN_FAILED' }); } }; return { getLoadablePath: () => '/x' }; },
  });
  assert.deepEqual(calls, ['microphone']);
  assert.equal(facts.systemVersion, undefined);
  assert.equal(facts.safeStorage, undefined);
  assert.deepEqual(facts.modules.filter((m) => !m.ok), [{ name: 'better-sqlite3', ok: false, error: 'ERR_DLOPEN_FAILED' }]);
  assert.ok(evaluate(facts).some((c) => c.name === 'native-modules' && c.level === 'fail'));
});
