// Windows capture-exclusion harness (gate 3, Windows half).
//
// Creates a CONTROL and a PROTECTED BrowserWindow, applies Electron's
// setContentProtection(true) (the documented wrapper for
// SetWindowDisplayAffinity), and reads the Win32 flag back from the OS:
//   • protected → WDA_EXCLUDEFROMCAPTURE (0x11) or WDA_MONITOR (0x01)
//   • control   → WDA_NONE
//   • protection off → WDA_NONE again
//   • a skipTaskbar window carries WS_EX_TOOLWINDOW (Alt+Tab/Taskbar absence)
//
// Run in the real Electron binary:  npm run test:capture:win
// Exit 0 = PASS or skipped off-Windows; 1 = a real flag failure; 2 = setup.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isCaptureExcluded, WDA_NONE, WS_EX_TOOLWINDOW } from '../../scripts/lib/windows-affinity.mjs';

const SKIP = process.platform !== 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function probe(hwndBuffer) {
  const hwnd = hwndBuffer.readBigUInt64LE ? hwndBuffer.readBigUInt64LE(0) : hwndBuffer.readUInt32LE(0);
  const script = path.join(os.tmpdir(), `vexl-affinity-${process.pid}.ps1`);
  fs.writeFileSync(script, `param([long]$Hwnd)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint dwAffinity);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
}
"@
$aff = 0
$ok = [W]::GetWindowDisplayAffinity([IntPtr]$Hwnd, [ref]$aff)
$ex = [W]::GetWindowLongPtr([IntPtr]$Hwnd, -20).ToInt64()
Write-Output ("{0}|{1}|{2}" -f $ok, $aff, $ex)
`);
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Hwnd', String(hwnd)], { encoding: 'utf8' });
    return { raw: out };
  } finally {
    try { fs.rmSync(script, { force: true }); } catch { /* best-effort */ }
  }
}

async function run() {
  const electron = await import('electron');
  const api = electron.default ?? electron;
  const { app, BrowserWindow } = api;
  const { parseProbeOutput } = await import('../../scripts/lib/windows-affinity.mjs');

  const make = async (x, protect, skipTaskbar) => {
    const win = new BrowserWindow({
      x, y: 80, width: 240, height: 160, show: false, frame: false,
      alwaysOnTop: true, skipTaskbar, focusable: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><body style="margin:0;background:#1b3b78"></body>'));
    if (protect) win.setContentProtection(true);
    win.showInactive();
    await sleep(600);
    return win;
  };

  const control = await make(80, false, true);
  const protectedWin = await make(400, true, true);
  const errors = [];
  try {
    const controlProbe = parseProbeOutput(probe(control.getNativeWindowHandle()).raw);
    const protectedProbe = parseProbeOutput(probe(protectedWin.getNativeWindowHandle()).raw);
    if (!controlProbe.ok || !protectedProbe.ok) errors.push('GetWindowDisplayAffinity failed');
    if (controlProbe.affinity !== WDA_NONE) errors.push(`control affinity ${controlProbe.affinity}, want 0`);
    if (!isCaptureExcluded(protectedProbe.affinity)) errors.push(`protected affinity ${protectedProbe.affinity}, want 0x11/0x01`);
    if (!protectedProbe.hasToolWindow) errors.push('skipTaskbar window lacks WS_EX_TOOLWINDOW');
    if (!controlProbe.hasToolWindow) errors.push('control skipTaskbar window lacks WS_EX_TOOLWINDOW');
    // focusable:false must mean the window never activates (Alt+Tab / focus theft).
    if (!protectedProbe.hasNoActivate) errors.push('non-focusable window lacks WS_EX_NOACTIVATE');
    if (!controlProbe.hasNoActivate) errors.push('control non-focusable window lacks WS_EX_NOACTIVATE');
    console.log(`control affinity=0x${controlProbe.affinity.toString(16)} ex=0x${controlProbe.exstyle.toString(16)}`);
    console.log(`protected affinity=0x${protectedProbe.affinity.toString(16)} ex=0x${protectedProbe.exstyle.toString(16)}`);

    protectedWin.setContentProtection(false);
    await sleep(400);
    const offProbe = parseProbeOutput(probe(protectedWin.getNativeWindowHandle()).raw);
    if (offProbe.affinity !== WDA_NONE) errors.push(`protection off affinity ${offProbe.affinity}, want 0`);
    console.log(`protection off affinity=0x${offProbe.affinity.toString(16)}`);

    if (errors.length) {
      console.error(`FAIL:\n  - ${errors.join('\n  - ')}`);
      app.exit(1);
      return;
    }
    console.log('PASS: setContentProtection sets WDA_EXCLUDEFROMCAPTURE; skipTaskbar sets WS_EX_TOOLWINDOW; focusable:false sets WS_EX_NOACTIVATE.');
    app.exit(0);
  } catch (e) {
    console.error('INCONCLUSIVE:', e?.stack || e);
    app.exit(2);
  } finally {
    for (const w of [control, protectedWin]) { try { if (!w.isDestroyed()) w.destroy(); } catch { /* gone */ } }
  }
}

if (SKIP) {
  console.log(`[capture:win] skipped on ${process.platform}`);
  process.exit(0);
}

const electron = await import('electron');
const api = electron.default ?? electron;
if (!api?.app) {
  console.error('Run in Electron: npm run test:capture:win');
  process.exit(2);
}
api.app.whenReady().then(run).catch((e) => { console.error(e); api.app.exit(2); });
