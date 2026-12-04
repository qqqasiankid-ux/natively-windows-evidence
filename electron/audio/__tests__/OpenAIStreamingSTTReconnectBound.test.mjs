// WebSocket reconnect retry must be bounded, not infinite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(__dirname, '../OpenAIStreamingSTT.ts'), 'utf8');
const fn = source.slice(source.indexOf('private _scheduleWsReconnect'), source.indexOf('// ─── Keep-alive'));

test('_scheduleWsReconnect has a finite cap and stops scheduling', () => {
  assert.match(source, /MAX_RECONNECT_ATTEMPTS\s*=\s*12/, 'a finite reconnect cap exists');
  assert.match(fn, /this\.reconnectAttempts\s*>=\s*MAX_RECONNECT_ATTEMPTS/, 'stop at the cap');
  assert.match(fn, /this\.shouldReconnect\s*=\s*false/, 'disable reconnect at the cap');
  assert.match(fn, /clearTimeout\(this\.reconnectTimer\)/, 'clear any pending reconnect timer');
  assert.match(fn, /terminal:\s*true/, 'emit terminal error at the cap');
});

test('_scheduleWsReconnect keeps exponential backoff bounded with jitter', () => {
  assert.match(source, /RECONNECT_MAX_MS\s*=\s*30_000/, 'a reconnect delay cap exists');
  assert.match(source, /RECONNECT_JITTER_RATIO\s*=\s*0\.25/, 'jitter is bounded');
  assert.match(fn, /baseDelay[\s\S]*Math\.min\(/, 'base delay is capped before jitter');
  assert.match(fn, /Math\.random\(\)\s*\*\s*\(baseDelay \* RECONNECT_JITTER_RATIO \+ 1\)/, 'jitter is random and bounded');
  assert.match(fn, /const delay = Math\.min\(baseDelay \+ jitter, RECONNECT_MAX_MS\)/, 'final delay never exceeds cap');
});
