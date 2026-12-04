// Credentials that reach a log as FREE TEXT (not as a keyed object property) must
// still be scrubbed: auth headers in request dumps and ?key= style URL parameters
// (Gemini REST, Deepgram wss, OAuth-ish callbacks). Run against the compiled
// module the app's console/log-file writer uses (main.ts -> redactForLog).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { redactForLog } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/utils/redactForLog.js')).href);

// [input, secret that must not survive]
const FREE_TEXT = [
  ['GET /v1 Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA'],
  ['headers {"Authorization":"abcdef0123456789abcdef0123456789"}', 'abcdef0123456789abcdef0123456789'],
  ['Authorization: Bearer abcdefghijklmnop0123', 'abcdefghijklmnop0123'],
  ['x-api-key: sk_live_abcdef0123456789', 'abcdef0123456789'],
  ['x-goog-api-key: ZZZZnotAnAizaKey0123456789', 'ZZZZnotAnAizaKey0123456789'],
  ['x-app-key: q9w8e7r6t5y4u3i2', 'q9w8e7r6t5y4u3i2'],
  ['x-natively-key: q9w8e7r6t5y4u3i2', 'q9w8e7r6t5y4u3i2'],
  ['GET https://generativelanguage.googleapis.com/v1beta/models/m:streamGenerateContent?alt=sse&key=AIzaSyA1234567890abcdefghijklmnopqrstuv', 'AIzaSyA1234567890'],
  ['GET https://api.example.com/v1/x?key=abcdEFGH12345678ijkl&alt=sse', 'abcdEFGH12345678ijkl'],
  ['connect wss://api.deepgram.com/v1/listen?model=nova&token=0123456789abcdef0123456789abcdef', '0123456789abcdef0123456789abcdef'],
  ['redirect https://x.test/cb?access_token=abcdEFGH12345678ijkl#frag', 'abcdEFGH12345678ijkl'],
  ['https://x.test/?api_key=abcdEFGH12345678ijkl', 'abcdEFGH12345678ijkl'],
];

for (const level of ['standard', 'full']) {
  test(`free-text credentials are scrubbed at level=${level} (credentials are never level-dependent)`, () => {
    for (const [input, secret] of FREE_TEXT) {
      const out = redactForLog([input], level);
      assert.ok(!out.includes(secret), `leaked ${secret.slice(0, 4)}… from: ${input.slice(0, 40)}`);
      assert.match(out, /REDACTED/);
    }
  });
}

test('an Error whose message embeds a ?key= URL is scrubbed (the usual fetch-failure shape)', () => {
  const out = redactForLog([new Error('fetch failed https://api.example.com/v1/m?key=abcdEFGH12345678ijkl')]);
  assert.ok(!out.includes('abcdEFGH12345678ijkl'));
});

test('non-secret query parameters and the header NAMES survive, so logs stay readable', () => {
  const out = redactForLog(['GET https://x.test/search?page=2&q=hello&keyword=alpha  Authorization: Bearer abcdefghijklmnop0123']);
  assert.match(out, /page=2&q=hello&keyword=alpha/);
  assert.match(out, /Authorization: Bearer \[REDACTED\]/);
});
