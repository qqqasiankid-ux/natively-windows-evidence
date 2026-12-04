// os.networkInterfaces() throws on some Windows setups (uv_interface_addresses
// ERR_SYSTEM_ERROR: certain VPN/virtual adapters, sandboxes). PhoneMirror's
// status snapshot runs on EVERY phone/extension connect and disconnect, inside
// an async setTimeout, so one throw became an unhandledRejection per event;
// five in a minute (a reconnect storm) end the app (main.ts give-up).
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/__tests__/PhoneMirrorNetworkInterfacesThrow2026_12_03.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import Module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-nif-'));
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
const realNetworkInterfaces = os.networkInterfaces;
let svc;

before(async () => {
  Module._load = function (request, parent, isMain) { return request === 'electron' ? electronStub : originalLoad.call(this, request, parent, isMain); };
  // Never touch the ports a real Natively may hold.
  http.Server.prototype.listen = function (...args) {
    if (typeof args[0] === 'number' && args[0] >= 4123 && args[0] < 4135) {
      process.nextTick(() => this.emit('error', Object.assign(new Error('taken (test)'), { code: 'EADDRINUSE' })));
      return this;
    }
    return originalListen.apply(this, args);
  };
  const mod = await import(pathToFileURL(path.resolve(repoRoot, 'dist-electron/electron/services/PhoneMirrorService.js')).href);
  svc = mod.PhoneMirrorService.getInstance();
});
after(async () => {
  os.networkInterfaces = realNetworkInterfaces;
  if (svc?.isRunning()) await svc.stop({ persist: false });
  Module._load = originalLoad;
  http.Server.prototype.listen = originalListen;
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

test('snapshot() survives os.networkInterfaces() throwing and advertises no LAN URL', async () => {
  await svc.start({ exposeOnLan: false, persist: false });
  svc.bindAddress = '0.0.0.0'; // the LAN-advertising branch
  os.networkInterfaces = () => { throw Object.assign(new Error('uv_interface_addresses returned an error'), { code: 'ERR_SYSTEM_ERROR' }); };
  const warn = console.warn; console.warn = () => {};
  try {
    const info = await svc.snapshot();
    assert.deepEqual(info.lanUrls, []);
    assert.equal(info.primaryUrl, null, 'no QR for an unreachable loopback URL');
  } finally { console.warn = warn; os.networkInterfaces = realNetworkInterfaces; svc.bindAddress = '127.0.0.1'; }
});
