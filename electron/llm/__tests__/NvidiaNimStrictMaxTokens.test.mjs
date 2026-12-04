// NVIDIA NIM must never retry without a strict output-token cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(__dirname, '../../LLMHelper.ts'), 'utf8');
const fn = source.slice(source.indexOf('private async createNvidiaNimCompletion'), source.indexOf('/**\n   * The output cap sent to DeepSeek'));

test('createNvidiaNimCompletion always sends max_tokens and never retries without it', () => {
  assert.match(fn, /max_tokens:\s*NVIDIA_NIM_MAX_OUTPUT_TOKENS/, 'sends a strict cap');
  assert.doesNotMatch(fn, /create\(request,\s*options\)/, 'no retry without max_tokens');
  assert.doesNotMatch(fn, /retrying with the model's own ceiling/, 'no server-default fallback');
  assert.doesNotMatch(source, /isNvidiaNimMaxTokensRejection/, 'uncapped fallback path removed');
});
