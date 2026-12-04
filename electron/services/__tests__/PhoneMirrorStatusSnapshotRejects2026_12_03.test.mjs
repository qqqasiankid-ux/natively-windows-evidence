// PhoneMirror emitStatus() debounces into an async setTimeout that awaited
// snapshot() with no try/catch. snapshot() reads SettingsManager first, so one
// unreadable settings file (or any throw inside it) became an unhandledRejection
// per connect/disconnect event; main.ts gives up after 5 in 60 s. Now the failure
// is logged at most once a minute and the app lives.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/__tests__/PhoneMirrorStatusSnapshotRejects2026_12_03.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const require = createRequire(import.meta.url);
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-snap-'));
const electronStub = {
  app: { isReady: () => true, getPath: () => userDataDir, whenReady: () => Promise.resolve(), on: () => {} },
  BrowserWindow: class { static getFocusedWindow() { return null; } static getAllWindows() { return []; } },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
    decryptString: (buf) => Buffer.from(buf).toString('utf8').replace(/^enc:/, ''),
  },
};
const originalLoad = Module._load;
const originalListen = http.Server.prototype.listen;
const realNow = Date.now;
let svc;
let settings;

before(async () => {
  Module._load = function (request, parent, isMain) { return request === 'electron' ? electronStub : originalLoad.call(this, request, parent, isMain); };
  http.Server.prototype.listen = function (...args) { // never touch the ports a real Natively may hold
    if (typeof args[0] === 'number' && args[0] >= 4123 && args[0] < 4135) {
      process.nextTick(() => this.emit('error', Object.assign(new Error('taken (test)'), { code: 'EADDRINUSE' })));
      return this;
    }
    return originalListen.apply(this, args);
  };
  const mod = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/PhoneMirrorService.js')).href);
  svc = mod.PhoneMirrorService.getInstance();
  settings = require(path.resolve(repoRoot, 'dist-electron/electron/services/SettingsManager.js')).SettingsManager.getInstance();
});
after(async () => {
  Date.now = realNow;
  if (svc?.isRunning()) await svc.stop({ persist: false });
  Module._load = originalLoad;
  http.Server.prototype.listen = originalListen;
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

test('a snapshot() that rejects inside the status timer is logged once a minute, never an unhandledRejection', async () => {
  await svc.start({ exposeOnLan: false, persist: false });
  const heard = [];
  svc.onStatusChange((info) => heard.push(info));
  const rejections = [];
  const onRejection = (e) => rejections.push(e);
  process.on('unhandledRejection', onRejection);
  const realGet = settings.get;
  const warns = [];
  const realWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  const emit = async () => { svc.emitStatus(); await new Promise((r) => setTimeout(r, 220)); };
  try {
    settings.get = () => { throw new Error('settings.json unreadable'); };
    for (let i = 0; i < 6; i++) await emit(); // main.ts gives up at 5 in a minute
    assert.deepEqual(rejections.map((e) => e.message), [], 'no unhandledRejection');
    assert.equal(heard.length, 0, 'nothing to report without a snapshot');
    assert.equal(warns.filter((w) => /PhoneMirror/.test(w) && /unreadable/.test(w)).length, 1, 'six failures within a minute log once');

    const base = realNow();
    Date.now = () => base + 61_000;
    await emit();
    assert.equal(warns.filter((w) => /unreadable/.test(w)).length, 2, 'a minute later it may log again');

    settings.get = realGet; // and recovers by itself
    Date.now = realNow;
    await emit();
    assert.equal(heard.length, 1);
  } finally {
    console.warn = realWarn;
    settings.get = realGet;
    process.off('unhandledRejection', onRejection);
  }
});
