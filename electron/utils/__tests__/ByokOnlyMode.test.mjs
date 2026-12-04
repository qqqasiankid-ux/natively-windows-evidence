// BYOK-only mode: managed backend hosts are answered locally, never dialled.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isManagedHost, installByokOnlyFetchGuard } from '../../../dist-electron/electron/utils/byokOnlyMode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('managed hosts', () => {
  test('only the vendor managed domains are blocked', () => {
    assert.equal(isManagedHost('api.natively.software'), true);
    assert.equal(isManagedHost('us-relay.natively.software'), true);
    assert.equal(isManagedHost('divine-sun-927d.natively.workers.dev'), true);
    assert.equal(isManagedHost('api.openai.com'), false);
    assert.equal(isManagedHost('localhost'), false);
    assert.equal(isManagedHost('evil-natively.software'), false);
    assert.equal(isManagedHost('natively.software.example.com'), false);
  });
});

describe('fetch guard', () => {
  test('a managed call returns a local 503 and never reaches the network', async () => {
    const original = globalThis.fetch;
    const calls = [];
    const fake = async (input) => { calls.push(String(input)); return new Response('ok'); };
    try {
      installByokOnlyFetchGuard(fake, () => true);
      const res = await globalThis.fetch('https://api.natively.software/v1/pro/verify');
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { ok: false, error: 'byok_only' });
      assert.deepEqual(calls, []);
    } finally {
      globalThis.fetch = original;
      delete globalThis.__nativelyByokGuardInstalled;
    }
  });

  test('the mode is re-read per request: disabled passes managed hosts through', async () => {
    const original = globalThis.fetch;
    const calls = [];
    const fake = async (input) => { calls.push(String(input)); return new Response('passed'); };
    try {
      installByokOnlyFetchGuard(fake, () => false);
      const res = await globalThis.fetch('https://api.natively.software/v1/pro/verify');
      assert.equal(await res.text(), 'passed');
      assert.deepEqual(calls, ['https://api.natively.software/v1/pro/verify']);
    } finally {
      globalThis.fetch = original;
      delete globalThis.__nativelyByokGuardInstalled;
    }
  });

  test('provider traffic passes through untouched', async () => {
    const original = globalThis.fetch;
    const calls = [];
    const fake = async (input) => { calls.push(String(input)); return new Response('provider'); };
    try {
      installByokOnlyFetchGuard(fake, () => true);
      const res = await globalThis.fetch('https://api.openai.com/v1/models');
      assert.equal(await res.text(), 'provider');
      assert.deepEqual(calls, ['https://api.openai.com/v1/models']);
    } finally {
      globalThis.fetch = original;
      delete globalThis.__nativelyByokGuardInstalled;
    }
  });
});

test('main installs the guard only when the flag is set, and telemetry honours it', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  const funnel = fs.readFileSync(path.join(ROOT, 'electron/services/FunnelTelemetry.ts'), 'utf8');
  assert.match(main, /installByokOnlyFetchGuard\(\)/);
  assert.match(funnel, /byokOnlyEnabled\(\)\) return false/);
});
