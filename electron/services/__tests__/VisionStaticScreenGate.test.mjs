// Gate 5: an unchanged screen must cost ZERO vision calls after the first
// capture. The gate is real orientation-aware perceptual comparison (dHash +
// block grid + mean luma), not a path/bytes cache: two different captures of
// the same screen are the case that matters.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const sharp = require('sharp');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const { CrossTurnFrameGate } = require('../../../dist-electron/electron/services/screen/FrameChangeGate.js');

let dir;
const PNG_OPTS = { compressionLevel: 1 };

/** A screen-like frame: a light canvas with text-like dark stripes at `offset`. */
async function makeFrame(name, { offset = 0, dark = false } = {}) {
  const w = 320, h = 200;
  const px = Buffer.alloc(w * h * 3, dark ? 20 : 245);
  for (let y = 20; y < h - 20; y += 10) {
    const x0 = 20 + ((y + offset) % 3) * 4;
    for (let x = x0; x < w - 20; x++) {
      const i = (y * w + x) * 3;
      px[i] = dark ? 240 : 30;
      px[i + 1] = dark ? 240 : 30;
      px[i + 2] = dark ? 240 : 30;
    }
  }
  const file = path.join(dir, name);
  await sharp(px, { raw: { width: w, height: h, channels: 3 } }).png(PNG_OPTS).toFile(file);
  return file;
}

before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-gate-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('cross-turn gate', () => {
  test('20 captures of an unchanged screen send exactly ONE image', async () => {
    const gate = new CrossTurnFrameGate();
    const first = await makeFrame('a1.png');
    const sends = [];
    for (let i = 0; i < 20; i++) {
      // A fresh file each time, like desktopCapturer writing a new capture.
      const file = i === 0 ? first : await makeFrame(`a${i + 1}.png`);
      sends.push(await gate.shouldSend('answer', file));
    }
    assert.equal(sends.filter(Boolean).length, 1, 'only the first unchanged capture reaches the model');
    assert.equal(sends.filter((s) => !s).length, 19, 'the 19 unchanged captures are dropped');
  });

  test('a changed screen is sent', async () => {
    const gate = new CrossTurnFrameGate();
    assert.equal(await gate.shouldSend('answer', await makeFrame('b1.png')), true);
    assert.equal(await gate.shouldSend('answer', await makeFrame('b2.png')), false);
    assert.equal(await gate.shouldSend('answer', await makeFrame('b3.png', { offset: 40 })), true);
  });

  test('scopes are independent (the code-hint screen is not the answer screen)', async () => {
    const gate = new CrossTurnFrameGate();
    const file = await makeFrame('c1.png');
    assert.equal(await gate.shouldSend('answer', file), true);
    assert.equal(await gate.shouldSend('code-hint', file), true);
    assert.equal(await gate.shouldSend('answer', file), false);
  });

  test('never drops on doubt: an unreadable path is sent', async () => {
    const gate = new CrossTurnFrameGate();
    assert.equal(await gate.shouldSend('answer', path.join(dir, 'missing.png')), true);
    const junk = path.join(dir, 'junk.png');
    fs.writeFileSync(junk, 'not an image');
    assert.equal(await gate.shouldSend('answer', junk), true);
  });

  test('clear() lets the next meeting send its first capture', async () => {
    const gate = new CrossTurnFrameGate();
    const file = await makeFrame('d1.png');
    assert.equal(await gate.shouldSend('answer', file), true);
    assert.equal(await gate.shouldSend('answer', file), false);
    gate.clear();
    assert.equal(await gate.shouldSend('answer', file), true);
  });
});

describe('wiring', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  test('the answer path drops unchanged captures before optimizing/uploading', () => {
    const ipc = read('electron/ipcHandlers.ts');
    assert.match(ipc, /paths = await dropDuplicateScreens\(paths, handlerLabel\);\s*\n\s*paths = await dropUnchangedScreens\(paths, handlerLabel\);/);
    assert.match(ipc, /if \(paths\.length === 0\) return paths;/);
  });

  test('a meeting start clears the gate', () => {
    assert.match(read('electron/main.ts'), /private async startMeetingTransition\([\s\S]{0,900}clearVisionSendGate\(\)/);
  });
});
