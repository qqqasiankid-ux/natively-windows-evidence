// electron/services/__tests__/telemetrySinks.test.mjs
//
// Privacy contract for buildTelemetrySinks(): local JSONL is the ONLY sink.
// No environment variable (POSTHOG_API_KEY / SENTRY_DSN / AXIOM_TOKEN ...) and
// no stealth state can add a remote (third-party) sink, so a build can never
// ship captured/usage data to PostHog, Axiom, Sentry or anyone else.
//
// The module is dependency-free, so it loads in bare `node --test`. We import
// the COMPILED output (dist-electron/...), which is why the build runs first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const { buildTelemetrySinks } = require(
  path.join(repoRoot, 'dist-electron/electron/services/telemetry/telemetrySinks.js'),
);

const REMOTE_ENV = {
  POSTHOG_API_KEY: 'phc_test',
  POSTHOG_HOST: 'https://eu.posthog.com',
  SENTRY_DSN: 'https://pk@o123.ingest.sentry.io/456',
  AXIOM_TOKEN: 'ax_test',
  AXIOM_DATASET: 'desktop',
};

test('no arguments: exactly one sink, local-jsonl, enabled', () => {
  assert.deepEqual(buildTelemetrySinks(), [{ name: 'local-jsonl', enabled: true }]);
});

test('POSTHOG_API_KEY / SENTRY_DSN / AXIOM_TOKEN in process.env produce NO remote sink', () => {
  const saved = {};
  for (const k of Object.keys(REMOTE_ENV)) { saved[k] = process.env[k]; process.env[k] = REMOTE_ENV[k]; }
  try {
    assert.deepEqual(buildTelemetrySinks().map((s) => s.name), ['local-jsonl']);
  } finally {
    for (const k of Object.keys(REMOTE_ENV)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

test('legacy call shapes (stealth flag + env/settings deps) still yield local-jsonl only', () => {
  for (const undetectable of [true, false]) {
    const sinks = buildTelemetrySinks(undetectable, { env: { ...REMOTE_ENV }, getVersion: () => '9.9.9', getSetting: () => undefined, setSetting: () => {} });
    assert.deepEqual(sinks.map((s) => s.name), ['local-jsonl']);
    assert.equal(JSON.stringify(sinks).includes('phc_'), false, 'no credential is carried through');
  }
});

test('telemetry sources contain no third-party telemetry host or outbound HTTP call', () => {
  const dir = path.join(repoRoot, 'electron/services/telemetry');
  const banned = /posthog|axiom|sentry|ingest\.|\bfetch\s*\(|https?\.request|XMLHttpRequest|net\.request/i;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8')
      .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'); // comments may name the vendors
    assert.doesNotMatch(code, banned, `${f} must stay local-only`);
  }
});
