// electron/utils/__tests__/validateImagePath.test.mjs
//
// Regression tests for the validateImagePath ordering fix (observation 2631).
//
// On macOS, app.getPath('userData') resolves to a path like
//   /Users/<user>/Library/Application Support/<AppName>/
// The function MUST allow this prefix BEFORE the generic `/Users/` block,
// otherwise every legitimate screenshot path is rejected at the IPC layer.
//
// ScreenshotHelper writes to <userData>/screenshots and <userData>/extra_screenshots,
// so this ordering is what unblocks the screenshot → vision pipeline end to end.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modPath = path.resolve(__dirname, '../../../dist-electron/electron/utils/curlUtils.js');
const { validateImagePath, imageMimeTypeFromMagic } = await import(pathToFileURL(modPath).href);

const MAC_USER_DATA = '/Users/alice/Library/Application Support/Natively';

describe('validateImagePath — macOS userData ordering (obs 2631)', () => {
  test('allows screenshot path inside userData even though it starts with /Users/', () => {
    const p = `${MAC_USER_DATA}/screenshots/abc-123.png`;
    const r = validateImagePath(p, MAC_USER_DATA);
    assert.equal(r.isValid, true, `should allow ${p}, got ${r.reason}`);
  });

  test('allows extra_screenshots path inside userData', () => {
    const p = `${MAC_USER_DATA}/extra_screenshots/abc-123.png`;
    const r = validateImagePath(p, MAC_USER_DATA);
    assert.equal(r.isValid, true, `should allow ${p}, got ${r.reason}`);
  });

  test('blocks /Users/ path outside userData', () => {
    const r = validateImagePath('/Users/alice/Desktop/secret.png', MAC_USER_DATA);
    assert.equal(r.isValid, false, 'arbitrary user home paths must remain blocked');
  });

  test('blocks /etc/ regardless of userData', () => {
    const r = validateImagePath('/etc/passwd', MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });

  test('blocks path traversal even when prefix matches userData', () => {
    const p = `${MAC_USER_DATA}/screenshots/../../../etc/passwd`;
    const r = validateImagePath(p, MAC_USER_DATA);
    assert.equal(r.isValid, false, 'traversal escape must be blocked even under userData prefix');
  });

  test('blocks Windows drive paths', () => {
    const r = validateImagePath('C:\\Windows\\System32\\config\\SAM', MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });

  test('rejects empty / non-string input', () => {
    assert.equal(validateImagePath('', MAC_USER_DATA).isValid, false);
    assert.equal(validateImagePath(undefined, MAC_USER_DATA).isValid, false);
    assert.equal(validateImagePath(null, MAC_USER_DATA).isValid, false);
  });

  test('blocks /etc/passwd via realpath resolution', () => {
    const r = validateImagePath('/etc/passwd', MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });

  test('blocks Unix home paths via realpath resolution', () => {
    const r = validateImagePath('/home/user/secret.png', MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });

  test('blocks /tmp arbitrary paths via realpath resolution', () => {
    const r = validateImagePath('/tmp/malicious.png', MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });

  test('rejects a file in userData outside the screenshot directories', () => {
    const r = validateImagePath(`${MAC_USER_DATA}/secret.txt`, MAC_USER_DATA);
    assert.equal(r.isValid, false);
  });
});

describe('validateImagePath — real files and symlinks', () => {
  test('allows a real file inside screenshots after realpath', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-imgval-'));
    const shots = path.join(userData, 'screenshots');
    fs.mkdirSync(shots);
    const file = path.join(shots, 'shot.png');
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    try {
      const r = validateImagePath(file, userData);
      assert.equal(r.isValid, true, r.reason);
    } finally {
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('rejects a symlink inside screenshots that resolves outside', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-imgval-link-'));
    const userData = path.join(root, 'ud');
    const outside = path.join(root, 'outside');
    const shots = path.join(userData, 'screenshots');
    fs.mkdirSync(shots, { recursive: true });
    fs.mkdirSync(outside);
    const secret = path.join(outside, 'secret.png');
    fs.writeFileSync(secret, Buffer.from('not-an-image'));
    const link = path.join(shots, 'link.png');
    try {
      fs.symlinkSync(secret, link);
    } catch (error) {
      fs.rmSync(root, { recursive: true, force: true });
      if (error?.code === 'EPERM' || error?.code === 'EACCES') {
        t.skip('symlink unavailable');
        return;
      }
      throw error;
    }
    try {
      const r = validateImagePath(link, userData);
      assert.equal(r.isValid, false, r.reason);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects a screenshots directory that is a symlink to outside userData', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-imgval-dirlink-'));
    const userData = path.join(root, 'ud');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(userData);
    fs.mkdirSync(outside);
    const secret = path.join(outside, 'secret.png');
    fs.writeFileSync(secret, Buffer.from('not-an-image'));
    try {
      fs.symlinkSync(outside, path.join(userData, 'screenshots'), 'dir');
    } catch (error) {
      fs.rmSync(root, { recursive: true, force: true });
      if (error?.code === 'EPERM' || error?.code === 'EACCES') {
        t.skip('symlink unavailable');
        return;
      }
      throw error;
    }
    try {
      const r = validateImagePath(path.join(userData, 'screenshots', 'secret.png'), userData);
      assert.equal(r.isValid, false, r.reason);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('imageMimeTypeFromMagic', () => {
  test('accepts png, jpeg, gif, and webp headers only', () => {
    assert.equal(imageMimeTypeFromMagic(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(imageMimeTypeFromMagic(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(imageMimeTypeFromMagic(Buffer.from('GIF89a')), 'image/gif');
    const webp = Buffer.alloc(12);
    webp.write('RIFF', 0);
    webp.write('WEBP', 8);
    assert.equal(imageMimeTypeFromMagic(webp), 'image/webp');
    assert.equal(imageMimeTypeFromMagic(Buffer.from('#!/bin/sh\n')), null);
  });
});
