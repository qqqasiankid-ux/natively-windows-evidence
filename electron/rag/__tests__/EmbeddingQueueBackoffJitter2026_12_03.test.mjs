// EmbeddingPipeline queue retry: the backoff between retries of a failing item was
// the bare 2 s * 2^n, so every install (and every meeting) that failed together
// retried together against the same rate-limited provider; and the last failed
// attempt still slept before finding nothing left to retry.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/rag/__tests__/EmbeddingQueueBackoffJitter2026_12_03.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { VectorStore } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/rag/VectorStore.js')).href);
const { EmbeddingPipeline } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/rag/EmbeddingPipeline.js')).href);

/** Run one always-failing queue item to exhaustion with Math.random pinned; returns the waits taken. */
async function waitsFor(random, failure) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE meetings (id TEXT PRIMARY KEY, embedding_provider TEXT, embedding_dimensions INTEGER, embedding_space TEXT);
    CREATE TABLE chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT, cleaned_text TEXT, embedding BLOB);
    CREATE TABLE chunk_summaries (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT, summary_text TEXT, embedding BLOB);
    CREATE TABLE embedding_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT, chunk_id INTEGER, status TEXT,
      retry_count INTEGER DEFAULT 0, error_message TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, processed_at TEXT, UNIQUE(meeting_id, chunk_id));
  `);
  db.prepare("INSERT INTO embedding_queue (meeting_id, chunk_id, status) VALUES ('m', 1, 'pending')").run();
  const pipeline = new EmbeddingPipeline(db, new VectorStore(db, ':memory:', '/nonexistent-ext'));
  const waits = [];
  pipeline.provider = { name: 'fake', dimensions: 4, space: 'fake:4' };
  pipeline.embedChunk = async () => { throw Object.assign(new Error('provider down'), failure); };
  pipeline.delay = (ms) => { waits.push(ms); return Promise.resolve(); };
  const realRandom = Math.random;
  Math.random = () => random;
  const realLog = [console.error, console.log, console.warn];
  console.error = console.log = console.warn = () => {};
  try { await pipeline.processQueue(); } finally { Math.random = realRandom; [console.error, console.log, console.warn] = realLog; db.close(); }
  return waits;
}

for (const [name, failure] of [['a failing provider', {}], ['an unusable (all-zero) vector', { unusableEmbedding: true }]]) {
  test(`${name}: the retry wait is jittered into [exp/2, exp], not the bare 2 s * 2^n`, async () => {
    assert.deepEqual(await waitsFor(0, failure), [1000, 2000], 'lowest draw: half of 2 s, half of 4 s');
    assert.deepEqual(await waitsFor(1, failure), [2000, 4000], 'highest draw: the old exact schedule is the ceiling');
  });
}
