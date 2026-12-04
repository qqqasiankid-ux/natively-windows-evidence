// Gate 4 (renderer crash): the answers that were on screen must come back
// automatically. The cache lives in the MAIN process (the renderer is the thing
// that crashed), is meeting-scoped and bounded, and the reloaded overlay pulls
// it once on mount over IPC.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const {
  RestorableAnswerCache,
  MAX_RESTORABLE_ANSWERS,
  RESTORABLE_ANSWER_MAX_AGE_MS,
} = require('../../../dist-electron/electron/services/restorableAnswers.js');

describe('main-process answer cache', () => {
  test('keeps answers in order, with their kind and question', () => {
    const cache = new RestorableAnswerCache();
    cache.record('suggested', 'first answer', 'q1', 1_000);
    cache.record('manual', 'second answer', 'q2', 2_000);
    assert.deepEqual(cache.snapshot(2_000), [
      { kind: 'suggested', answer: 'first answer', question: 'q1', at: 1_000 },
      { kind: 'manual', answer: 'second answer', question: 'q2', at: 2_000 },
    ]);
  });

  test('is bounded and drops the oldest row', () => {
    const cache = new RestorableAnswerCache(3);
    for (let i = 0; i < 5; i++) cache.record('suggested', `a${i}`, '', i);
    assert.deepEqual(cache.snapshot(5).map((r) => r.answer), ['a2', 'a3', 'a4']);
    assert.equal(MAX_RESTORABLE_ANSWERS, 20);
  });

  test('a regenerated identical tail replaces, never duplicates', () => {
    const cache = new RestorableAnswerCache();
    cache.record('suggested', 'same', 'q', 1);
    cache.record('suggested', 'same', 'q', 2);
    assert.equal(cache.snapshot(2).length, 1);
    assert.equal(cache.snapshot(2)[0].at, 2);
  });

  test('expired answers and blanks are not restored', () => {
    const cache = new RestorableAnswerCache();
    cache.record('suggested', 'old', 'q', 1_000);
    cache.record('suggested', '', 'q', 2_000);
    cache.record('suggested', '   ', 'q', 2_000);
    assert.deepEqual(cache.snapshot(1_000 + RESTORABLE_ANSWER_MAX_AGE_MS + 1), []);
  });

  test('clear() empties it for the next meeting', () => {
    const cache = new RestorableAnswerCache();
    cache.record('suggested', 'x', 'q', 1);
    cache.clear();
    assert.deepEqual(cache.snapshot(1), []);
  });
});

describe('wiring', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const main = read('electron/main.ts');
  const ipc = read('electron/ipcHandlers.ts');
  const preload = read('electron/preload.ts');
  const ui = read('src/components/NativelyInterface.tsx');

  test('main records every finalized answer and clears at meeting start', () => {
    assert.match(main, /recordRestorableAnswer\('suggested', answer, question\)/);
    assert.match(main, /recordRestorableAnswer\('manual', answer, question\)/);
    assert.match(main, /recordRestorableAnswer\('refined', answer, intent\)/);
    assert.match(main, /private async startMeetingTransition\([\s\S]{0,900}clearRestorableAnswers\(\)/);
  });

  test('the snapshot is empty outside a running meeting', () => {
    assert.match(main, /if \(!this\.isMeetingActive\) return \[\];/);
  });

  test('IPC + preload expose the pull, and the overlay calls it on mount', () => {
    assert.match(ipc, /safeHandle\('get-restorable-answers'/);
    assert.match(preload, /getRestorableAnswers: \(\) => ipcRenderer\.invoke\('get-restorable-answers'\)/);
    assert.match(ui, /getRestorableAnswers\?\.\(\)/);
  });
});
