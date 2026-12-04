// Capture-exclusion ordering for every Natively-owned window helper:
// content protection must be applied BEFORE a window is first shown, again on
// every show, and follow the undetectable toggle in BOTH directions.
//
// What is EXECUTED here: the compiled helpers against a recording fake Electron,
// on the HOST platform only (process.platform is never mutated), plus the pure
// platform-injected showNotesWindow()/applyNotesWindowPlatformBehaviour() for
// darwin AND win32. The win32-only branches of the other helpers read
// process.platform directly, so those are pinned by source-slice assertions:
// "reviewed, not executed on Windows".
//
// Run: npm run build:electron && node --test electron/services/__tests__/CaptureGuardWindowProtection.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const dist = (p) => pathToFileURL(path.resolve(root, 'dist-electron/electron', p)).href;
const src = (p) => fs.readFileSync(path.resolve(root, 'electron', p), 'utf8');

// ---- recording fake Electron ----------------------------------------------
const created = [];
function makeWindow(opts) {
  const calls = [];
  let bounds = { x: opts?.x ?? 0, y: opts?.y ?? 0, width: opts?.width ?? 100, height: opts?.height ?? 100 };
  const handlers = {};
  const explicit = {
    calls,
    opts,
    isDestroyed: () => false,
    isVisible: () => false,
    isAlwaysOnTop: () => false,
    getBounds: () => ({ ...bounds }),
    getPosition: () => [bounds.x, bounds.y],
    setBounds: (b) => { bounds = { ...b }; calls.push(['setBounds', b]); },
    setPosition: (x, y) => { bounds.x = x; bounds.y = y; calls.push(['setPosition', x, y]); },
    setSize: (w, h) => { bounds.width = w; bounds.height = h; calls.push(['setSize', w, h]); },
    loadURL: () => Promise.resolve(),
    once: (ev, fn) => { handlers[ev] = fn; },
    on: (ev, fn) => { handlers[ev] = fn; },
    fire: (ev) => handlers[ev]?.(),
    getNativeWindowHandle: () => Buffer.alloc(8),
    webContents: new Proxy({ id: 1, isDestroyed: () => false, isCrashed: () => false, send: () => {}, on: () => {} }, {
      get: (t, p) => (p in t ? t[p] : () => undefined),
    }),
  };
  // Any other BrowserWindow method is recorded as a no-op.
  const win = new Proxy(explicit, {
    get: (t, p) => {
      if (p in t) return typeof t[p] === 'function' && !['isDestroyed', 'isVisible', 'isAlwaysOnTop', 'getBounds', 'getPosition', 'loadURL', 'once', 'on', 'fire', 'getNativeWindowHandle'].includes(p) && !['setBounds', 'setPosition', 'setSize'].includes(p)
        ? (...a) => { calls.push([p, ...a]); return t[p](...a); }
        : t[p];
      if (typeof p === 'symbol') return undefined;
      return (...a) => { calls.push([p, ...a]); };
    },
  });
  return win;
}
function FakeBrowserWindow(opts) {
  const w = makeWindow(opts);
  created.push(w);
  return w;
}

let displays = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }];
let nearest = () => displays[0];
const fakeElectron = {
  app: { isPackaged: false, getAppPath: () => '/tmp', on: () => {}, once: () => {}, removeListener: () => {} },
  ipcMain: { on: () => {}, removeListener: () => {} },
  globalShortcut: { register: () => true, unregister: () => {}, isRegistered: () => false },
  screen: {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getDisplayNearestPoint: (p) => nearest(p),
    getDisplayMatching: () => displays[0],
  },
  BrowserWindow: FakeBrowserWindow,
};
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return fakeElectron;
  if (request.endsWith('.node') || request.includes('native-module')) return {};
  return origLoad.apply(this, arguments);
};

const { SettingsWindowHelper } = await import(dist('SettingsWindowHelper.js'));
const { ModelSelectorWindowHelper } = await import(dist('ModelSelectorWindowHelper.js'));
const { CropperWindowHelper } = await import(dist('CropperWindowHelper.js'));
const { showNotesWindow, applyNotesWindowPlatformBehaviour } = await import(dist('utils/notesWindowPolicy.js'));

const names = (calls) => calls.map((c) => c[0]);
const idx = (calls, name, pred = () => true) => calls.findIndex((c) => c[0] === name && pred(c));
const SHOWS = new Set(['show', 'showInactive']);
const firstShow = (calls) => calls.findIndex((c) => SHOWS.has(c[0]));

// ---- Cropper ---------------------------------------------------------------
describe('CropperWindowHelper', () => {
  for (const undetectable of [true, false]) {
    test(`a freshly created cropper carries the current protection (${undetectable}) before it is ever shown`, () => {
      created.length = 0;
      const helper = new CropperWindowHelper();
      helper.setContentProtection(undetectable); // no window yet: only the flag is stored
      helper.preload(); // createWindow(false): hidden, no show
      const win = created[0];
      const protect = idx(win.calls, 'setContentProtection');
      assert.notEqual(protect, -1, 'BUG: the cropper window is created without any setContentProtection call; ' +
        'until its first show it relies on the show path alone (and on win32 that path applies it AFTER show)');
      assert.deepEqual(win.calls[protect], ['setContentProtection', undetectable]);
      assert.equal(firstShow(win.calls), -1);
      helper.dispose();
    });
  }

  test('the host-platform show path applies protection before show', () => {
    created.length = 0;
    const helper = new CropperWindowHelper();
    helper.setContentProtection(true);
    helper.preload();
    const win = created[0];
    win.calls.length = 0;
    helper.applyOpacityShield();
    const protect = idx(win.calls, 'setContentProtection', (c) => c[1] === true);
    const show = firstShow(win.calls);
    assert.notEqual(show, -1);
    if (process.platform === 'win32') {
      // win32 order is show-at-opacity-0, then protect: the shield, not the order, hides the first frame.
      assert.ok(idx(win.calls, 'setOpacity', (c) => c[1] === 0) < show);
    } else {
      assert.ok(protect !== -1 && protect < show, `protection must precede show: ${JSON.stringify(names(win.calls))}`);
    }
    helper.dispose();
  });

  test('win32 cropper show: opacity 0 -> showInactive -> protect -> opacity 1 (source pin, not executed on Windows)', () => {
    const s = src('CropperWindowHelper.ts');
    const body = s.slice(s.indexOf('private applyOpacityShield'), s.indexOf('private applyCombinedBounds'));
    const win32 = body.slice(body.indexOf("process.platform === 'win32'"), body.lastIndexOf('} else {'));
    const order = ['setOpacity(0)', 'showInactive', 'setContentProtection(this.isUndetectable)', 'setOpacity(1)'].map((t) => win32.indexOf(t));
    assert.ok(order.every((i) => i >= 0), `missing step: ${order}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'shield order changed');
    assert.ok(!/\.focus\(\)\s*[;\n]/.test(win32.replace(/\/\/.*$/gm, '')), 'win32 cropper must never focus() (issue #518)');
  });

  test('the global Escape callback cannot throw into the main process (source pin; win32-only registration)', () => {
    const s = src('CropperWindowHelper.ts');
    const reg = s.slice(s.indexOf('private registerEscapeShortcut'), s.indexOf('private unregisterEscapeShortcut'));
    const cb = reg.slice(reg.indexOf("globalShortcut.register('Escape'"), reg.indexOf('this.isEscapeRegistered = registered'));
    assert.match(cb, /try\s*{[\s\S]*rejectCurrentSelection[\s\S]*hideOrClose[\s\S]*}\s*catch/, 'Escape callback must be wrapped in try/catch');
  });
});

// ---- Settings / model selector --------------------------------------------
describe('SettingsWindowHelper', () => {
  test('created protected (state known) and re-applied before every show; off-toggle pushes false', () => {
    created.length = 0;
    const h = new SettingsWindowHelper();
    h.setContentProtection(true);
    h.createWindow(10, 20, false);
    const win = created[0];
    assert.deepEqual(win.calls[idx(win.calls, 'setContentProtection')], ['setContentProtection', true]);
    assert.equal(firstShow(win.calls), -1);

    win.calls.length = 0;
    h.showWindow(10, 20, { activate: false });
    if (process.platform !== 'win32') {
      assert.ok(idx(win.calls, 'setContentProtection', (c) => c[1] === true) < firstShow(win.calls), JSON.stringify(names(win.calls)));
    }

    win.calls.length = 0;
    h.setContentProtection(false); // user turned undetectable off
    assert.deepEqual(win.calls.filter((c) => c[0] === 'setContentProtection'), [['setContentProtection', false]]);
    win.calls.length = 0;
    h.showWindow(10, 20, { activate: false });
    assert.ok(idx(win.calls, 'setContentProtection', (c) => c[1] === false) < firstShow(win.calls), 'off state must also be pushed before show');
  });

  test('ensureVisibleOnScreen clamps ALL four edges on a negative-origin display', () => {
    created.length = 0;
    const left = { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, workArea: { x: -1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 };
    nearest = () => left;
    try {
      const h = new SettingsWindowHelper();
      h.createWindow(-1950, -10, false);
      const win = created[0];
      h.ensureVisibleOnScreen();
      const last = win.calls.filter((c) => c[0] === 'setPosition').pop();
      assert.deepEqual(last, ['setPosition', -1920, 0], 'BUG: a popover hanging off the left/top edge of a display is not pulled back (only right/bottom are clamped)');
    } finally { nearest = () => displays[0]; }
  });

  test('win32 shield (undetectable): opacity 0 -> show -> protect (source pin, not executed on Windows)', () => {
    const s = src('SettingsWindowHelper.ts');
    const body = s.slice(s.indexOf('public showWindow'), s.indexOf('public reposition('));
    const i = ["process.platform === 'win32' && this.contentProtection", 'setOpacity(0)', 'showInactive', 'setContentProtection(true)'].map((t) => body.indexOf(t));
    assert.ok(i.every((x) => x >= 0) && [...i].sort((a, b) => a - b).join() === i.join());
  });
});

describe('ModelSelectorWindowHelper', () => {
  test('created protected and re-applied before show on the host platform', () => {
    created.length = 0;
    const h = new ModelSelectorWindowHelper();
    h.setContentProtection(true);
    h.createWindow(-10000, -10000, false);
    const win = created[0];
    assert.deepEqual(win.calls[idx(win.calls, 'setContentProtection')], ['setContentProtection', true]);
    assert.equal(firstShow(win.calls), -1);
    win.calls.length = 0;
    h.showWindow(5, 5, { activate: false });
    if (process.platform !== 'win32') {
      assert.ok(idx(win.calls, 'setContentProtection', (c) => c[1] === true) < firstShow(win.calls), JSON.stringify(names(win.calls)));
    }
  });
});

// ---- Notes window: pure, platform INJECTED (both branches executed) -----------
describe('notes window policy (darwin + win32 branches executed)', () => {
  const win = () => {
    const calls = [];
    const w = new Proxy({ isDestroyed: () => false }, { get: (t, p) => (p in t ? t[p] : (...a) => { calls.push([p, ...a]); }) });
    return { w, calls };
  };
  for (const platform of ['darwin', 'win32']) {
    test(`${platform}: creation applies the state before anything is shown`, () => {
      for (const state of [true, false]) {
        const { w, calls } = win();
        const applied = applyNotesWindowPlatformBehaviour(w, platform, state);
        assert.deepEqual(calls[0], ['setContentProtection', state]);
        assert.equal(applied[0], `contentProtection:${state}`);
        assert.equal(firstShow(calls), -1);
      }
    });
    test(`${platform}, undetectable OFF: pushes false before show (user turned undetectable off)`, () => {
      const { w, calls } = win();
      showNotesWindow(w, { platform, contentProtection: false, activate: false });
      assert.deepEqual(calls.slice(0, 2), [['setContentProtection', false], ['showInactive']]);
    });
  }
  test('darwin, undetectable ON: protect then show (never show-then-protect)', () => {
    const { w, calls } = win();
    showNotesWindow(w, { platform: 'darwin', contentProtection: true, activate: true });
    assert.deepEqual(calls.slice(0, 2), [['setContentProtection', true], ['show']]);
  });
  test('win32, undetectable ON: opacity-0 shield, show, protect, then opacity 1 on the timer', () => {
    const { w, calls } = win();
    const timers = [];
    showNotesWindow(w, { platform: 'win32', contentProtection: true, activate: false }, (fn) => timers.push(fn));
    assert.deepEqual(calls, [['setOpacity', 0], ['showInactive'], ['setContentProtection', true]]);
    timers[0]();
    assert.deepEqual(calls.at(-1), ['setOpacity', 1]);
  });
  test('win32 skips the timer work for a destroyed window', () => {
    const calls = [];
    const w = { setOpacity: (v) => calls.push(v), show() {}, showInactive() {}, focus() {}, setContentProtection() {}, isDestroyed: () => true };
    const timers = [];
    showNotesWindow(w, { platform: 'win32', contentProtection: true, activate: true }, (fn) => timers.push(fn));
    timers[0]();
    assert.deepEqual(calls, [0]);
  });
});
