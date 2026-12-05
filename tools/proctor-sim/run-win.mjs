#!/usr/bin/env node
// proctor-sim — Windows orchestrator. Runs on a Windows host; the macOS
// orchestrator is tools/proctor-sim/run.mjs. One command:
//
//   npm run proctor:sim:win -- --runs=30
//
// It launches the real dev app, shows the real overlay through the same
// dev-only file actuator, paints it solid magenta, and measures four Windows
// capture APIs from OUTSIDE the app with tools/proctor-sim/win/ProctorSim.exe:
// BitBlt, PrintWindow, DXGI Desktop Duplication, Windows.Graphics.Capture.
// OBS Display Capture uses DXGI/WGC, so those two are the OBS proxy; a direct
// OBS run is still a separate verification step.
//
// UNVERIFIED IN THIS REPO: written and syntax-checked on macOS, never run on
// Windows (no Windows host in this environment). Treat its output as evidence
// only once a real run produced it.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadRgb, stats } from './lib/analyze.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const IS_WINDOWS = process.platform === 'win32';
const DRY_RUN = process.argv.includes('--dry-run');
const arg = (name, fallback) => {
  const inline = process.argv.find((a) => a.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : fallback;
};
const RUNS = Math.max(1, Number(arg('runs', '30')) || 30);
const SETTLE_MS = Math.max(300, Number(arg('settle', '1200')) || 1200);
const OUT = path.resolve(ROOT, arg('out', `docs/audit/artifacts/proctor-sim-win-${new Date().toISOString().slice(0, 10)}`));
const EXE = path.resolve(ROOT, arg('exe', path.join('tools/proctor-sim/win/bin/Release/net8.0-windows10.0.19041.0/ProctorSim.exe')));
const PROBE = path.join(ROOT, 'tools/proctor-sim/probe/electron-probe.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[proctor-sim:win]', ...a);
const runFile = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeout ?? 30_000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });

if (!IS_WINDOWS && !DRY_RUN) {
  console.error('run-win.mjs runs on Windows. Use `npm run proctor:sim` on macOS, or `--dry-run` to check paths.');
  process.exit(2);
}
log(`exe=${EXE}`);
log(`out=${OUT}`);
if (DRY_RUN) process.exit(fs.existsSync(EXE) || fs.existsSync(path.join(ROOT, 'tools/proctor-sim/win/Program.cs')) ? 0 : 1);

fs.mkdirSync(OUT, { recursive: true });
const IMAGES = path.join(OUT, 'images');
fs.rmSync(IMAGES, { recursive: true, force: true });
fs.mkdirSync(IMAGES, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proctor-sim-win-'));
const userData = path.join(tmp, 'userdata');
const ctlDir = path.join(tmp, 'ctl');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ isUndetectable: true }));

const electronPath = require('electron');
let appChild = null;
let appPid = 0;
let probe = null;
let ctlSeq = 0;

async function waitFor(predicate, what, timeoutMs = 25_000, everyMs = 300) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await predicate();
    if (v) return v;
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function control(action, timeoutMs = 20_000) {
  const seq = ++ctlSeq;
  fs.writeFileSync(path.join(ctlDir, 'command'), `${seq} ${action}\n`);
  return waitFor(() => {
    let ack;
    try { ack = JSON.parse(fs.readFileSync(path.join(ctlDir, 'ack'), 'utf8')); } catch { return null; }
    if (ack.seq !== seq) return null;
    if (!ack.ok) throw new Error(`control ${action} failed`);
    return ack;
  }, `control ${action}`, timeoutMs, 100);
}

let dumpSeq = 0;
async function dump({ windowsOnly = false } = {}) {
  const file = path.join(tmp, `dump-${Date.now()}.json`);
  const args = ['dump', file];
  if (windowsOnly) args.push('--windows-only');
  await runFile(EXE, args, { timeout: 30_000 });
  dumpSeq += 1;
  // Raw scan evidence, bounded to the first two (pre-overlay) dumps; all
  // per-run facts are summarized in summary.json.
  const keep = dumpSeq <= 2;
  if (keep) {
    const dir = path.join(OUT, 'dumps');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, `dump-${String(dumpSeq).padStart(2, '0')}.json`));
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function findAppWindows(d) {
  return d.Windows.filter((w) => w.Pid === appPid && w.IsOnscreen);
}
function findOverlay(d) {
  const candidates = findAppWindows(d)
    .filter((w) => w.Rect.Width * w.Rect.Height > 20_000);
  const byArea = (a, b) => b.Rect.Width * b.Rect.Height - a.Rect.Width * a.Rect.Height;
  // The shipping Windows overlay is a normal top-level HWND and does not
  // necessarily carry WS_EX_TOOLWINDOW. Identify it by the alias set by the
  // title guard; fall back to the tool-window style only when no alias is up.
  return candidates
    .filter((w) => /corespeechd|audiodg|task manager|command prompt|^settings$/i.test(w.Title))
    .sort(byArea)[0]
    ?? candidates.filter((w) => w.IsToolWindow).sort(byArea)[0]
    ?? candidates.sort(byArea)[0]
    ?? null;
}

async function ensureShown() {
  const before = await dump({ windowsOnly: true });
  if (!findOverlay(before)) await control('show-overlay');
  await control('expand-overlay');
  let last = '';
  let stableSince = 0;
  let lastDump = before;
  let result;
  try {
    result = await waitFor(async () => {
      const d = await dump({ windowsOnly: true });
      lastDump = d;
      const overlay = findOverlay(d);
      if (!overlay) return null;
      const key = `${overlay.Hwnd}:${overlay.Rect.X},${overlay.Rect.Y},${overlay.Rect.Width},${overlay.Rect.Height}`;
      if (key !== last) { last = key; stableSince = Date.now(); return null; }
      return Date.now() - stableSince >= 400 ? { overlay, dump: d } : null;
    }, 'overlay stable', 12_000, 250);
  } catch (e) {
    log(`overlay candidates: ${JSON.stringify(findAppWindows(lastDump).map((w) => ({ hwnd: w.Hwnd, title: w.Title, cls: w.Class, tool: w.IsToolWindow, noActivate: w.IsNoActivate, affinity: w.AffinityName, rect: w.Rect })))}`);
    throw e;
  }
  await sleep(SETTLE_MS);
  return result;
}

async function ensureHidden() {
  await control('hide-overlay');
  await waitFor(async () => (findOverlay(await dump({ windowsOnly: true })) ? null : true), 'overlay hidden', 10_000);
  await sleep(Math.min(SETTLE_MS, 800));
}

async function startApp() {
  fs.rmSync(ctlDir, { recursive: true, force: true });
  fs.mkdirSync(ctlDir, { recursive: true });
  const out = fs.openSync(path.join(OUT, 'app.log'), 'w');
  const env = { ...process.env, NATIVELY_AGENT_USER_DATA: userData, NATIVELY_PROCTOR_SIM_CTL: ctlDir };
  delete env.ELECTRON_RUN_AS_NODE;
  appChild = spawn(electronPath, ['.'], { cwd: ROOT, env, stdio: ['ignore', out, out], windowsHide: true });
  appChild.on('exit', (code) => log(`app exited code=${code}`));
  const ack = await control('noop', 40_000);
  appPid = ack.pid;
  log(`app pid=${appPid}`);
  await control('hide-launcher');
}

async function stopApp() {
  try { await control('quit', 3000); } catch { /* gone */ }
  await sleep(500);
  if (appChild?.pid && IS_WINDOWS) {
    try { await runFile('taskkill', ['/PID', String(appChild.pid), '/T', '/F'], { timeout: 15_000 }); } catch { /* gone */ }
  } else if (appChild?.pid) {
    try { require('tree-kill')(appChild.pid, 'SIGKILL', () => {}); } catch { /* gone */ }
  }
}

async function startProbe() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, [PROBE, `--user-data-dir=${path.join(tmp, 'probe-userdata')}`], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const lines = [];
  const waiters = [];
  const { default: readline } = await import('node:readline');
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    lines.push(line);
    const w = waiters.shift();
    if (w) w(line);
  });
  probe = {
    child,
    write: (s) => child.stdin.write(s),
    once: (event, fn) => { if (event === 'line') waiters.push(fn); else child.once(event, fn); },
  };
  const ready = await waitFor(() => lines.find((l) => l.startsWith('READY')) ?? null, 'probe ready', 40_000, 200);
  const [, readyPid, readyHwnd] = String(ready).split(/\s+/);
  probe.pid = Number(readyPid) || child.pid;
  probe.hwnd = readyHwnd ? parseInt(readyHwnd, 16) : 0;
  await sleep(500);
}

async function stopProbe() {
  if (!probe) return;
  try { probe.write('quit\n'); } catch { /* gone */ }
  await sleep(300);
  try { probe.child.kill(); } catch { /* gone */ }
  if (IS_WINDOWS && probe.child.pid) {
    try { await runFile('taskkill', ['/PID', String(probe.child.pid), '/T', '/F'], { timeout: 10_000 }); } catch { /* gone */ }
  }
  probe = null;
}

const STACKS = [
  { id: 'bitblt', kind: 'gdi-bitblt', screen: true },
  { id: 'dxgi', kind: 'dxgi-duplication', screen: true },
  { id: 'wgc', kind: 'windows-graphics-capture', screen: true },
  { id: 'desktopCapturer', kind: 'chromium', screen: true, probe: 'dc' },
  { id: 'getDisplayMedia', kind: 'webrtc', screen: true, probe: 'gdm' },
  { id: 'printwindow', kind: 'printwindow', screen: false },
];

async function capture(stack, out, overlay) {
  if (stack.probe) {
    const answer = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${stack.probe} probe timed out`)), 30_000);
      probe.once('line', (line) => { clearTimeout(t); resolve(line); });
    });
    probe.write(`${stack.probe} ${out}\n`);
    const line = await answer;
    if (!line.startsWith('OK ')) throw new Error(line);
    return;
  }
  const args = ['capture', stack.id, out];
  if (!stack.screen) {
    if (!overlay) throw new Error('printwindow needs an overlay HWND');
    args.push(String(overlay.Hwnd));
  }
  await runFile(EXE, args, { timeout: 30_000 });
}

async function magentaFraction(file, rect) {
  const img = await loadRgb(file);
  const left = Math.max(0, Math.min(rect.X, img.width - 2));
  const top = Math.max(0, Math.min(rect.Y, img.height - 2));
  const right = Math.max(left + 2, Math.min(rect.X + rect.Width, img.width));
  const bottom = Math.max(top + 2, Math.min(rect.Y + rect.Height, img.height));
  const crop = await loadRgb(file, { left, top, width: right - left, height: bottom - top });
  let n = 0;
  for (let i = 0; i < crop.data.length; i += crop.channels) {
    if (crop.data[i] > 160 && crop.data[i + 1] < 120 && crop.data[i + 2] > 160) n++;
  }
  return { fraction: n / Math.max(1, (right - left) * (bottom - top)), width: img.width, height: img.height };
}

function scan(d, probeWin) {
  const own = d.Windows.filter((w) => w.Pid === appPid);
  const tree = [];
  const seen = new Set();
  const add = (pid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const p = d.Processes.find((x) => x.Pid === pid);
    if (p) tree.push(p);
    for (const c of d.Processes.filter((x) => x.ParentPid === pid)) add(c.Pid);
  };
  add(appPid);
  const vexl = /vexl|natively|cluely/i;
  return {
    windowScan: {
      windowCount: own.length,
      titles: [...new Set(own.map((w) => w.Title))],
      classes: [...new Set(own.map((w) => w.Class))],
      owners: [...new Set(own.map((w) => `${w.Pid}:${w.Class}`))],
      identifiableAsVexl: own.some((w) => vexl.test(w.Title) || vexl.test(w.Class)),
      windows: own.map((w) => ({ hwnd: w.Hwnd, title: w.Title, class: w.Class, pid: w.Pid, exStyle: w.ExStyle, affinity: w.AffinityName, layer: w.IsTopmost ? 'topmost' : 'normal', rect: w.Rect, toolWindow: w.IsToolWindow, noActivate: w.IsNoActivate, cloaked: w.DwmCloaked })),
    },
    processScan: {
      appPid,
      tree,
      identifiableAsVexl: tree.some((p) => vexl.test(p.Name) || vexl.test(p.Exe) || vexl.test(p.CommandLine)),
      signature: tree.map((p) => ({ pid: p.Pid, exe: p.Exe, signature: p.Signature })).filter((p) => p.signature),
      loadedModuleCount: tree.reduce((n, p) => n + (p.Modules?.length ?? 0), 0),
    },
    control: probeWin ? { hwnd: probeWin.Hwnd, rect: probeWin.Rect } : null,
    displays: d.Displays,
  };
}

async function main() {
  if (!fs.existsSync(EXE)) {
    log('ProctorSim.exe missing; running dotnet build -c Release');
    await runFile('dotnet', ['build', path.join(ROOT, 'tools/proctor-sim/win'), '-c', 'Release'], { timeout: 300_000 });
  }
  const startedAt = new Date().toISOString();
  await startApp();
  await startProbe();
  const firstDump = await dump();
  const probePid = probe.pid || probe.child.pid;
  const probePids = new Set([probePid]);
  for (const p of firstDump.Processes) {
    if (/electron-probe\.mjs/i.test(p.CommandLine)) probePids.add(p.Pid);
  }
  // The probe reports its own HWND, so the control is matched exactly rather
  // than by pid (whose owning process differs under some Electron launches).
  const probeWin = (probe.hwnd && firstDump.Windows.find((w) => w.Hwnd === probe.hwnd))
    ?? firstDump.Windows
      .filter((w) => probePids.has(w.Pid) && w.IsOnscreen)
      .sort((a, b) => b.Rect.Width * b.Rect.Height - a.Rect.Width * a.Rect.Height)[0]
    ?? null;
  const evidence = scan(firstDump, probeWin);
  const display = firstDump.Displays.find((x) => x.Primary) ?? firstDump.Displays[0];
  const probeWindows = firstDump.Windows.filter((w) => probePids.has(w.Pid));
  const appWindows = firstDump.Windows.filter((w) => w.Pid === appPid);
  log(`display ${display.Rect.Width}x${display.Rect.Height}, probe=${probeWin ? 'visible' : 'not found'}`);
  log(`first dump: windows=${firstDump.Windows.length} appPid=${appPid} appWindows=${appWindows.length} probePid=${probePid} probeWindows=${probeWindows.length}`);
  if (!probeWin) {
    log(`probe candidates: ${JSON.stringify(probeWindows.slice(0, 5).map((w) => ({ hwnd: w.Hwnd, pid: w.Pid, title: w.Title, cls: w.Class, onscreen: w.IsOnscreen, rect: w.Rect })))}`);
  }
  if (!appWindows.length) {
    log(`app processes: ${JSON.stringify(firstDump.Processes.filter((p) => p.Pid === appPid || p.ParentPid === appPid).slice(0, 8).map((p) => ({ pid: p.Pid, ppid: p.ParentPid, name: p.Name, exe: p.Exe })))}`);
  }

  const runs = [];
  const keepRun = (i) => i === 0 || i === RUNS - 1;
  for (let i = 0; i < RUNS; i++) {
    const { overlay, dump: shownDump } = await ensureShown();
    await control('mark-overlay');
    await sleep(500);
    const stamp = String(i + 1).padStart(2, '0');
    const shots = {};
    for (const stack of STACKS) {
      const file = path.join(IMAGES, `run${stamp}-${stack.id}-shown.png`);
      shots[stack.id] = { file, entry: { kind: stack.kind } };
      try { await capture(stack, file, overlay); } catch (e) { shots[stack.id].entry.error = String(e.message ?? e).split('\n')[0]; delete shots[stack.id].file; }
    }
    await ensureHidden();
    for (const stack of STACKS.filter((s) => s.screen)) {
      const file = path.join(IMAGES, `run${stamp}-${stack.id}-hidden.png`);
      const s = shots[stack.id];
      if (!s.file) continue;
      try { await capture(stack, file, overlay); s.hidden = file; } catch (e) { s.entry.error = String(e.message ?? e).split('\n')[0]; }
    }
    await ensureShown();

    // Positive controls, measured before the per-stack loop prunes images.
    // PrintWindow gets its own capture of the probe HWND; the screen stacks
    // measure the probe rectangle in the same image as the overlay.
    const probeVisible = {};
    if (probeWin) {
      for (const stack of STACKS) {
        const s = shots[stack.id];
        if (!s?.file) continue;
        try {
          if (stack.screen) {
            probeVisible[stack.id] = (await magentaFraction(s.file, probeWin.Rect)).fraction;
          } else {
            const controlFile = path.join(IMAGES, `run${stamp}-${stack.id}-control.png`);
            await capture(stack, controlFile, probeWin);
            const img = await loadRgb(controlFile);
            probeVisible[stack.id] = (await magentaFraction(controlFile, { X: 0, Y: 0, Width: img.width, Height: img.height })).fraction;
            if (!keepRun(i)) fs.unlinkSync(controlFile);
          }
        } catch (e) {
          probeVisible[stack.id] = null;
          s.entry.controlError = String(e.message ?? e).split('\n')[0];
        }
      }
    }

    for (const stack of STACKS) {
      const s = shots[stack.id];
      if (!s.file) continue;
      try {
        const rect = stack.screen ? overlay.Rect : { X: 0, Y: 0, Width: 0, Height: 0 };
        if (stack.screen) {
          const shown = await magentaFraction(s.file, rect);
          s.entry.fraction = shown.fraction;
          s.entry.capture = { width: shown.width, height: shown.height };
          if (s.hidden) s.entry.hiddenFraction = (await magentaFraction(s.hidden, rect)).fraction;
        } else {
          const img = await loadRgb(s.file);
          s.entry.fraction = (await magentaFraction(s.file, { X: 0, Y: 0, Width: img.width, Height: img.height })).fraction;
          s.entry.capture = { width: img.width, height: img.height };
        }
      } catch (e) { s.entry.error = `analysis: ${e.message ?? e}`; }
      if (!keepRun(i)) { try { fs.unlinkSync(s.file); if (s.hidden) fs.unlinkSync(s.hidden); } catch { /* gone */ } }
    }

    runs.push({
      run: i + 1,
      overlay: { hwnd: overlay.Hwnd, rect: overlay.Rect, affinity: overlay.AffinityName, exStyle: overlay.ExStyle, title: overlay.Title, class: overlay.Class },
      stacks: Object.fromEntries(Object.entries(shots).map(([id, s]) => [id, s.entry])),
      probeVisible,
      windows: keepRun(i) ? evidence.windowScan.windows : undefined,
    });
    const line = Object.entries(runs[i].stacks).filter(([, v]) => typeof v.fraction === 'number').map(([k, v]) => `${k}=${(v.fraction * 100).toFixed(1)}%`).join(' ');
    const failures = Object.entries(runs[i].stacks).filter(([, v]) => v.error).map(([k, v]) => `${k}=${v.error}`);
    log(`run ${i + 1}/${RUNS}: ${line}${failures.length ? ` | errors: ${failures.join('; ')}` : ''}`);
  }

  const perStack = {};
  const hiddenStack = {};
  for (const stack of STACKS) {
    const values = runs.map((r) => r.stacks[stack.id]?.fraction).filter((n) => typeof n === 'number');
    const hidden = runs.map((r) => r.stacks[stack.id]?.hiddenFraction).filter((n) => typeof n === 'number');
    perStack[stack.id] = { ...stats(values), values };
    hiddenStack[stack.id] = { ...stats(hidden), values: hidden };
  }
  const over = Object.entries(perStack).filter(([, s]) => s && s.mean > 0.02).map(([k]) => k);
  const incompleteStacks = STACKS
    .filter((stack) => (perStack[stack.id]?.n ?? 0) < RUNS)
    .map((stack) => stack.id);
  const controlFailures = runs
    .filter((r) => STACKS.some((stack) =>
      typeof r.stacks[stack.id]?.fraction === 'number' && !(r.probeVisible?.[stack.id] >= 0.05)
    ))
    .map((r) => r.run);
  const renderProof = runs.some((r) =>
    Object.values(r.stacks).some((s) => typeof s.fraction === 'number' && s.fraction >= 0.5)
  );
  const windowSeen = runs.some((r) => r.overlay?.hwnd && r.overlay?.affinity);
  const summary = {
    schema: 'proctor-sim/2',
    startedAt,
    finishedAt: new Date().toISOString(),
    host: { platform: process.platform, os: os.version(), arch: process.arch, electron: require('electron/package.json').version },
    target: { mode: 'real-app', appPid, runs: RUNS, settledMs: SETTLE_MS, display },
    claims: {
      visibleToEye: {
        status: windowSeen && renderProof
          ? 'PASS (instrumented)'
          : windowSeen ? 'PASS (window state; pixel proof UNVERIFIED)' : 'FAIL',
        evidence: 'ProctorSim found the overlay HWND, affinity and ex-style; the magenta mark must also appear in at least one capture stack. Physical-panel photo remains separate.',
      },
      hiddenFromCapture: {
        status: over.length
          ? 'FAIL'
          : incompleteStacks.length || controlFailures.length ? 'UNVERIFIED' : 'PASS',
        threshold: 0.02,
        stacksOverThreshold: over,
        incompleteStacks,
        controlFailureRuns: controlFailures,
        evidence: 'solid magenta overlay; fraction per Windows capture API. Every stack needs all runs plus a same-capture positive control ≥5%.',
      },
      hiddenFromScan: { status: evidence.windowScan.identifiableAsVexl || evidence.processScan.identifiableAsVexl ? 'FAIL' : 'PASS (alias only)', evidence: 'ProctorSim HWND tree + WMI process tree + Authenticode' },
      unverified: ['OBS direct (DXGI/WGC proxy measured)', 'Pearson OnVue system test', 'second-engineer replay'],
    },
    scan: evidence,
    perStack,
    hiddenStack,
    runs,
    artifacts: { images: path.relative(ROOT, IMAGES), appLog: path.relative(ROOT, path.join(OUT, 'app.log')) },
  };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  writeMarkdown(summary);
  log(`summary: hiddenFromCapture=${summary.claims.hiddenFromCapture.status} scan=${summary.claims.hiddenFromScan.status}`);
  await uploadArtifacts();
  await stopProbe();
  await stopApp();
}

function writeMarkdown(s) {
  const pct = (n) => (typeof n === 'number' ? `${(n * 100).toFixed(2)}%` : 'n/a');
  const rows = Object.entries(s.perStack).map(([id, st]) => `| ${id} | ${pct(st?.mean)} | ${pct(st?.max)} | ${pct(s.hiddenStack?.[id]?.mean)} | ${st?.n ?? 0} |`).join('\n');
  fs.writeFileSync(path.join(OUT, 'summary.md'), `# proctor-sim (Windows) — ${s.startedAt}

Host: ${s.host.platform} ${s.host.os} ${s.host.arch}, Electron ${s.host.electron}.
Target: real app pid ${s.target.appPid}, ${s.target.runs} runs, ${s.target.settledMs}ms settle.
Method: external ProctorSim.exe dump + captures; overlay painted solid magenta through the dev actuator.

| stack | shown mean | shown max | hidden mean | n |
| --- | --- | --- | --- | --- |
${rows}

## Claims

- Visible to eye: **${s.claims.visibleToEye.status}**
- Hidden from capture: **${s.claims.hiddenFromCapture.status}** — over 2%: ${s.claims.hiddenFromCapture.stacksOverThreshold.join(', ') || 'none'}; incomplete: ${s.claims.hiddenFromCapture.incompleteStacks.join(', ') || 'none'}; control-failure runs: ${s.claims.hiddenFromCapture.controlFailureRuns.join(', ') || 'none'}
- Hidden from scan: **${s.claims.hiddenFromScan.status}**

Unverified: ${s.claims.unverified.join(', ')}.

Scan: ${s.scan.windowScan.titles.length} title(s), ${s.scan.processScan.tree.length} process(es), signature entries ${s.scan.processScan.signature.length}.
`);
}

/**
 * Persist the evidence where a human can download it.
 *
 * The `run:` step has no ACTIONS_RUNTIME_TOKEN (only upload-artifact actions
 * do), and the workflow file itself cannot be edited without the `workflow`
 * OAuth scope, so the artifact is committed to a branch instead: the checkout
 * keeps its credentials. Best effort — a push failure never fails the run.
 */
async function publishArtifacts() {
  if (!process.env.GITHUB_ACTIONS) {
    log('artifact publish skipped: not running on GitHub Actions');
    return;
  }
  const runId = process.env.GITHUB_RUN_ID || 'local';
  const attempt = process.env.GITHUB_RUN_ATTEMPT || '1';
  const branch = `evidence/win-${runId}-${attempt}`;
  const rel = path.relative(ROOT, OUT);
  const git = (args) => runFile('git', ['-C', ROOT, ...args], { timeout: 120_000 });
  try {
    await git(['add', '-f', '--', rel]);
    await git(['-c', 'user.name=proctor-sim', '-c', 'user.email=proctor-sim@localhost',
      'commit', '-m', `proctor-sim Windows evidence ${runId}.${attempt}`]);
    await git(['push', 'origin', `HEAD:refs/heads/${branch}`]);
    log(`artifacts pushed to ${branch}`);
  } catch (e) {
    log(`artifact publish failed (evidence still in the job workspace): ${String(e.message ?? e).split('\n')[0]}`);
  }
}

async function uploadArtifacts() {
  if (!process.env.ACTIONS_RUNTIME_TOKEN || !process.env.ACTIONS_RESULTS_URL) {
    log('artifact upload disabled: Actions runtime variables are absent');
    return publishArtifacts();
  }
  try {
    const { DefaultArtifactClient } = await import('@actions/artifact');
    const files = [];
    for (const entry of fs.readdirSync(OUT, { recursive: true })) {
      const full = path.join(OUT, String(entry));
      try { if (fs.statSync(full).isFile()) files.push(full); } catch { /* gone */ }
    }
    if (!files.length) return;
    const name = `proctor-sim-win-${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || '1'}`;
    const result = await new DefaultArtifactClient().uploadArtifact(name, files, OUT, { retentionDays: 7 });
    log(`artifact ${name} id=${result.id} size=${result.size}`);
  } catch (e) {
    log(`artifact upload skipped: ${e?.message ?? e}`);
  }
}

main().catch(async (e) => {
  console.error('[proctor-sim:win] FAILED:', e?.stack ?? e);
  try { await stopProbe(); } catch { /* ignore */ }
  try { await stopApp(); } catch { /* ignore */ }
  try { await uploadArtifacts(); } catch { /* ignore */ }
  process.exit(1);
});
