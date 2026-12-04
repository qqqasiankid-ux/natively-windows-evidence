#!/usr/bin/env node
// Post-build brand check: the shipped renderer must show Vexl, and no
// user-visible "Natively" may survive the text transform. Identifiers, repo
// URLs, key prefixes and env-style names are allowed (they are not copy).
//
//   npm run build && node scripts/verify-brand-build.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'dist', 'assets');
if (!fs.existsSync(ASSETS)) {
  console.error('[brand] dist/assets is missing — run `npm run build` first');
  process.exit(2);
}

// Not user-visible copy: component names, repo org/repo, camelCase fields,
// key prefixes, env-style identifiers and the data-URI mark label.
const ALLOWED = [
  /NativelyInterface/g, /Natively-AI-assistant/g, /hasNativelyKey/g,
  /NativelyAPI/g, /NativelyApi/g, /NativelyQuotaBanner/g, /NativelyLayer/g,
  /Natively[A-Za-z]/g, /Natively Title/g, /Natively%20mark/g, /natively_sk_/g, /NATIVELY_/g,
];

let vexl = 0;
const leftovers = [];
for (const file of fs.readdirSync(ASSETS)) {
  if (!/\.(js|css)$/.test(file)) continue;
  let text = fs.readFileSync(path.join(ASSETS, file), 'utf8');
  if (text.includes('Vexl')) vexl++;
  for (const re of ALLOWED) text = text.replace(re, '');
  for (const m of text.matchAll(/.{0,30}Natively.{0,30}/g)) leftovers.push(`${file}: …${m[0]}…`);
}

if (!vexl) {
  console.error('[brand] FAIL: the built renderer never mentions Vexl — the brand transform did not run');
  process.exit(1);
}
if (leftovers.length) {
  console.error(`[brand] FAIL: ${leftovers.length} user-visible "Natively" string(s) survived:`);
  for (const line of leftovers.slice(0, 20)) console.error(`  - ${line}`);
  process.exit(1);
}
console.log(`[brand] PASS — Vexl in ${vexl} asset(s); no user-visible Natively copy left.`);
