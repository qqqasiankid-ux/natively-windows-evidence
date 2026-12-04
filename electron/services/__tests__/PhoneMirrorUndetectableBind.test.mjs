// Undetectable mode forces the phone-mirror listen address to loopback even
// when the LAN preference is on. LAN mode still selects 0.0.0.0 when stealth
// is off. The 0.0.0.0 decision is the pure function only — this file never
// binds every interface (that prompts the macOS firewall).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-undetectable-bind-'));

const electronStub = {
  app: {
    isReady: () => true,
    getPath: () => userDataDir,
    whenReady: () => Promise.resolve(),
    on: () => {},
  },
  BrowserWindow: class {
    static getAllWindows() {
      return [];
    }
    static getFocusedWindow() {
      return null;
    }
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('enc:' + s, 'utf8'),
    decryptString: (buf) => Buffer.from(buf).toString('utf8').replace(/^enc:/, ''),
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return originalLoad.call(this, request, parent, isMain);
};

let phoneMirrorBindHost;
let PhoneMirrorService;
let SettingsManager;
let svc;

before(async () => {
  const serviceUrl = pathToFileURL(
    path.resolve(repoRoot, 'dist-electron/electron/services/PhoneMirrorService.js'),
  ).href;
  const settingsUrl = pathToFileURL(
    path.resolve(repoRoot, 'dist-electron/electron/services/SettingsManager.js'),
  ).href;
  ({ phoneMirrorBindHost, PhoneMirrorService } = await import(serviceUrl));
  ({ SettingsManager } = await import(settingsUrl));
  svc = PhoneMirrorService.getInstance();
});

after(async () => {
  try {
    if (svc?.isRunning()) await svc.stop({ persist: false });
  } catch {
    /* already stopped */
  }
  Module._load = originalLoad;
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    /* temp dir already gone */
  }
});

test('LAN stays on every interface only when undetectable is off', () => {
  assert.equal(phoneMirrorBindHost(true, false), '0.0.0.0');
  assert.equal(phoneMirrorBindHost(false, false), '127.0.0.1');
  assert.equal(phoneMirrorBindHost(true, true), '127.0.0.1');
  assert.equal(phoneMirrorBindHost(false, true), '127.0.0.1');
});

test('undetectable keeps the LAN preference but binds and advertises loopback only', async () => {
  const settings = SettingsManager.getInstance();
  assert.equal(settings.set('isUndetectable', true), true);
  svc.exposeOnLan = true;
  const hidden = await svc.snapshot();
  assert.equal(hidden.running, false);
  assert.equal(hidden.exposeOnLan, true);
  assert.equal(hidden.bindAddress, '127.0.0.1');

  // Stealth off: the same preference would bind every interface. Do not listen
  // here — binding 0.0.0.0 prompts the macOS firewall.
  assert.equal(settings.set('isUndetectable', false), true);
  const open = await svc.snapshot();
  assert.equal(open.bindAddress, '0.0.0.0');

  assert.equal(settings.set('isUndetectable', true), true);
  const info = await svc.start({ exposeOnLan: true, persist: false });
  try {
    assert.equal(info.exposeOnLan, true, 'the LAN preference is kept for when stealth turns off');
    assert.equal(info.bindAddress, '127.0.0.1');
    assert.deepEqual(info.lanUrls, []);
    assert.match(info.primaryUrl, /^http:\/\/127\.0\.0\.1:\d+\/\?t=/);
    const addr = svc.server.address();
    assert.equal(addr && addr.address, '127.0.0.1');
  } finally {
    await svc.stop({ persist: false });
    settings.set('isUndetectable', false);
    svc.exposeOnLan = false;
  }
});
