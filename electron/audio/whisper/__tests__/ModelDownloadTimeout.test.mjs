// Model downloads must not hang indefinitely on a stuck server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const parakeetPath = path.resolve(repoRoot, 'dist-electron/electron/audio/whisper/parakeet/downloadFiles.js');
const nemotronPath = path.resolve(repoRoot, 'dist-electron/electron/audio/whisper/nemotron/downloadFiles.js');

test('Parakeet and Nemotron model fetches receive a timeout AbortSignal', async () => {
  const { downloadParakeetFiles } = await import(pathToFileURL(parakeetPath).href + `?t=${Date.now()}`);
  const { downloadNemotronFiles } = await import(pathToFileURL(nemotronPath).href + `?t=${Date.now()}`);
  const realFetch = global.fetch;
  const signals = [];
  global.fetch = async (url, init) => {
    signals.push(init?.signal);
    return { ok: false, status: 500, statusText: 'ERR', body: null, headers: { get: () => null } };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-dl-'));
  try {
    await assert.rejects(() => downloadParakeetFiles(tmp, { repo: 'r', files: [{ path: 'x', approxBytes: 1 }] }, () => {}));
    await assert.rejects(() => downloadNemotronFiles(path.join(tmp, 'n'), () => {}));
    assert.ok(signals.length >= 2, 'both downloaders call fetch');
    for (const s of signals) assert.ok(s instanceof AbortSignal, 'fetch receives an AbortSignal');
  } finally {
    global.fetch = realFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
