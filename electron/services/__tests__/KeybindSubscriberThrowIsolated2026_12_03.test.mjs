// A throwing shortcut subscriber must not escape the globalShortcut callback.
// In Electron main that is an uncaughtException, and main.ts answers every
// uncaughtException by closing the database and exiting (terminateAfterFatalError):
// one buggy subscriber turned a hotkey press into an app quit, and starved the
// subscribers registered after it.
//
// Same code path on macOS (globalShortcut) and Windows (globalShortcut + the
// stealth-hook triggerActionById); both are asserted.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/__tests__/KeybindSubscriberThrowIsolated2026_12_03.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'keybind-throw-'));
const handlers = new Map();
const electronStub = {
  app: { getPath: () => userData, isReady: () => true, isPackaged: false, getVersion: () => '0.0.0', on() {}, whenReady: () => Promise.resolve() },
  globalShortcut: {
    register(acc, fn) { handlers.set(acc, fn); return true; },
    unregister(acc) { handlers.delete(acc); },
    unregisterAll() { handlers.clear(); },
    isRegistered(acc) { return handlers.has(acc); },
  },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle() {}, on() {}, removeHandler() {} },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electronStub : realLoad.call(this, request, ...rest); };

let km;
before(() => {
  const { KeybindManager } = require(path.resolve(repoRoot, 'dist-electron/electron/services/KeybindManager.js'));
  km = KeybindManager.getInstance();
  km.registerGlobalShortcuts();
});

test('a throwing subscriber is contained: the shortcut callback does not throw and later subscribers still run', () => {
  const seen = [];
  km.onShortcutTriggered(() => { throw new Error('subscriber bug'); });
  km.onShortcutTriggered((id) => seen.push(id));
  const toggle = handlers.get('CommandOrControl+B');
  assert.equal(typeof toggle, 'function', 'toggle-visibility is registered globally in launcher mode');

  const realError = console.error;
  console.error = () => {};
  try {
    assert.doesNotThrow(() => toggle());
    assert.deepEqual(seen, ['general:toggle-visibility']);

    // Windows stealth hook dispatch (hook swallows the chord, then calls this).
    seen.length = 0;
    assert.doesNotThrow(() => km.triggerActionById('general:toggle-visibility'));
    assert.deepEqual(seen, ['general:toggle-visibility']);
  } finally { console.error = realError; }
});
