// Ollama model checks must not hang on a stuck daemon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/rag/OllamaBootstrap.js')).href);

test('isModelPulled passes a timeout AbortSignal', async () => {
  const realFetch = global.fetch;
  let signal;
  global.fetch = async (url, init) => {
    signal = init?.signal;
    return { ok: true, json: async () => ({ models: [{ name: 'nomic-embed-text' }] }) };
  };
  try {
    const o = new mod.OllamaBootstrap('http://localhost:11434');
    assert.equal(await o.isModelPulled('nomic-embed-text'), true);
    assert.ok(signal instanceof AbortSignal, 'fetch receives an AbortSignal');
    assert.equal(signal.aborted, false);
  } finally {
    global.fetch = realFetch;
  }
});
