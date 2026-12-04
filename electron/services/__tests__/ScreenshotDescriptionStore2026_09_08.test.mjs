// The screenshot transcription cache. The text of the user's screen is screen data, so it is
// held in MEMORY ONLY (no SQLite table, nothing on disk) and bounded. The real DatabaseManager
// migration chain is run once to prove the old `screenshot_descriptions` table (v31) is
// dropped by v35, so a profile that already holds transcriptions loses them from disk.
//
// Runs under the electron runner: better-sqlite3 is built for Electron's ABI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Must be set before DatabaseManager is first required — it resolves its path once.
process.env.NATIVELY_TEST_USERDATA ??= fs.mkdtempSync(path.join(os.tmpdir(), 'screenshot-store-'));

const { DatabaseManager } = require(path.join(root, 'dist-electron/electron/db/DatabaseManager.js'));
const store = require(path.join(root, 'dist-electron/electron/services/screen/ScreenshotDescriptionStore.js'));

const key = (n) => String(n).padStart(64, '0');

test('the migration chain applies and v35 leaves NO screenshot_descriptions table behind', () => {
  const dm = DatabaseManager.getInstance();
  assert.equal(dm.isAvailable(), true, dm.getInitError()?.message ?? 'database unavailable');
  const db = dm.getDb();
  assert.ok(
    db.pragma('user_version', { simple: true }) >= 35,
    'v35 did not apply — every earlier migration stops the chain on failure, so this also proves none of them broke',
  );
  assert.equal(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='screenshot_descriptions'").get(),
    undefined,
    'screen transcriptions must not be persisted',
  );
});

test('a transcription round-trips in memory, and re-describing a screen replaces it', () => {
  store.clearScreenshotDescriptions();
  store.putScreenshotDescription(key(1), 'Errors on screen:\nerror LNK2019', 'gemini', 'g-3.7');
  const row = store.getScreenshotDescription(key(1));
  assert.match(row.description, /LNK2019/);
  assert.equal(row.provider, 'gemini');

  store.putScreenshotDescription(key(1), 'a better transcription', 'openai', 'gpt');
  assert.equal(store.getScreenshotDescription(key(1)).description, 'a better transcription');
  assert.equal(store.getScreenshotDescription(key(1)).provider, 'openai');
});

test('an empty description is never stored, so a failed transcription cannot mask a good one', () => {
  store.putScreenshotDescription(key(2), '   ');
  assert.equal(store.getScreenshotDescription(key(2)), null);
  assert.equal(store.getScreenshotDescription(''), null);
});

test('the entry cap is exact and evicts least-recently-USED first', () => {
  store.clearScreenshotDescriptions();
  const cap = store.MAX_SCREENSHOT_DESCRIPTIONS;
  for (let i = 0; i < cap; i++) store.putScreenshotDescription(key(i), `description ${i}`);
  assert.ok(store.getScreenshotDescription(key(0)), 'reading key 0 makes it the most recently used');
  for (let i = cap; i < cap + 100; i++) store.putScreenshotDescription(key(i), `description ${i}`);

  assert.ok(store.getScreenshotDescription(key(0)), 'a recently READ entry survives the burst');
  assert.equal(store.getScreenshotDescription(key(1)), null, 'the least recently used entry was evicted');
  assert.ok(store.getScreenshotDescription(key(cap + 99)), 'the newest write survives its own eviction pass');
});

test('the character budget bounds memory even for very long transcriptions', () => {
  store.clearScreenshotDescriptions();
  const big = 'x'.repeat(Math.floor(store.MAX_SCREENSHOT_DESCRIPTION_CHARS / 3));
  for (let i = 0; i < 5; i++) store.putScreenshotDescription(key(100 + i), big);
  assert.equal(store.getScreenshotDescription(key(100)), null, 'oldest dropped to stay inside the budget');
  assert.ok(store.getScreenshotDescription(key(104)), 'newest kept');
});

test('clearScreenshotDescriptions forgets everything; state is shared across bundle copies via globalThis', () => {
  store.putScreenshotDescription(key(200), 'something');
  const shared = globalThis[Symbol.for('natively.screenshotDescriptions.v1')];
  assert.ok(shared && shared.rows.size >= 1);
  store.clearScreenshotDescriptions();
  assert.equal(shared.rows.size, 0);
  assert.equal(shared.chars, 0);
  assert.equal(store.getScreenshotDescription(key(200)), null);
});

test('static guard: the store imports no database and no filesystem writer', () => {
  const src = fs.readFileSync(path.join(root, 'electron/services/screen/ScreenshotDescriptionStore.ts'), 'utf8');
  assert.doesNotMatch(src, /DatabaseManager|better-sqlite3|\.prepare\(|writeFile|appendFile/);
});
