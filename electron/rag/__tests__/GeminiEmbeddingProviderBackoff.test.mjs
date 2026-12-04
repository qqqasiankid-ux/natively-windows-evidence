import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(__dirname, '../providers/GeminiEmbeddingProvider.ts'), 'utf8');
const fn = source.slice(source.indexOf('private async embedWithBackoff'), source.indexOf('\n  }', source.indexOf('private async embedWithBackoff')));

test('embedWithBackoff is bounded exponential backoff with capped jitter', () => {
  assert.match(fn, /attempt >= maxRetries/, 'a finite retry cap exists');
  assert.match(fn, /baseDelay = Math\.min\(4000, 500 \* 2 \*\* attempt\)/, 'base delay is exponential and capped');
  assert.match(fn, /Math\.random\(\) \* \(baseDelay \* 0\.25 \+ 1\)/, 'jitter is random and bounded');
  assert.match(fn, /delayMs = Math\.min\(4000, baseDelay \+ jitter\)/, 'final delay never exceeds cap');
});
