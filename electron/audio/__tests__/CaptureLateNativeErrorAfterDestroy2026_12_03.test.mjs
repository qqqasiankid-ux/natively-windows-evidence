// A native capture callback can still deliver an error AFTER destroy(): the
// native stop is deferred, and a device pulled / stream stopped by the platform
// reports through the same threadsafe callback. destroy() has already removed
// every listener, and EventEmitter THROWS on an unheard 'error' — out of the
// napi callback, i.e. an uncaughtException, which main.ts turns into
// "close the database and exit". Same code on macOS (CoreAudio) and Windows
// (WASAPI); the native layer is faked, the JS wrapper is the real one.
//
// Harness: fake native module injection as in MicFailedStartReleasesHandle2026_08_14.
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/CaptureLateNativeErrorAfterDestroy2026_12_03.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distRoot = path.resolve(__dirname, '../../../dist-electron/electron/audio');

const callbacks = {};
const fake = (key) => function () {
  return {
    start(cb) { callbacks[key] = cb; },
    stop() {},
    getSampleRate: () => 16000,
    getNativeSampleRate: () => 48000,
  };
};
const fakeNativeModule = {
  getHardwareId: () => 'fake', verifyGumroadKey: async () => 'fake',
  getInputDevices: () => [], getOutputDevices: () => [],
  SystemAudioCapture: fake('system'),
  MicrophoneCapture: fake('mic'),
};
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return { app: { getAppPath: () => '/tmp/fake', isPackaged: false, isReady: () => false } };
  if (request.endsWith('.node') || request.includes('native-module')) return fakeNativeModule;
  return origLoad.apply(this, arguments);
};
const { MicrophoneCapture } = await import(pathToFileURL(path.join(distRoot, 'MicrophoneCapture.js')).href);
const { SystemAudioCapture } = await import(pathToFileURL(path.join(distRoot, 'SystemAudioCapture.js')).href);

for (const [name, Ctor, key] of [['MicrophoneCapture', MicrophoneCapture, 'mic'], ['SystemAudioCapture', SystemAudioCapture, 'system']]) {
  test(`${name}: a native error after destroy() is dropped, not thrown`, async () => {
    const cap = new Ctor(undefined);
    const seen = [];
    cap.on('error', (e) => seen.push(e));
    cap.start();
    assert.equal(typeof callbacks[key], 'function', 'precondition: native callback registered');

    callbacks[key](new Error('device lost while recording'), null);
    assert.equal(seen.length, 1, 'a listener still hears errors while the capture is live');

    await cap.destroy(); // removes every listener
    const realError = console.error; console.error = () => {};
    try {
      assert.doesNotThrow(() => callbacks[key](new Error('stream stopped by the platform'), null));
    } finally { console.error = realError; }
  });
}
