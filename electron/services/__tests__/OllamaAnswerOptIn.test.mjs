import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAnswerWithOllama, ollamaTagFromModelId } from '../ollamaAnswerOptIn.mjs';

test('USE_OLLAMA opts in when no model is saved, packaged or not', () => {
  assert.equal(shouldAnswerWithOllama({ useOllamaEnv: 'true' }), true);
  assert.equal(shouldAnswerWithOllama({ useOllamaEnv: 'false' }), false);
  assert.equal(shouldAnswerWithOllama({}), false);
});

test('a saved Ollama model opts in without the env var', () => {
  assert.equal(shouldAnswerWithOllama({ explicitDefaultModel: 'ollama-llama3.2' }), true);
  assert.equal(shouldAnswerWithOllama({ explicitDefaultModel: 'ollama:qwen2.5:4b' }), true);
  assert.equal(ollamaTagFromModelId('ollama-llama3.2'), 'llama3.2');
  assert.equal(ollamaTagFromModelId('ollama:qwen2.5:4b'), 'qwen2.5:4b');
});

test('a saved cloud model wins over USE_OLLAMA', () => {
  assert.equal(shouldAnswerWithOllama({
    useOllamaEnv: 'true',
    explicitDefaultModel: 'gemini-3.1-flash-lite',
  }), false);
  assert.equal(ollamaTagFromModelId('ollama-'), null);
});
