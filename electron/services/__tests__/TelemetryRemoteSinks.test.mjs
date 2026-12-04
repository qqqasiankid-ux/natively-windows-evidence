// TelemetryService is local-only: even if a caller hands it a remote-looking
// sink config (the pre-hardening PostHog / Axiom / Sentry shapes), track() must
// make ZERO network calls and must never write the sink credential to disk.
// Drives the COMPILED service with a fake globalThis.fetch (no real network).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const telemetryPath = path.resolve(process.cwd(), 'dist-electron/electron/services/telemetry/TelemetryService.js');
const mod = await import(pathToFileURL(telemetryPath).href);
const { TelemetryService } = mod;

function tmpLog() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tel-')), 'events.jsonl');
}

test('remote-looking sinks are ignored: no fetch is ever issued, local JSONL still written', () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = (url, opts) => { calls.push({ url, opts }); return Promise.resolve({ ok: true }); };
  try {
    const logFile = tmpLog();
    const svc = new TelemetryService({
      enabled: true, localEnabled: true, logFilePath: logFile,
      sinks: [
        { name: 'posthog', enabled: true, apiKey: 'phk_super_secret', endpoint: 'https://us.posthog.com/' },
        { name: 'axiom', enabled: true, apiKey: 'axm_tok', dataset: 'natively-desktop' },
        { name: 'sentry', enabled: true, dsn: 'https://secretpub@o1.ingest.sentry.io/9' },
      ],
    });
    svc.track({ name: 'meeting_start', properties: { mode: 'interview' } });
    svc.track({ name: 'provider_error', status: 'error', properties: { provider: 'deepgram' } });
    assert.equal(calls.length, 0, 'telemetry must never open an outbound connection');
    const written = fs.readFileSync(logFile, 'utf8');
    assert.ok(written.includes('meeting_start') && written.includes('provider_error'), 'local JSONL written');
    for (const secret of ['phk_super_secret', 'axm_tok', 'secretpub']) {
      assert.ok(!written.includes(secret), `${secret} must never reach the local record`);
    }
  } finally { globalThis.fetch = orig; }
});

test('the remote-sink implementation is gone from the module', () => {
  assert.equal(mod.parseClientSentryDsn, undefined);
  assert.equal(typeof TelemetryService.prototype.dispatchToSink, 'undefined');
});
