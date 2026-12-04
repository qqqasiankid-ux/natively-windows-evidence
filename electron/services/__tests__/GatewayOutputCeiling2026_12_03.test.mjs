// A gateway's advertised per-model output budget is its LIMIT (LiteLLM /model/info, 9Router /v1/models:
// up to 1M tokens), not what a screen turn needs. The auto-derived value is held to the shared per-call
// ceiling (16,384); a budget the user typed into Settings is theirs and passes through untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { LLMHelper } = require(path.join(root, 'dist-electron/electron/LLMHelper.js'));

function helper() {
  const h = Object.create(LLMHelper.prototype);
  h.litellmMaxTokens = null; h.ninerouterMaxTokens = null;
  h.refreshLitellmModelBudgets = async () => {};
  h.refreshNinerouterModelCatalogue = async () => {};
  h.litellmModelBudgets = new Map([['huge', 131072], ['small', 4096]]);
  h.ninerouterModelBudgets = new Map([['huge', 1_000_000], ['small', 4096]]);
  return h;
}

test('LiteLLM: a 131,072-token model budget is held to 16,384; a small budget is kept; unknown model = default', async () => {
  const h = helper();
  assert.equal(await h.resolveLitellmMaxTokens('huge'), 16384);
  assert.equal(await h.resolveLitellmMaxTokens('small'), 4096);
  assert.equal(await h.resolveLitellmMaxTokens('unlisted'), 8192);
});

test('9Router: a 1,000,000-token model budget (and the 64,000 default) is held to 16,384; a small budget is kept', async () => {
  const h = helper();
  assert.equal(await h.resolveNinerouterMaxTokens('huge'), 16384);
  assert.equal(await h.resolveNinerouterMaxTokens('unlisted'), 16384, 'default 64,000 -> ceiling');
  assert.equal(await h.resolveNinerouterMaxTokens('small'), 4096);
});

test('a budget the user typed into Settings is respected as-is (their money, their call)', async () => {
  const h = helper();
  h.litellmMaxTokens = 100_000; h.ninerouterMaxTokens = 200_000;
  assert.equal(await h.resolveLitellmMaxTokens('huge'), 100_000);
  assert.equal(await h.resolveNinerouterMaxTokens('huge'), 200_000);
});
