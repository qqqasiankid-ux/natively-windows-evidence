#!/usr/bin/env electron
'use strict';
// preflight-electron.cjs — the runtime half of the preflight doctor.
//
//   electron scripts/preflight-electron.cjs --json     (spawned by preflight-doctor.mjs)
//
// Plain Node cannot read OS permission state; only Electron's systemPreferences /
// safeStorage / screen can. This runs headless (no window, hidden Dock icon, always
// app.quit()) and prints ONE line `NATIVELY_PREFLIGHT_JSON:{...}` with checks that
// already carry per-platform remediation. It never triggers a permission prompt:
//   - isTrustedAccessibilityClient(false) — the `true` form would open the TCC dialog
//   - desktopCapturer.getSources only when Screen Recording is ALREADY 'granted'
//
// The OS-specific logic (`gather`, `evaluate`) is pure and takes every OS read as an
// argument, so tests drive the 'darwin' and 'win32' branches on any host.

const MARKER = 'NATIVELY_PREFLIGHT_JSON:';
const WIN10_EXCLUDE_FROM_CAPTURE_BUILD = 19041; // Win10 2004; matches electron/utils/windowsCaptureMode.ts
const WIN11_BUILD = 22000;
const SCREEN_SOURCES_TIMEOUT_MS = 5000; // getSources can block on TCC; bounded, and only called when granted
const WATCHDOG_MS = 12000; // self-destruct below the parent's 15s hard timeout
const NATIVE_MODULES = ['sharp', 'better-sqlite3', 'keytar', 'sqlite-vec'];

// require() alone is not proof for every module: better-sqlite3 loads its .node lazily.
const MODULE_PROBES = {
  'better-sqlite3': (Database) => new Database(':memory:').close(),
  'sqlite-vec': (m) => m.getLoadablePath(),
};

const safe = (fn) => { try { return fn(); } catch { return undefined; } };
const errCode = (e) => String((e && (e.code || e.name)) || 'Error').slice(0, 60);

/** Collect raw OS facts. Every OS read is injected; a throwing read becomes `undefined`. */
async function gather(d) {
  const facts = {
    platform: d.platform,
    arch: d.arch,
    electron: d.electronVersion,
    systemVersion: safe(() => d.getSystemVersion()),
    displays: safe(() => d.getAllDisplays().map((x) => ({
      id: x.id, scaleFactor: x.scaleFactor, width: x.bounds && x.bounds.width, height: x.bounds && x.bounds.height,
    }))),
    safeStorage: safe(() => !!d.safeStorage.isEncryptionAvailable()),
    microphone: safe(() => d.systemPreferences.getMediaAccessStatus('microphone')),
    modules: NATIVE_MODULES.map((name) => {
      try { const m = d.requireModule(name); if (MODULE_PROBES[name]) MODULE_PROBES[name](m); return { name, ok: true }; }
      catch (e) { return { name, ok: false, error: errCode(e) }; }
    }),
  };
  if (d.platform === 'darwin') {
    facts.screen = safe(() => d.systemPreferences.getMediaAccessStatus('screen'));
    facts.accessibility = safe(() => d.systemPreferences.isTrustedAccessibilityClient(false)); // false: never prompt
    if (facts.screen === 'granted' && d.getScreenSourceCount) {
      facts.screenSources = await Promise.race([
        Promise.resolve().then(() => d.getScreenSourceCount()).catch(() => undefined),
        new Promise((r) => setTimeout(() => r(undefined), SCREEN_SOURCES_TIMEOUT_MS).unref()),
      ]);
    }
  }
  if (d.platform === 'win32') facts.gpu = safe(() => d.getGPUFeatureStatus());
  return facts;
}

const parseDotted = (v) => String(v || '').split('.').map((n) => parseInt(n, 10));
const fmtScale = (s) => `${Number(s).toFixed(2).replace(/\.?0+$/, '')}x`;

/** Pure: facts -> [{level, name, detail, remediation?}]. Never mixes macOS and Windows advice. */
function evaluate(f) {
  const checks = [];
  const add = (level, name, detail, remediation) => checks.push(remediation ? { level, name, detail, remediation } : { level, name, detail });
  const mac = f.platform === 'darwin';
  const win = f.platform === 'win32';
  const pick = (m, w) => (mac ? m : w);

  if (mac) {
    const [maj = 0, min = 0] = parseDotted(f.systemVersion);
    const tap = maj > 14 || (maj === 14 && min >= 2); // mirrors electron/audio/systemAudioPermission.ts
    add(f.systemVersion ? 'ok' : 'warn', 'os-version',
      f.systemVersion ? `macOS ${f.systemVersion}; system audio via ${tap ? 'Core Audio tap (System Audio Recording grant, not queryable here)' : 'ScreenCaptureKit (needs Screen Recording)'}` : 'macOS version unavailable');

    const grantNote = 'restart the app after granting Screen Recording (macOS applies it only on relaunch). In development the grant belongs to the app that launched this check (your terminal/IDE or Electron), not "Natively".';
    const screenFix = `Open System Settings > Privacy & Security > Screen & System Audio Recording, enable the app, then ${grantNote}`;
    if (f.screen === 'granted') {
      if (f.screenSources === 0) add('warn', 'screen-recording', "granted, but no screen sources were returned (a fresh grant is not live until relaunch)", screenFix);
      else add('ok', 'screen-recording', f.screenSources > 0 ? `granted (${f.screenSources} screen source(s))` : 'granted');
    } else if (f.screen === undefined) add('warn', 'screen-recording', 'status unavailable', screenFix);
    else add('warn', 'screen-recording', `${f.screen}: screenshots / screen analysis (and system audio on macOS < 14.2) will not work`, screenFix);

    if (f.microphone === 'granted') add('ok', 'microphone', 'granted');
    else add('warn', 'microphone', `${f.microphone === undefined ? 'status unavailable' : f.microphone}: meeting transcription of your voice will not work`,
      'Open System Settings > Privacy & Security > Microphone and enable the app (a not-determined status prompts on first use).');

    if (f.accessibility === true) add('ok', 'accessibility', 'trusted');
    else add('warn', 'accessibility', f.accessibility === undefined ? 'status unavailable' : 'not trusted: features that control other apps (e.g. global input) are limited',
      'Open System Settings > Privacy & Security > Accessibility and enable the app, then restart it.');
  } else if (win) {
    const [, , build] = parseDotted(f.systemVersion);
    if (!Number.isFinite(build)) add('warn', 'os-version', `unrecognised Windows version "${f.systemVersion}"`, 'Natively supports Windows 10 (2004+) and Windows 11.');
    else {
      const label = build >= WIN11_BUILD ? 'Windows 11' : 'Windows 10';
      if (build < WIN10_EXCLUDE_FROM_CAPTURE_BUILD) {
        add('warn', 'os-version', `${label} build ${build} < ${WIN10_EXCLUDE_FROM_CAPTURE_BUILD} (Windows 10 2004): window capture-exclusion (WDA_EXCLUDEFROMCAPTURE) is unavailable; content protection falls back to a black rectangle`,
          'Install the latest Windows 10 feature update (Settings > Windows Update) to reach build 19041 or newer.');
      } else add('ok', 'os-version', `${label} build ${build} (capture-exclusion supported)`);
    }
    if (f.microphone === 'granted' || f.microphone === undefined) add('ok', 'microphone', f.microphone || 'status unavailable (assumed granted)');
    else add('warn', 'microphone', `${f.microphone}: meeting transcription of your voice will not work`,
      'Open Settings > Privacy & security > Microphone and turn on "Microphone access" and "Let desktop apps access your microphone".');
    const g = f.gpu;
    if (!g || typeof g !== 'object') add('warn', 'gpu', 'GPU feature status unavailable', 'Update your graphics driver (GPU vendor installer or Windows Update > Advanced options > Optional updates).');
    else {
      const entries = Object.entries(g);
      const on = entries.filter(([, v]) => /^enabled/.test(String(v))).length;
      const comp = String(g.gpu_compositing || 'unknown');
      const summary = `gpu_compositing=${comp}; ${on}/${entries.length} features hardware-enabled`;
      if (/^(disabled|unavailable)/.test(comp)) add('warn', 'gpu', `${summary} — overlay may be slow or flicker`, 'Update your graphics driver (GPU vendor installer or Windows Update > Advanced options > Optional updates), then reboot.');
      else add('ok', 'gpu', summary);
    }
    const scales = [...new Set((f.displays || []).map((x) => x.scaleFactor))];
    if (scales.length > 1) add('warn', 'display-scaling', `mixed DPI across displays: ${scales.map(fmtScale).join(', ')} — overlay/screenshots can be offset or blurry when crossing monitors`,
      'Settings > System > Display > Scale & layout: use the same scale on every display (sign out/in afterwards), and update graphics drivers.');
    else if (scales.length === 1) add('ok', 'display-scaling', `uniform ${fmtScale(scales[0])}`);
  } else {
    add('warn', 'platform', `${f.platform} is not a shipped target`, 'Supported: Windows 10/11 and macOS.');
  }

  if (!f.displays) add('warn', 'displays', 'display list unavailable');
  else if (f.displays.length === 0) add('warn', 'displays', 'no displays detected (headless/remote session?)', pick('Run from a logged-in desktop session, not SSH.', 'Run from a logged-in desktop session; a disconnected RDP session reports no displays.'));
  else add('ok', 'displays', `${f.displays.length} display(s)`);

  if (f.safeStorage) add('ok', 'secure-storage', pick('macOS Keychain encryption available', 'Windows DPAPI encryption available'));
  else add('warn', 'secure-storage', pick('macOS Keychain encryption unavailable', 'Windows DPAPI encryption unavailable') + '; API keys fall back to an app-managed encrypted file (weaker)',
    pick('Open Keychain Access, unlock the "login" keychain, then relaunch.', 'Sign in to a normal Windows user profile (DPAPI needs the user logon session; roaming or temporary profiles break it), then relaunch.'));

  const bad = (f.modules || []).filter((m) => !m.ok);
  if (bad.length === 0) add('ok', 'native-modules', `${(f.modules || []).map((m) => m.name).join(', ')} load under Electron ${f.electron || ''}`.trim());
  else add('fail', 'native-modules', `failed to load under Electron: ${bad.map((m) => `${m.name} (${m.error})`).join(', ')}`,
    pick('Run `npm run rebuild:native`. If the compiler is missing run `xcode-select --install`; on Apple Silicon use a native arm64 Node (not Rosetta). Then `npm ci` if it persists.',
      'Run `npm run rebuild:native`. If it fails install Visual Studio Build Tools ("Desktop development with C++" workload) and Python 3, then `npm ci`.'));
  return checks;
}

function main() {
  const { app, systemPreferences, screen, safeStorage, desktopCapturer } = require('electron');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const asJson = process.argv.includes('--json');
  if (process.platform === 'darwin' && app.dock) app.dock.hide(); // no Dock icon bounce for a doctor run
  app.setName('natively-preflight'); // keeps the safeStorage keychain item off the real app's identity
  let ownUserData = null;
  if (!app.commandLine.hasSwitch('user-data-dir')) { // parent normally passes one and cleans it up
    ownUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-preflight-'));
    app.setPath('userData', ownUserData);
  }
  const watchdog = setTimeout(() => app.exit(3), WATCHDOG_MS);
  watchdog.unref();
  app.on('quit', () => { if (ownUserData) try { fs.rmSync(ownUserData, { recursive: true, force: true }); } catch { /* best effort */ } });
  app.whenReady().then(async () => {
    let report;
    try {
      const facts = await gather({
        platform: process.platform, arch: process.arch, electronVersion: process.versions.electron,
        getSystemVersion: () => process.getSystemVersion(),
        getAllDisplays: () => screen.getAllDisplays(),
        safeStorage, systemPreferences,
        getGPUFeatureStatus: () => app.getGPUFeatureStatus(),
        getScreenSourceCount: async () => (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false })).length,
        requireModule: (n) => require(path.join(__dirname, '..', 'node_modules', n)),
      });
      report = { schema: 1, platform: facts.platform, arch: facts.arch, electron: facts.electron, systemVersion: facts.systemVersion, checks: evaluate(facts) };
    } catch (e) {
      report = { schema: 1, platform: process.platform, checks: [{ level: 'warn', name: 'runtime-probe', detail: `probe crashed (${errCode(e)})`, remediation: 'Re-run `npm run preflight`; if it persists, file an issue with the output of `npx electron --version`.' }] };
    }
    if (asJson) process.stdout.write(`${MARKER}${JSON.stringify(report)}\n`);
    else for (const c of report.checks) process.stdout.write(`[${c.level.toUpperCase().padEnd(4)}] ${c.name}: ${c.detail}\n${c.remediation ? `       -> ${c.remediation}\n` : ''}`);
    app.quit();
  });
}

module.exports = { gather, evaluate, MARKER, NATIVE_MODULES };
// not `require.main === module`: Electron's default app loads the script so that check is false there
if (require('node:path').resolve(process.argv[1] || '') === __filename) {
  if (!process.versions.electron) { process.stderr.write('preflight-electron.cjs must run under Electron: `npx electron scripts/preflight-electron.cjs --json`\n'); process.exit(2); }
  main();
}
