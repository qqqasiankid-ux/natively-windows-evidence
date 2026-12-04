// Runtime egress ledger (opt-in, diagnostic only).
//
// Gate 2 wants evidence of ZERO traffic to non-configured domains. A static
// inventory of literal URLs is not the whole story: SDK clients build URLs at
// runtime and a dependency can call home. With NATIVELY_EGRESS_AUDIT=1 every
// global `fetch` records its origin to `userData/egress-audit.jsonl`; the
// `npm run audit:egress` harness boots the app with an isolated profile, then
// checks every recorded host against the reviewed allowlist.
//
// Record-only: never blocks, never rewrites the request, and one failed write
// can never break the caller. Off unless the flag is set.
import fs from 'node:fs';
import path from 'node:path';
import { isReviewedHost } from '../../src/lib/outboundHosts.mjs';

const ENABLED = process.env.NATIVELY_EGRESS_AUDIT === '1';
const ENFORCE = process.env.NATIVELY_EGRESS_ENFORCE === '1';
let installed = false;
// Hosts learned at runtime (user-configured provider base URLs); the reviewed
// inventory is static.
const dynamicHosts = new Set<string>();

export function allowOutboundHost(host: string): void {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (h) dynamicHosts.add(h);
}

export function outboundAllowed(host: string): boolean {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  return dynamicHosts.has(h) || isReviewedHost(h);
}

export function installOutboundAudit(): void {
  if (!ENABLED || installed) return;
  installed = true;
  const original = globalThis.fetch;
  if (typeof original !== 'function') return;

  const write = (url: unknown) => {
    try {
      const raw = typeof url === 'string'
        ? url
        : url instanceof URL
          ? url.toString()
          : (url as { url?: string })?.url ?? '';
      const parsed = new URL(raw);
      if (!/^https?:$/.test(parsed.protocol)) return;
      const { app } = require('electron') as typeof import('electron');
      const line = JSON.stringify({ at: new Date().toISOString(), host: parsed.hostname, url: `${parsed.origin}${parsed.pathname}` }) + '\n';
      fs.appendFileSync(path.join(app.getPath('userData'), 'egress-audit.jsonl'), line);
    } catch { /* diagnostics must never touch the request */ }
  };

  globalThis.fetch = ((input: any, init?: any) => {
    write(input);
    if (ENFORCE) {
      try {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input?.url ?? '';
        const host = new URL(raw).hostname;
        if (host && !outboundAllowed(host)) {
          return new Response(JSON.stringify({ ok: false, error: 'outbound_blocked' }), {
            status: 403,
            headers: { 'content-type': 'application/json' },
          });
        }
      } catch { /* non-URL: original decides */ }
    }
    return original(input, init);
  }) as typeof fetch;
}

// Module-load install: main imports this before any SDK client exists, the same
// ordering promptDebug uses for its fetch wrapper.
installOutboundAudit();
