// Section 4: configurable per-session token/spend cap. The guard lives in the
// main process, so once a meeting's estimated spend reaches the cap, further
// automatic and manual AI calls are refused instead of billed.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { SessionTokenBudget, estimateTokensFromText, CHARS_PER_TOKEN } =
  require('../../../dist-electron/electron/services/sessionTokenBudget.js');

describe('session token budget', () => {
  test('estimates from characters and treats blanks as zero', () => {
    assert.equal(CHARS_PER_TOKEN, 4);
    assert.equal(estimateTokensFromText('abcd'), 1);
    assert.equal(estimateTokensFromText('a'.repeat(401)), 101);
    assert.equal(estimateTokensFromText(''), 0);
    assert.equal(estimateTokensFromText(null), 0);
  });

  test('unlimited by default: never exhausts, remaining is unbounded', () => {
    const b = new SessionTokenBudget();
    assert.equal(b.enabled, false);
    b.recordAnswer('q'.repeat(4000), 'a'.repeat(4000));
    assert.equal(b.exhausted, false);
    assert.equal(b.remainingTokens(), Number.POSITIVE_INFINITY);
    assert.equal(b.snapshot().remainingTokens, -1);
  });

  test('records estimated spend and exhausts at the cap', () => {
    const b = new SessionTokenBudget(2_000);
    b.recordAnswer('q'.repeat(4000), 'a'.repeat(4000), 0); // 2000 tokens
    assert.equal(b.snapshot().spentTokens, 2_000);
    assert.equal(b.exhausted, true);
    assert.equal(b.snapshot().remainingTokens, 0);
    b.recordRefusal();
    assert.equal(b.snapshot().refusedCalls, 1);
  });

  test('remains under the cap while a call still fits', () => {
    const b = new SessionTokenBudget(1_000);
    b.recordAnswer('a'.repeat(2000), 'a'.repeat(2000)); // 1000
    assert.equal(b.exhausted, true);
    const c = new SessionTokenBudget(1_000);
    c.recordAnswer('a'.repeat(1000), 'a'.repeat(1000)); // 500
    assert.equal(c.exhausted, false);
    assert.equal(c.snapshot().remainingTokens, 500);
  });

  test('context characters count toward the estimate', () => {
    const b = new SessionTokenBudget(100);
    b.recordAnswer('', '', 400); // 100 tokens of context
    assert.equal(b.snapshot().spentTokens, 100);
    assert.equal(b.exhausted, true);
  });

  test('controlled terms reset between meetings', () => {
    const b = new SessionTokenBudget(100);
    b.recordAnswer('a'.repeat(1000), '');
    b.recordRefusal();
    b.reset();
    assert.deepEqual(b.snapshot(), { capTokens: 100, spentTokens: 0, remainingTokens: 100, exhausted: false, refusedCalls: 0 });
  });

  test('setCap changes the cap live without losing spend', () => {
    const b = new SessionTokenBudget(1_000);
    b.recordAnswer('a'.repeat(4000), '');
    assert.equal(b.exhausted, true);
    b.setCap(5_000);
    assert.equal(b.exhausted, false);
    assert.equal(b.snapshot().spentTokens, 1000);
    b.setCap(0);
    assert.equal(b.enabled, false);
  });

  test('a nonsense cap falls back to unlimited', () => {
    assert.equal(new SessionTokenBudget(-5).enabled, false);
    assert.equal(new SessionTokenBudget(Number.NaN).enabled, false);
  });
});

describe('wiring', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const manager = read('electron/IntelligenceManager.ts');
  const main = read('electron/main.ts');
  const ipc = read('electron/ipcHandlers.ts');

  test('every paid answer entry point consults the budget', () => {
    for (const method of ['runAutoAnswer', 'runWhatShouldISay', 'runManualAnswer', 'runCodeHint', 'runBrainstorm', 'runFollowUp', 'runRecap', 'runClarify', 'runFollowUpQuestions', 'runLiveHelper']) {
      const at = manager.indexOf(method);
      assert.ok(at > 0, `${method} exists`);
      const window = manager.slice(at, at + 900);
      assert.match(window, /budgetBlocks\(\)/, `${method} must check the session budget`);
    }
  });

  test('final answers record spend and a new meeting resets the budget', () => {
    assert.equal((main.match(/noteAnswerSpend\(/g) || []).length, 3, 'suggested, refined and manual answers');
    assert.match(main, /startMeetingTransition[\s\S]{0,700}resetSessionBudget\(\)/);
  });

  test('the ledger is readable over IPC', () => {
    assert.match(ipc, /safeHandle\('get-session-budget'/);
    assert.match(manager, /getSessionBudgetSnapshot\(\)/);
  });
});
