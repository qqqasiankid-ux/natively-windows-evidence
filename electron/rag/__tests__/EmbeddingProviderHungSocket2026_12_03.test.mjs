// Ollama / OpenAI embedding providers against a socket that never answers.
// EmbeddingPipeline races a 30 s timer, but the losing fetch used to stay open
// (socket + body leak) and isAvailable() had no bound at all, so a wedged
// local Ollama daemon froze provider resolution at boot.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/rag/__tests__/EmbeddingProviderHungSocket2026_12_03.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron/rag/providers');
const { OllamaEmbeddingProvider } = require(path.join(dist, 'OllamaEmbeddingProvider.js'));
const { OpenAIEmbeddingProvider } = require(path.join(dist, 'OpenAIEmbeddingProvider.js'));

const servers = [];
function hungServer() {
  return new Promise((resolve) => {
    const state = { hits: 0, closedByClient: 0 };
    const s = http.createServer((req) => { state.hits++; req.socket.on('close', () => state.closedByClient++); });
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve({ state, url: `http://127.0.0.1:${s.address().port}` }));
  });
}
after(() => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } });

const realTimeout = AbortSignal.timeout;
const shrink = () => { AbortSignal.timeout = (ms) => realTimeout.call(AbortSignal, Math.min(ms, 60)); };
const restore = () => { AbortSignal.timeout = realTimeout; };
const within = (ms, p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`still pending after ${ms}ms`)), ms))]);

test('Ollama: isAvailable() on a hung daemon resolves false, embed/embedQuery reject, and the socket is closed', async () => {
  const { state, url } = await hungServer();
  const p = new OllamaEmbeddingProvider(url);
  shrink();
  try {
    assert.equal(await within(2000, p.isAvailable()), false);
    await assert.rejects(within(2000, p.embed('hello')), (e) => e.name === 'TimeoutError' || /abort|timeout/i.test(e.message));
    await assert.rejects(within(2000, p.embedQuery('hello')), (e) => e.name === 'TimeoutError' || /abort|timeout/i.test(e.message));
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(state.hits, 3);
  assert.equal(state.closedByClient, 3, 'aborted requests must release their sockets');
});

test('OpenAI: embed and embedBatch against a hung endpoint reject within the bound', async () => {
  const { state, url } = await hungServer();
  const p = new OpenAIEmbeddingProvider('sk-test', 'text-embedding-3-small', undefined, url);
  shrink();
  try {
    await assert.rejects(within(2000, p.embed('hello')), (e) => e.name === 'TimeoutError' || /abort|timeout/i.test(e.message));
    await assert.rejects(within(2000, p.embedBatch(['a', 'b'])), (e) => e.name === 'TimeoutError' || /abort|timeout/i.test(e.message));
    assert.equal(await within(2000, p.isAvailable()), false);
  } finally { restore(); }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(state.hits, 3);
  assert.equal(state.closedByClient, 3);
});
