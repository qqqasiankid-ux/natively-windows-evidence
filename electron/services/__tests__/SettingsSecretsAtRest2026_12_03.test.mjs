// SECURITY: settings.json is plain JSON that backup tools, support bundles and
// anyone with file access can read. `hindsightApiKey` and `stealthProxy` (a URL
// that may embed user:pass) used to live in it verbatim.
//
// They now live in settings-secrets.enc, encrypted with Electron safeStorage
// (macOS Keychain / Windows DPAPI) like Calendar and connector tokens, and fail
// CLOSED to session-only when safeStorage is unavailable or throws: nothing is
// written. Old plaintext is migrated once and scrubbed from settings.json, but
// only after the secure copy is on disk, so a locked keychain never costs the
// user their only copy.
//
// safeStorage is faked (available / unavailable / throwing). Real Keychain and
// DPAPI behaviour needs a physical macOS / Windows run.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(__dirname, '../../../dist-electron/electron/services/SettingsManager.js');

const KEY = 'hs-KEY-9f3a1c7e';
const PROXY = 'http://proxyuser:Pr0xy-PW-4d2b@proxy.corp.example:8080';
const SECRETS_FILE = 'settings-secrets.enc';

/** Reversible stand-in for the OS keystore: ciphertext never contains the plaintext bytes. */
function fakeSafeStorage(mode = 'available') {
  const ss = {
    mode,
    isEncryptionAvailable() {
      if (ss.mode === 'throwing-available') throw new Error('keychain locked');
      return ss.mode !== 'unavailable';
    },
    encryptString(plain) {
      if (ss.mode === 'throwing') throw new Error('DPAPI: The data is invalid');
      return Buffer.from(Buffer.from(plain, 'utf8').map((b) => b ^ 0x5a));
    },
    decryptString(buf) {
      if (ss.mode === 'throwing') throw new Error('DPAPI: The data is invalid');
      return Buffer.from(Buffer.from(buf).map((b) => b ^ 0x5a)).toString('utf8');
    },
  };
  return ss;
}

function loadManager(dir, safeStorage) {
  const origLoad = Module._load;
  Module._load = function patched(request) {
    if (request === 'electron') {
      const app = { getPath: () => dir, isPackaged: false, getAppPath: () => dir, isReady: () => true, on: () => {} };
      return safeStorage ? { app, safeStorage } : { app };
    }
    if (request.endsWith('.node') || request.includes('native-module')) return {};
    return origLoad.apply(this, arguments);
  };
  try {
    delete globalThis.__nativelySettingsManagerV1__;
    delete require_.cache[require_.resolve(dist)];
    return require_(dist).SettingsManager.getInstance();
  } finally { Module._load = origLoad; }
}

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'settings-secrets-'));
const settingsPath = (d) => path.join(d, 'settings.json');
const readJson = (d) => JSON.parse(fs.readFileSync(settingsPath(d), 'utf8'));
const allBytes = (d) => fs.readdirSync(d)
  .map((f) => fs.readFileSync(path.join(d, f)).toString('latin1')).join('\n');

/** Every console line produced while fn runs. */
function captureConsole(fn) {
  const lines = [];
  const orig = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
    orig[m] = console[m];
    console[m] = (...a) => lines.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  }
  try { fn(); } finally { Object.assign(console, orig); }
  return lines.join('\n');
}

describe('fresh set with a working keystore', () => {
  test('secrets are returned, encrypted on disk, and absent from every plaintext byte', () => {
    const dir = newDir();
    const sm = loadManager(dir, fakeSafeStorage());
    assert.equal(sm.set('hindsightApiKey', KEY), true);
    assert.equal(sm.set('stealthProxy', PROXY), true);
    assert.equal(sm.set('isUndetectable', true), true);

    assert.equal(sm.get('hindsightApiKey'), KEY);
    assert.equal(sm.get('stealthProxy'), PROXY);
    const json = readJson(dir);
    assert.equal('hindsightApiKey' in json, false);
    assert.equal('stealthProxy' in json, false);
    assert.equal(json.isUndetectable, true, 'ordinary settings still persist');
    assert.ok(fs.existsSync(path.join(dir, SECRETS_FILE)));
    const bytes = allBytes(dir);
    assert.ok(!bytes.includes(KEY) && !bytes.includes('Pr0xy-PW-4d2b'), 'no file under userData may hold a secret in the clear');
  });

  test('a restart reads them back from the secure store', () => {
    const dir = newDir();
    const ss = fakeSafeStorage();
    loadManager(dir, ss).set('hindsightApiKey', KEY);
    loadManager(dir, ss).set('stealthProxy', PROXY);
    const again = loadManager(dir, ss);
    assert.equal(again.get('hindsightApiKey'), KEY);
    assert.equal(again.get('stealthProxy'), PROXY);
  });

  test('clearing a secret removes it, and the last one removes the file', () => {
    const dir = newDir();
    const ss = fakeSafeStorage();
    const sm = loadManager(dir, ss);
    sm.set('hindsightApiKey', KEY);
    sm.set('stealthProxy', PROXY);
    sm.set('stealthProxy', '');
    const mid = loadManager(dir, ss);
    assert.equal(mid.get('hindsightApiKey'), KEY);
    assert.ok(!mid.get('stealthProxy'));
    mid.set('hindsightApiKey', undefined);
    assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE)), false);
    assert.ok(!loadManager(dir, ss).get('hindsightApiKey'));
  });
});

describe('one-time migration of plaintext written by older builds', () => {
  const seed = (dir) => fs.writeFileSync(settingsPath(dir), JSON.stringify({
    isUndetectable: true, interfaceTheme: 'dark', hindsightApiKey: KEY, stealthProxy: PROXY,
  }, null, 2));

  test('moves both values into the secure store and scrubs settings.json', () => {
    const dir = newDir();
    seed(dir);
    const ss = fakeSafeStorage();
    const sm = loadManager(dir, ss);
    assert.equal(sm.get('hindsightApiKey'), KEY);
    assert.equal(sm.get('stealthProxy'), PROXY);

    const json = readJson(dir);
    assert.equal('hindsightApiKey' in json, false);
    assert.equal('stealthProxy' in json, false);
    assert.equal(json.interfaceTheme, 'dark');
    assert.equal(json.isUndetectable, true);
    const bytes = allBytes(dir);
    assert.ok(!bytes.includes(KEY) && !bytes.includes('Pr0xy-PW-4d2b'));
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')), 'no temp file left behind');

    const next = loadManager(dir, ss);
    assert.equal(next.get('hindsightApiKey'), KEY);
    assert.equal(next.get('stealthProxy'), PROXY);
  });

  test('keystore unavailable: the only copy is NOT destroyed, and nothing secure is written', () => {
    const dir = newDir();
    seed(dir);
    const ss = fakeSafeStorage('unavailable');
    const sm = loadManager(dir, ss);
    assert.equal(sm.get('hindsightApiKey'), KEY);
    assert.equal(sm.get('stealthProxy'), PROXY);
    assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE)), false);
    // An unrelated save while the keystore is down must not drop the legacy values.
    sm.set('interfaceTheme', 'light');
    assert.equal(readJson(dir).hindsightApiKey, KEY);
    assert.equal(readJson(dir).stealthProxy, PROXY);

    // Next launch with a working keystore finishes the job.
    ss.mode = 'available';
    const later = loadManager(dir, ss);
    assert.equal(later.get('hindsightApiKey'), KEY);
    assert.equal('hindsightApiKey' in readJson(dir), false);
    assert.equal('stealthProxy' in readJson(dir), false);
    assert.equal(readJson(dir).interfaceTheme, 'light');
  });

  test('keystore throwing: same as unavailable', () => {
    const dir = newDir();
    seed(dir);
    const sm = loadManager(dir, fakeSafeStorage('throwing'));
    assert.equal(sm.get('stealthProxy'), PROXY);
    assert.equal(readJson(dir).stealthProxy, PROXY);
    assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE)), false);
    assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
  });

  test('replacing a secret while the keystore is down scrubs the stale plaintext', () => {
    const dir = newDir();
    seed(dir);
    const sm = loadManager(dir, fakeSafeStorage('unavailable'));
    assert.equal(sm.set('hindsightApiKey', 'hs-NEW-77aa'), true);
    assert.equal(sm.get('hindsightApiKey'), 'hs-NEW-77aa');
    const bytes = allBytes(dir);
    assert.ok(!bytes.includes(KEY) && !bytes.includes('hs-NEW-77aa'));
  });
});

describe('fail closed: session-only when the keystore cannot be used', () => {
  for (const mode of ['unavailable', 'throwing', 'throwing-available']) {
    test(`${mode}: value works this session, nothing is written, gone after restart`, () => {
      const dir = newDir();
      const ss = fakeSafeStorage(mode);
      const sm = loadManager(dir, ss);
      assert.equal(sm.set('hindsightApiKey', KEY), true, 'session-only is not a store failure');
      assert.equal(sm.set('stealthProxy', PROXY), true);
      assert.equal(sm.set('interfaceTheme', 'dark'), true);
      assert.equal(sm.get('hindsightApiKey'), KEY);
      assert.equal(sm.get('stealthProxy'), PROXY);

      assert.equal(fs.existsSync(path.join(dir, SECRETS_FILE)), false);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['settings.json'], 'no secrets file, no temp file');
      assert.equal(readJson(dir).interfaceTheme, 'dark');
      const bytes = allBytes(dir);
      assert.ok(!bytes.includes(KEY) && !bytes.includes('Pr0xy-PW-4d2b'));

      const restarted = loadManager(dir, ss);
      assert.ok(!restarted.get('hindsightApiKey'));
      assert.ok(!restarted.get('stealthProxy'));
    });
  }

  test('an electron without safeStorage at all behaves as unavailable', () => {
    const dir = newDir();
    const sm = loadManager(dir, undefined);
    assert.equal(sm.set('stealthProxy', PROXY), true);
    assert.equal(sm.get('stealthProxy'), PROXY);
    assert.ok(!allBytes(dir).includes('Pr0xy-PW-4d2b'));
  });
});

describe('redaction: a secret is never logged', () => {
  for (const mode of ['available', 'unavailable', 'throwing']) {
    test(`${mode}: set, migrate and reload write no secret to the console`, () => {
      const dir = newDir();
      fs.writeFileSync(settingsPath(dir), JSON.stringify({ hindsightApiKey: KEY, stealthProxy: PROXY }));
      const ss = fakeSafeStorage(mode);
      const out = captureConsole(() => {
        const sm = loadManager(dir, ss);
        sm.set('hindsightApiKey', KEY + '-2');
        sm.set('stealthProxy', PROXY + '/x');
        loadManager(dir, ss);
      });
      assert.ok(out.length > 0, 'capture sanity: the manager does log');
      for (const secret of [KEY, 'Pr0xy-PW-4d2b', 'proxyuser']) {
        assert.ok(!out.includes(secret), `console output leaked ${secret}`);
      }
    });
  }
});
