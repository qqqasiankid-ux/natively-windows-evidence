// IPC validation (section 5): the handlers a compromised renderer could use to
// reach the OS or the model router parse their argument with Zod before use.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { ExternalUrlSchema, ModelIdSchema, ApiKeySchema, ApiKeyInputSchema, parseRendererSetting, parseFirstArg, parseIpc } =
  require('../../../dist-electron/electron/utils/ipcSchemas.js');

describe('schemas', () => {
  test('external URLs: a real bounded URL passes, junk and blobs do not', () => {
    assert.equal(parseIpc(ExternalUrlSchema, 'https://example.com/a?b=1'), 'https://example.com/a?b=1');
    assert.equal(parseIpc(ExternalUrlSchema, 'x-apple.systempreferences:com.apple.preference.security'), 'x-apple.systempreferences:com.apple.preference.security');
    assert.equal(parseIpc(ExternalUrlSchema, 'not a url'), null);
    assert.equal(parseIpc(ExternalUrlSchema, 'javascript:alert(1)'), null);
    assert.equal(parseIpc(ExternalUrlSchema, `https://example.com/${'x'.repeat(3000)}`), null);
    assert.equal(parseIpc(ExternalUrlSchema, { url: 'https://example.com' }), null);
  });

  test('model ids are bounded selectors', () => {
    assert.equal(parseIpc(ModelIdSchema, 'gpt-5.2'), 'gpt-5.2');
    assert.equal(parseIpc(ModelIdSchema, ''), null);
    assert.equal(parseIpc(ModelIdSchema, 'x'.repeat(257)), null);
    assert.equal(parseIpc(ModelIdSchema, 42), null);
  });

  test('api keys reject control characters and are bounded', () => {
    assert.equal(parseIpc(ApiKeySchema, 'natively_sk_abc123'), 'natively_sk_abc123');
    assert.equal(parseIpc(ApiKeySchema, 'key\nwith-newline'), null);
    assert.equal(parseIpc(ApiKeySchema, 'x'.repeat(4097)), null);
    // The key box accepts '' (clear) and refuses control characters/blobs.
    assert.equal(parseIpc(ApiKeyInputSchema, ''), '');
    assert.equal(parseIpc(ApiKeyInputSchema, 'key\nwith-newline'), null);
    assert.equal(parseIpc(ApiKeyInputSchema, { key: 'x' }), null);
  });
});

describe('renderer settings', () => {
  test('allowlisted keys accept only their own value type', () => {
    assert.deepEqual(parseRendererSetting('isUndetectable', true), { key: 'isUndetectable', value: true });
    assert.deepEqual(parseRendererSetting('examMode', false), { key: 'examMode', value: false });
    assert.deepEqual(parseRendererSetting('disguiseMode', 'terminal'), { key: 'disguiseMode', value: 'terminal' });
    assert.deepEqual(parseRendererSetting('stealthProxy', 'auto'), { key: 'stealthProxy', value: 'auto' });
    assert.deepEqual(parseRendererSetting('byokOnly', true), { key: 'byokOnly', value: true });
    assert.deepEqual(parseRendererSetting('sessionTokenCap', 200000), { key: 'sessionTokenCap', value: 200000 });
    assert.equal(parseRendererSetting('sessionTokenCap', -1), null);
    assert.equal(parseRendererSetting('byokOnly', 'yes'), null);
    assert.equal(parseRendererSetting('isUndetectable', 'yes'), null);
    assert.equal(parseRendererSetting('disguiseMode', 'bogus'), null);
    assert.equal(parseRendererSetting('notAKey', true), null);
    assert.equal(parseRendererSetting('stealthProxy', 'x'.repeat(300)), null);
  });
});

describe('channel first arguments', () => {
  test('ids and arrays are validated by channel', () => {
    assert.deepEqual(parseFirstArg('delete-meeting', 'abc'), { ok: true, value: 'abc' });
    assert.equal(parseFirstArg('delete-meeting', { id: 'abc' }).ok, false);
    assert.equal(parseFirstArg('modes:set-active', null).ok, true);
    assert.equal(parseFirstArg('set-disabled-providers', ['a', 'b']).ok, true);
    assert.equal(parseFirstArg('set-disabled-providers', 'a').ok, false);
    assert.equal(parseFirstArg('switch-to-custom-provider', '').ok, false);
    assert.equal(parseFirstArg('a-channel-with-no-schema', { anything: true }).ok, true);
  });
});

describe('wiring', () => {
  const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
  test('set-model and open-external parse with the shared schemas', () => {
    assert.match(ipc, /parseIpc\(ModelIdSchema, modelIdRaw\)/);
    assert.match(ipc, /parseIpc\(ExternalUrlSchema, urlRaw\)/);
    assert.match(ipc, /parseIpc\(ApiKeyInputSchema, apiKeyRaw\)/);
    assert.match(ipc, /parseRendererSetting\(keyRaw, valueRaw\)/);
    // Every *-api-key channel is guarded centrally, not per handler.
    assert.match(ipc, /const guarded = \/-api-key\$\/\.test\(channel\)/);
    assert.match(ipc, /parseIpc\(ApiKeyInputSchema, args\[0\]\)/);
    assert.match(ipc, /parseFirstArg\(channel, args\[0\]\)/);
    assert.match(ipc, /safeHandle\('open-external'[\s\S]{0,4000}shell\.openExternal\(tagged\.url\)/);
  });
});
