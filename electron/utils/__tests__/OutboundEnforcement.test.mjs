// Outbound domain allowlisting (opt-in enforcement): reviewed hosts and
// localhost pass; an unknown host is refused; a user-configured provider host
// registered at credential load also passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { outboundAllowed, allowOutboundHost } = require('../../../dist-electron/electron/utils/outboundAudit.js');

test('reviewed hosts and loopback pass; unknowns are refused', () => {
  assert.equal(outboundAllowed('api.openai.com'), true);
  assert.equal(outboundAllowed('api.natively.software'), true);
  assert.equal(outboundAllowed('localhost'), true);
  assert.equal(outboundAllowed('127.0.0.1'), true);
  assert.equal(outboundAllowed('tracker.example.com'), false);
});

test('a user-configured provider host can be registered at runtime', () => {
  const host = 'llm.internal.example';
  assert.equal(outboundAllowed(host), false);
  allowOutboundHost(host.toUpperCase() + '.');
  assert.equal(outboundAllowed(host), true);
});

test('enforcement is opt-in and hooked into main-process wiring', () => {
  const audit = fs.readFileSync(path.join(ROOT, 'electron/utils/outboundAudit.ts'), 'utf8');
  const helper = fs.readFileSync(path.join(ROOT, 'electron/ProcessingHelper.ts'), 'utf8');
  assert.match(audit, /NATIVELY_EGRESS_ENFORCE === '1'/);
  assert.match(audit, /outbound_blocked/);
  assert.match(helper, /allowOutboundHost\(/);
});
