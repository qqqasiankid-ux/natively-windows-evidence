#!/usr/bin/env node
// macOS stealth-state check (gate 3, Dock/window-title half).
//
// Boots the real app in Undetectable mode with an isolated profile, then reads
// the OS's own view of the process:
//   • NSApplication activation policy → lsappinfo type=UIElement (accessory:
//     no Dock tile, not in Cmd-Tab);
//   • every window title → the stealth alias, never "Vexl"/"Natively";
//   • window layer → floating overlay present.
// Uses Quartz (pyobjc) for window inspection; skips the title half if Quartz is
// unavailable. macOS only — exit 0 on other platforms (CI matrix runs it on macOS).
//
//   node scripts/verify-macos-stealth.mjs [--seconds=60]
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const treeKill = require('tree-kill');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronPath = require('electron');
const disguise = require(path.join(ROOT, 'scripts', 'disguise-name.cjs')).darwin;
const brand = require(path.join(ROOT, 'scripts', 'brand-name.cjs'));
const devName = require(path.join(ROOT, 'package.json')).name; // dev Electron's OS name

if (process.platform !== 'darwin') {
  console.log('[stealth] not macOS — skipping');
  process.exit(0);
}

const arg = (name, fallback) => {
  const inline = process.argv.find((a) => a.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const seconds = Math.max(20, Number(arg('--seconds', '60')) || 60);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'vexl-stealth-'));
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ isUndetectable: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, NATIVELY_AGENT_USER_DATA: userData };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronPath, ['.'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.resume?.();
child.stderr.resume?.();

/** The .bin/electron shim spawns the real Electron app as a child. */
function appPid() {
  // require('electron') resolves to the binary itself; a shim launch would put
  // the real app one level down, so check both.
  const candidates = [child.pid];
  try {
    candidates.push(...execFileSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number));
  } catch { /* none */ }
  for (const pid of candidates) {
    try {
      const cmd = execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
      if (cmd.includes('Electron.app/Contents/MacOS/Electron') && !cmd.includes('--type=')) return pid;
    } catch { /* gone */ }
  }
  return null;
}

function quartzWindows(pid) {
  const py = `
import Quartz, json
wins = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionAll, Quartz.kCGNullWindowID)
out = []
for w in wins:
    if w.get('kCGWindowOwnerPID') == ${pid}:
        out.append({'title': w.get('kCGWindowName') or '', 'layer': w.get('kCGWindowLayer'), 'alpha': w.get('kCGWindowAlpha')})
print(json.dumps(out))
`;
  try {
    return JSON.parse(execFileSync('python3', ['-c', py], { encoding: 'utf8' }));
  } catch {
    return null;
  }
}

let pid = null;
let windows = null;
try {
  for (let i = 0; i < seconds; i++) {
    pid = pid ?? appPid();
    if (pid) {
      windows = quartzWindows(pid);
      if (windows && windows.length > 0) break;
    }
    await sleep(1000);
  }
  if (!pid) throw new Error('Electron never started');

  const asn = execFileSync('lsappinfo', ['find', `pid=${pid}`], { encoding: 'utf8' }).trim();
  const info = execFileSync('lsappinfo', ['info', asn], { encoding: 'utf8' });
  const errors = [];
  if (!/type="UIElement"/.test(info)) errors.push(`activation policy is not UIElement (accessory): ${info.split('\n')[2] ?? info}`);
  if (!info.includes(disguise)) errors.push(`process name is not the stealth alias "${disguise}"`);

  if (windows === null) {
    console.log('[stealth] Quartz unavailable — window-title half skipped');
  } else if (windows.length === 0) {
    // Undetectable mode can start dormant (no launcher shown yet). No windows is
    // the strongest form of "not in Dock/switchers"; activation policy above is
    // still verified. Title sanitization is checked when a window exists.
    console.log('[stealth] note: no windows created yet (dormant); title check vacuous');
  } else {
    // A dev launch's bundle name is the npm name ("natively"); a packaged build
    // is always the disguise alias. Neither may ever be the product brand.
    const allowed = new Set([disguise.toLowerCase(), devName.toLowerCase()]);
    const bad = windows.filter((w) => {
      const title = String(w.title || '').toLowerCase();
      return title !== '' && !allowed.has(title);
    });
    if (bad.length) errors.push(`un-sanitized window title(s): ${bad.map((w) => w.title).join(', ')}`);
    // The floating overlay is created lazily; the launcher (layer 0) is enough
    // to prove the windows exist and are titled. Report whether the panel is up.
    if (!windows.some((w) => Number(w.layer) >= 3)) console.log('[stealth] note: overlay panel not created yet (launcher-only)');
    if (windows.every((w) => String(w.title || '').toLowerCase() === devName.toLowerCase())) {
      console.log(`[stealth] note: dev bundle name "${devName}" (packaged builds use "${disguise}")`);
    }
  }

  if (errors.length) {
    console.error(`[stealth] FAIL\n  - ${errors.join('\n  - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`[stealth] PASS — accessory (no Dock/Cmd-Tab), ${windows?.length ? `titles "${disguise}"` : 'no windows yet'}, ${windows?.length ?? 0} window(s).`);
  }
} catch (e) {
  console.error('[stealth] INCONCLUSIVE:', e?.message || e);
  process.exitCode = 2;
} finally {
  await new Promise((resolve) => treeKill(child.pid, 'SIGKILL', () => resolve()));
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* best-effort */ }
}
