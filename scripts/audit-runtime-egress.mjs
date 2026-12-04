#!/usr/bin/env node
// Runtime egress audit: boot the real app with an isolated profile, record every
// global fetch origin (electron/utils/outboundAudit.ts), then check each host
// against the reviewed inventory. This is the live half of gate 2; the static
// half is scripts/verify-outbound-hosts.mjs.
//
// Usage: node scripts/audit-runtime-egress.mjs [--seconds=12] [--keep]
//
// Exit 0 = every recorded host is reviewed (an empty ledger also passes: zero
// traffic). Exit 1 = an unreviewed domain was contacted. Exit 2 = the app did
// not boot far enough to write a profile.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isReviewedHost, OUTBOUND_HOSTS } from './outbound-hosts.mjs';

const require = createRequire(import.meta.url);
const treeKill = require('tree-kill');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = require('electron');

const arg = (name, fallback) => {
  const prefix = `${name}=`;
  const inline = process.argv.find((a) => a.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const seconds = Math.max(3, Number(arg('--seconds', '12')) || 12);
const keep = process.argv.includes('--keep');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vexl-egress-'));

const env = { ...process.env, NATIVELY_AGENT_USER_DATA: userData, NATIVELY_EGRESS_AUDIT: '1' };
delete env.ELECTRON_RUN_AS_NODE;

console.log(`[egress] booting for ${seconds}s with profile ${userData}`);
const child = spawn(electronPath, ['.'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let booted = false;
let output = '';
child.stdout.on('data', (d) => { output += d; if (String(d).includes('[WindowHelper]')) booted = true; });
child.stderr.on('data', (d) => { output += d; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stop = () => new Promise((resolve) => treeKill(child.pid, 'SIGKILL', () => resolve()));

await sleep(seconds * 1000);
await stop();
child.stdout?.destroy();
child.stderr?.destroy();
await sleep(300);

const ledgerPath = path.join(userData, 'egress-audit.jsonl');
const rows = fs.existsSync(ledgerPath)
  ? fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean)
  : [];

if (!booted && !fs.existsSync(path.join(userData, 'app_debug.log'))) {
  console.error('[egress] INCONCLUSIVE: the app never reached window creation.');
  console.error(output.split('\n').slice(-15).join('\n'));
  if (!keep) fs.rmSync(userData, { recursive: true, force: true });
  process.exit(2);
}

const byHost = new Map();
for (const row of rows) {
  if (!row?.host) continue;
  byHost.set(row.host, (byHost.get(row.host) ?? 0) + 1);
}
console.log(`[egress] recorded ${rows.length} request(s) to ${byHost.size} host(s)`);
for (const [host, count] of [...byHost.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${host} ×${count} ${isReviewedHost(host) ? '' : '(UNREVIEWED)'}`);
}

const unknown = [...byHost.keys()].filter((h) => !isReviewedHost(h));
if (!keep) fs.rmSync(userData, { recursive: true, force: true });

if (unknown.length) {
  console.error(`[egress] FAIL — ${unknown.length} unreviewed host(s): ${unknown.join(', ')}`);
  process.exit(1);
}
console.log('[egress] PASS — every runtime origin is a reviewed provider, OS surface, link or opt-in endpoint.');
process.exit(0);
