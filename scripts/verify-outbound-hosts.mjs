#!/usr/bin/env node
// Outbound-host inventory gate (exit gate 2, network half).
//
// Every host hardcoded in the MAIN PROCESS must be on this reviewed list. A new
// domain fails the gate until someone classifies it — that is the "zero traffic
// to non-configured domains" property we can prove without a live packet
// capture: nothing reaches the network that is not either a user-configured
// provider/integration, an OS sign-in/update surface, a documentation link, or
// the one opt-in telemetry origin.
//
// User-configured hosts (custom OpenAI-compatible base URLs, Ollama on
// localhost, extension allowedHosts) are not in the source as literals; they
// arrive at runtime from settings and are allowed by construction.
//
// Usage: node scripts/verify-outbound-hosts.mjs [--list]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUTBOUND_HOSTS as ALLOWED, IGNORED_HOSTS as IGNORE } from './outbound-hosts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TEXT_EXT = new Set(['.ts', '.mjs', '.js', '.cjs']);
function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full, out); continue; }
    if (!TEXT_EXT.has(path.extname(entry.name)) || entry.name.endsWith('.test.mjs')) continue;
    out.push(full);
  }
}

const files = [];
walk(path.join(ROOT, 'electron'), files);
const found = new Map();
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    for (const m of line.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)) {
      const host = m[1].toLowerCase().replace(/\.$/, '');
      if (IGNORE.has(host)) continue;
      if (!found.has(host)) found.set(host, new Set());
      found.get(host).add(path.relative(ROOT, file));
    }
  }
}

if (process.argv.includes('--list')) {
  for (const host of [...found.keys()].sort()) console.log(host, '—', ALLOWED.get(host) ?? 'UNREVIEWED');
  process.exit(0);
}

const unknown = [...found.keys()].filter((h) => !ALLOWED.has(h)).sort();
const unused = [...ALLOWED.keys()].filter((h) => !found.has(h)).sort();
console.log(`[outbound] ${found.size} hardcoded host(s) across ${files.length} main-process files.`);
if (unused.length) console.log(`[outbound] note: allowlisted but no longer referenced: ${unused.join(', ')}`);
if (unknown.length) {
  console.error(`[outbound] FAIL — ${unknown.length} unreviewed host(s):`);
  for (const host of unknown) console.error(`  - ${host}  (${[...found.get(host)].join(', ')})`);
  process.exit(1);
}
console.log('[outbound] PASS — every hardcoded host is a reviewed provider, OS surface, link or opt-in endpoint.');
