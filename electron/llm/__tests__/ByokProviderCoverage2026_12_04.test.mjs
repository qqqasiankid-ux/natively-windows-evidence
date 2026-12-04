// Section 5 BYOK: the five requested provider families must stay wired to a
// streaming path, and the fast-model seam must keep covering user endpoints.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const helper = fs.readFileSync(path.join(ROOT, 'electron/LLMHelper.ts'), 'utf8');

describe('BYOK provider families', () => {
  const expected = {
    OpenAI: [/streamWithOpenai/, /new OpenAI\(/],
    Anthropic: [/streamWithClaude/, /@anthropic-ai\/sdk/],
    Gemini: [/streamWithGeminiModel/, /@google\/genai/],
    OpenRouter: [/openrouter/i],
    Ollama: [/streamWithOllama/],
  };
  for (const [name, patterns] of Object.entries(expected)) {
    test(`${name} has a live streaming path`, () => {
      for (const re of patterns) assert.match(helper, re, `${name}: ${re}`);
    });
  }
});

test('the fast-model seam covers user-provided endpoints, not only Natively', () => {
  assert.match(helper, /FAST_PICK_USER_ENDPOINT_FAMILIES/);
  for (const family of ['litellm', 'nvidia_nim', 'openrouter', 'fluxion', 'ninerouter', 'agentrouter']) {
    assert.match(helper, new RegExp(`'${family}'`), family);
  }
});
