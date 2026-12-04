// Stamp sha256(...) into script-src for every inline <script>.
// shortcut: hashes the raw bytes between the tags, not HTML-decoded text.
// Upgrade if an inline script contains entities (&lt;, &amp;).

import { createHash } from 'node:crypto';

export function stampInlineScriptCsp(html) {
  const hashes = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    if (!m[2].trim()) continue;
    hashes.push(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`);
  }
  if (!hashes.length) return html;
  return html.replace(/script-src ([^;"]*)/, (_, src) => {
    const parts = src.split(/\s+/).filter((p) => p && p !== "'unsafe-inline'" && !p.startsWith("'sha256-"));
    return `script-src ${[...parts, ...hashes].join(' ')}`;
  });
}
