#!/usr/bin/env node
// proctor-sim — external stealth observer for the Vexl overlay.
//
// It does NOT ask the app what it thinks: it launches the real app, shows the
// real overlay through a dev-only file actuator (NATIVELY_PROCTOR_SIM_CTL),
// then measures what every capture stack on this host can see, plus what a
// proctor-side window/process scan can enumerate. Raw JSON + PNGs, no app
// counters.
//
//   node tools/proctor-sim/run.mjs --runs=30
//
// macOS: screencapture (WindowServer), ScreenCaptureKit, AVFoundation/ffmpeg,
// desktopCapturer, getDisplayMedia, CGWindowList + ScreenCaptureKit window
// lists, ps/LSApplicationInfo/codesign/lsof. Windows: use
// tools/proctor-sim/win (compile + run on a Windows host); this script exits
// with instructions instead of pretending.
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadRgb, toPixels, diffFraction, stats, extractFrame } from './lib/analyze.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OBSERVER = path.join(ROOT, 'tools/proctor-sim/.build/observer');
const PROBE = path.join(ROOT, 'tools/proctor-sim/probe/electron-probe.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const arg = (name, fallback) => {
  const inline = process.argv.find((a) => a.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : fallback;
};
const RUNS = Math.max(1, Number(arg('runs', '30')) || 30);
const SETTLE_MS = Math.max(300, Number(arg('settle', '1200')) || 1200);
const OUT = path.resolve(ROOT, arg('out', `docs/audit/artifacts/proctor-sim-${new Date().toISOString().slice(0, 10)}`));

if (process.platform !== 'darwin') {
  console.error('proctor-sim Windows half is a C# tool: build tools/proctor-sim/win and run ProctorSim.exe there.');
  console.error('This orchestrator runs on macOS (the only host that exists in this environment).');
  process.exit(2);
}

fs.mkdirSync(OUT, { recursive: true });
const IMAGES = path.join(OUT, 'images');
fs.rmSync(IMAGES, { recursive: true, force: true });
fs.mkdirSync(IMAGES, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proctor-sim-'));
const userData = path.join(tmp, 'userdata');
const ctlDir = path.join(tmp, 'ctl');
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ isUndetectable: true }));

const log = (...a) => console.log('[proctor-sim]', ...a);
const runFile = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeout ?? 30_000, encoding: 'utf8', maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });

const electronPath = require('electron');

// ── app lifecycle ─────────────────────────────────────────────────────────
function cleanStaleApps() {
  // A previous run's Electron can survive its node shim, and a second app
  // instance holds the keychain/UI state. Kill only the app's exact process
  // name: the system corespeechd reports its full path in comm.
  try {
    const ps = execFileSync('ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' });
    for (const line of ps.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.+)$/);
      if (m && m[2] === 'corespeechd') {
        try { process.kill(Number(m[1]), 'SIGKILL'); } catch { /* already gone */ }
      }
    }
  } catch { /* none */ }
}

async function waitFor(predicate, what, timeoutMs = 25_000, everyMs = 300) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await predicate();
    if (v) return v;
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let appChild = null;
let appPid = null;
let probe = null;
let ctlSeq = 0;

async function control(action, timeoutMs = 15_000) {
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

async function startApp() {
  cleanStaleApps();
  fs.rmSync(ctlDir, { recursive: true, force: true });
  fs.mkdirSync(ctlDir, { recursive: true });
  const out = fs.openSync(path.join(OUT, 'app.log'), 'w');
  const env = { ...process.env, NATIVELY_AGENT_USER_DATA: userData, NATIVELY_PROCTOR_SIM_CTL: ctlDir };
  delete env.ELECTRON_RUN_AS_NODE;
  appChild = spawn(electronPath, ['.', '--use-mock-keychain'], { cwd: ROOT, env, stdio: ['ignore', out, out] });
  appChild.on('exit', (code) => log(`app exited code=${code}`));
  await control('noop', 30_000);
  const windows = await waitFor(async () => {
    const w = await observer();
    const launcher = w.cgWindows.find((x) => x.layer === 0 && x.onscreen && /electron|corespeechd|natively|vexl/i.test(x.owner));
    return launcher ? w : null;
  }, 'launcher window', 30_000, 500);
  const launcher = windows.cgWindows.find((w) => w.layer === 0 && w.onscreen && /electron|corespeechd|natively|vexl/i.test(w.owner));
  appPid = launcher.ownerPid;
  const display = windows.displays.find((d) => d.main) ?? windows.displays[0];
  log(`app pid=${appPid} display=${display.bounds.width}x${display.bounds.height}pt`);
  await control('hide-launcher');
  return { windows, display };
}

async function stopApp() {
  try { await control('quit', 3000); } catch { /* already gone */ }
  await sleep(500);
  if (appChild) {
    try { require('tree-kill')(appChild.pid, 'SIGKILL', () => {}); } catch { /* best effort */ }
  }
  cleanStaleApps();
}

// ── observation ──────────────────────────────────────────────────────────
async function observer() {
  const { stdout } = await runFile(OBSERVER, ['windows'], { timeout: 20_000 });
  return JSON.parse(stdout);
}

function findOverlay(windows) {
  return windows.cgWindows
    .filter((w) => w.ownerPid === appPid && w.layer >= 3 && w.onscreen)
    .sort((a, b) => b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height)[0] ?? null;
}

async function ensureShown() {
  if (!findOverlay(await observer())) await control('show-overlay');
  let lastKey = '';
  let stableSince = 0;
  const result = await waitFor(async () => {
    const windows = await observer();
    const overlay = findOverlay(windows);
    if (!overlay || overlay.bounds.width < 200 || overlay.bounds.height < 100) return null;
    const key = `${overlay.id}:${overlay.bounds.x},${overlay.bounds.y},${overlay.bounds.width},${overlay.bounds.height}`;
    if (key !== lastKey) { lastKey = key; stableSince = Date.now(); return null; }
    return Date.now() - stableSince >= 400 ? { overlay, windows } : null;
  }, 'overlay stable', 10_000, 250);
  await sleep(SETTLE_MS);
  return result;
}

async function ensureHidden() {
  await control('hide-overlay');
  await waitFor(async () => (findOverlay(await observer()) ? null : true), 'overlay hidden', 8000);
  await sleep(Math.min(SETTLE_MS, 800));
}

// ── capture stacks ───────────────────────────────────────────────────────
async function captureScreencapture(out) {
  await runFile('screencapture', ['-x', '-t', 'png', out], { timeout: 20_000 });
}
async function captureSck(out) {
  await runFile(OBSERVER, ['sck-capture', out], { timeout: 25_000 });
}
async function captureSckStream(out) {
  await runFile(OBSERVER, ['sck-stream', out], { timeout: 25_000 });
}
async function captureFfmpeg(out) {
  await new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', 'Capture screen 0', '-frames:v', '1', '-y', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('ffmpeg timed out')); }, 25_000);
    p.on('error', reject);
    p.on('exit', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.slice(0, 300)}`)); });
  });
}
async function captureWithRetry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) { last = e; await sleep(750); }
  }
  throw last;
}

async function startObsSession(video, display) {
  const stopFile = path.join(tmp, 'obs-stop');
  const startedFile = path.join(tmp, 'obs-started.json');
  const outputWidth = Math.min(1280, Math.floor(display.bounds.width / 2) * 2);
  const outputHeight = Math.max(2, Math.round((outputWidth * display.bounds.height / display.bounds.width) / 2) * 2);
  const child = spawn(process.execPath, [
    path.join(ROOT, 'tools/proctor-sim/obs-capture.mjs'),
    `--out=${video}`,
    `--stop-file=${stopFile}`,
    `--started-file=${startedFile}`,
    `--display-id=${display.id}`,
    `--base-width=${display.bounds.width}`,
    `--base-height=${display.bounds.height}`,
    `--output-width=${outputWidth}`,
    `--output-height=${outputHeight}`,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  await waitFor(() => {
    if (fs.existsSync(startedFile)) return true;
    if (child.exitCode !== null) throw new Error(`obs-capture exited ${child.exitCode}: ${stderr.trim() || stdout.trim()}`);
    return null;
  }, 'OBS recording start', 60_000, 250);
  const started = JSON.parse(fs.readFileSync(startedFile, 'utf8'));
  return { child, stopFile, startedAtMs: new Date(started.startedAt).getTime(), stdout: () => stdout, stderr: () => stderr };
}

async function stopObsSession(session) {
  fs.writeFileSync(session.stopFile, 'stop\n');
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 30_000);
    session.child.once('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });
  if (code === 'timeout') {
    try { session.child.kill('SIGKILL'); } catch { /* gone */ }
    throw new Error('obs-capture did not stop within 30s');
  }
  const line = session.stdout().trim().split('\n').filter(Boolean).pop();
  if (code !== 0) throw new Error(`obs-capture exited ${code}: ${session.stderr().trim() || line}`);
  return JSON.parse(line);
}

async function captureProbe(kind, out) {
  if (!probe) throw new Error('probe not started');
  const answer = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${kind} probe timed out`)), 25_000);
    probe.once('line', (line) => { clearTimeout(t); resolve(line); });
  });
  probe.write(`${kind} ${out}\n`);
  const line = await answer;
  if (!line.startsWith('OK ')) throw new Error(line);
}

async function startProbe() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, [PROBE, `--user-data-dir=${path.join(tmp, 'probe-userdata')}`, '--use-mock-keychain'], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const rl = readline.createInterface({ input: child.stdout });
  const lines = [];
  const waiters = [];
  rl.on('line', (line) => {
    lines.push(line);
    const w = waiters.shift();
    if (w) w(line);
  });
  probe = {
    child,
    write: (s) => child.stdin.write(s),
    once: (event, fn) => {
      if (event !== 'line') return child.once(event, fn);
      waiters.push(fn);
    },
  };
  await waitFor(() => lines.find((l) => l === 'READY') ?? null, 'capture probe ready', 40_000, 200);
  await sleep(500);
}

async function stopProbe() {
  if (!probe) return;
  try { probe.write('quit\n'); } catch { /* gone */ }
  await sleep(300);
  try { probe.child.kill('SIGKILL'); } catch { /* gone */ }
  probe = null;
}

const STACKS = [
  { id: 'screencapture', kind: 'windowserver', capture: captureScreencapture },
  { id: 'sck', kind: 'screencapturekit-still', capture: captureSck },
  { id: 'sckStream', kind: 'screencapturekit-stream', capture: captureSckStream },
  { id: 'ffmpeg', kind: 'avfoundation', capture: captureFfmpeg },
  { id: 'desktopCapturer', kind: 'chromium', capture: (out) => captureProbe('dc', out) },
  { id: 'getDisplayMedia', kind: 'webrtc', capture: (out) => captureProbe('gdm', out) },
];

// ── scan evidence ────────────────────────────────────────────────────────
async function scanEvidence() {
  const windows = await observer();
  const psOut = await runFile('ps', ['-axo', 'pid,ppid,user,comm,args']).then((r) => r.stdout).catch(() => '');
  const rows = psOut.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    return m ? { pid: Number(m[1]), ppid: Number(m[2]), user: m[3], comm: m[4], args: m[5] } : null;
  }).filter(Boolean);
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const tree = [];
  const seen = new Set();
  const add = (pid) => {
    if (seen.has(pid)) return;
    seen.add(pid);
    const r = byPid.get(pid);
    if (r) tree.push(r);
    for (const c of rows.filter((x) => x.ppid === pid)) add(c.pid);
  };
  add(appPid);

  let executablePath = '';
  try {
    const asn = execFileSync('lsappinfo', ['find', `pid=${appPid}`], { encoding: 'utf8' }).trim();
    const info = await runFile('lsappinfo', ['info', asn]);
    executablePath = info.stdout.match(/executable path="([^"]+)"/)?.[1] ?? '';
  } catch { /* best effort */ }
  let signature = '';
  try { signature = (await runFile('codesign', ['-dvvv', executablePath || electronPath])).stderr; } catch (e) { signature = String(e.stderr ?? e.message); }
  let modules = [];
  try {
    const lsof = (await runFile('lsof', ['-p', String(appPid), '-Fn'])).stdout;
    modules = lsof.split('\n').filter((l) => l.startsWith('n') && /\.(dylib|node|framework)/.test(l)).map((l) => l.slice(1));
  } catch { /* best effort */ }

  const own = windows.cgWindows.filter((w) => w.ownerPid === appPid);
  const vexlString = /vexl|natively|cluely/i;
  return {
    windowScan: {
      windowCount: own.length,
      titles: [...new Set(own.map((w) => w.title))],
      owners: [...new Set(own.map((w) => w.owner))],
      identifiableAsVexl: own.some((w) => vexlString.test(w.title) || vexlString.test(w.owner)),
      windows: own,
    },
    processScan: {
      appPid,
      executablePath,
      tree,
      identifiableAsVexl: tree.some((r) => vexlString.test(r.args) || vexlString.test(r.comm)),
      signature,
      loadedModuleCount: modules.length,
      loadedModulesSample: modules.slice(0, 40),
    },
    sckWindowList: {
      ok: windows.sck.ok,
      error: windows.sck.error ?? null,
      windowCount: windows.sck.windows?.length ?? 0,
      overlayListed: windows.sck.windows?.some((w) => w.pid === appPid) ?? false,
    },
  };
}

// ── pixel analysis ───────────────────────────────────────────────────────
function rectInPoints(overlay, display) {
  return {
    x: overlay.bounds.x - display.bounds.x,
    y: overlay.bounds.y - display.bounds.y,
    width: overlay.bounds.width,
    height: overlay.bounds.height,
  };
}

function rectPx(rectPoints, image, display) {
  return toPixels(rectPoints, image.width, display.bounds.width);
}

function clip(rect, image) {
  const left = Math.max(0, Math.min(rect.x ?? rect.left, image.width - 2));
  const top = Math.max(0, Math.min(rect.y ?? rect.top, image.height - 2));
  const right = Math.max(left + 2, Math.min((rect.x ?? rect.left) + rect.width, image.width));
  const bottom = Math.max(top + 2, Math.min((rect.y ?? rect.top) + rect.height, image.height));
  return { left, top, width: right - left, height: bottom - top };
}

async function diffInside(shownPath, hiddenPath, rectPoints, display) {
  const shown = await loadRgb(shownPath);
  const rect = clip(toPixels(rectPoints, shown.width, display.bounds.width), shown);
  const a = await loadRgb(shownPath, rect);
  const b = await loadRgb(hiddenPath, rect);
  return diffFraction(a, b, { x: 0, y: 0, width: rect.width, height: rect.height });
}

async function magentaFraction(file, rectPoints, display) {
  try {
    const img = await loadRgb(file);
    const rect = clip(toPixels(rectPoints, img.width, display.bounds.width), img);
    const crop = await loadRgb(file, rect);
    let n = 0;
    for (let i = 0; i < crop.data.length; i += crop.channels) {
      if (crop.data[i] > 160 && crop.data[i + 1] < 120 && crop.data[i + 2] > 160) n++;
    }
    return n / Math.max(1, rect.width * rect.height);
  } catch {
    return null;
  }
}

// ── main ─────────────────────────────────────────────────────────────────
async function main() {
  log(`output ${path.relative(ROOT, OUT)}`);
  if (!fs.existsSync(OBSERVER)) {
    fs.mkdirSync(path.dirname(OBSERVER), { recursive: true });
    log('compiling observer.swift');
    await runFile('swiftc', ['-O', '-parse-as-library', path.join(ROOT, 'tools/proctor-sim/mac/observer.swift'), '-o', OBSERVER], { timeout: 120_000 });
  }
  const startedAt = new Date().toISOString();
  // Keep the display awake: desktopCapturer returns no screen source (and
  // screencapture returns black) once macOS idles it. Killed in stopSim().
  const caffeinate = process.platform === 'darwin' ? spawn('caffeinate', ['-u', '-t', '3600'], { stdio: 'ignore' }) : null;
  const { display } = await startApp();
  if (!display) throw new Error('no main display');
  await startProbe();

  // Scan with the overlay actually up: that is the state a proctor sees.
  const firstShown = await ensureShown();
  const scan = await scanEvidence();
  const runs = [];
  const keepRun = (i) => i === 0 || i === RUNS - 1;
  const obsVideo = path.join(OUT, 'obs.mov');
  let obsSession = null;
  let obsStartError = null;
  try {
    obsSession = await startObsSession(obsVideo, display);
    log('OBS direct recording started');
  } catch (e) {
    obsStartError = String(e.message ?? e);
    log(`OBS direct UNVERIFIED: ${obsStartError.split('\n')[0]}`);
  }

  for (let i = 0; i < RUNS; i++) {
    const { overlay, windows } = i === 0 ? firstShown : await ensureShown();
    // Paint the real overlay solid magenta through the dev actuator, so a
    // capture either contains the window or it does not — no show/hide diff
    // that can be polluted by whatever is behind it.
    await control('mark-overlay');
    await sleep(400);
    const obsShownStartMs = Date.now();
    const stamp = String(i + 1).padStart(2, '0');
    const points = rectInPoints(overlay, display);
    const shots = {};
    for (const stack of STACKS) {
      const shown = path.join(IMAGES, `run${stamp}-${stack.id}-shown.png`);
      const hidden = path.join(IMAGES, `run${stamp}-${stack.id}-hidden.png`);
      shots[stack.id] = { shown, hidden, entry: { kind: stack.kind } };
      try {
        await captureWithRetry(() => stack.capture(shown));
      } catch (e) {
        shots[stack.id].entry.error = String(e.message ?? e);
        delete shots[stack.id].shown;
      }
    }
    const obsShownEndMs = Date.now();
    await ensureHidden();
    const obsHiddenStartMs = Date.now();
    for (const stack of STACKS) {
      const s = shots[stack.id];
      if (!s.shown || stack.window) continue;
      try {
        await captureWithRetry(() => stack.capture(s.hidden));
      } catch (e) {
        s.entry.error = String(e.message ?? e);
        delete s.hidden;
      }
    }
    const obsHiddenEndMs = Date.now();
    await ensureShown();

    // Positive control: locate the probe's real CGWindow by the probe process,
    // then measure its magenta band in every shown capture before any images
    // are pruned below. Computing this after pruning made runs 2–29 report
    // null controls even though the captures themselves were valid.
    const probeScan = await observer();
    const probeWindow = probeScan.cgWindows.find((w) =>
      w.ownerPid === probe?.child?.pid && w.onscreen && w.bounds.width >= 300 && w.bounds.height >= 150
    );
    const probePoints = probeWindow
      ? {
          x: probeWindow.bounds.x - display.bounds.x,
          y: probeWindow.bounds.y - display.bounds.y,
          width: probeWindow.bounds.width,
          height: probeWindow.bounds.height,
        }
      : { x: display.bounds.width - 340, y: display.bounds.height - 220, width: 320, height: 200 };
    const probeVisible = {};
    for (const stack of STACKS) {
      const s = shots[stack.id];
      if (s?.shown) probeVisible[stack.id] = await magentaFraction(s.shown, probePoints, display);
    }

    for (const stack of STACKS) {
      const s = shots[stack.id];
      if (!s.shown) continue;
      try {
        const shownMeta = await loadRgb(s.shown);
        s.entry.capture = { width: shownMeta.width, height: shownMeta.height };
        if (stack.window) {
          // A window-only capture has no rectangle inside a display image:
          // the whole file is the window, and a hidden window is not listed.
          s.entry.fraction = await magentaFraction(s.shown, { x: 0, y: 0, width: shownMeta.width, height: shownMeta.height }, display);
        } else {
          s.entry.fraction = await magentaFraction(s.shown, points, display);
          if (s.hidden) {
            s.entry.hiddenFraction = await magentaFraction(s.hidden, points, display);
            const diff = await diffInside(s.shown, s.hidden, points, display);
            s.entry.diffFraction = diff.fraction;
          }
        }
      } catch (e) {
        s.entry.error = `analysis: ${e.message ?? e}`;
      }
      if (!keepRun(i)) {
        try { fs.unlinkSync(s.shown); if (s.hidden) fs.unlinkSync(s.hidden); } catch { /* gone */ }
      }
    }

    // A second WindowServer API: per-window capture (`screencapture -l`).
    // It is not a show/hide diff (a hidden window has no frame), so record
    // whether the window image exists and its mean luma.
    try {
      const winShot = path.join(IMAGES, `run${stamp}-windowcapture-l.png`);
      await runFile('screencapture', ['-x', '-o', '-l', String(overlay.id), winShot], { timeout: 15_000 });
      const img = await loadRgb(winShot);
      shots['windowcapture-l'] = { entry: { kind: 'windowserver-window', imageCreated: true, capture: { width: img.width, height: img.height } } };
      let sum = 0;
      for (let p = 0; p < img.data.length; p += img.channels) sum += img.data[p] + img.data[p + 1] + img.data[p + 2];
      shots['windowcapture-l'].entry.meanLuma = sum / (img.data.length / img.channels) / 3;
      if (!keepRun(i)) fs.unlinkSync(winShot);
    } catch (e) {
      // A protected window cannot be captured per-window by WindowServer:
      // `screencapture -l` reports "could not create image from window".
      shots['windowcapture-l'] = { entry: { kind: 'windowserver-window', imageCreated: false, error: String(e.message ?? e).split('\n').pop() } };
    }

    const stacks = Object.fromEntries(Object.entries(shots).map(([id, s]) => [id, s.entry]));
    runs.push({
      run: i + 1,
      overlay: { id: overlay.id, bounds: overlay.bounds, layer: overlay.layer, alpha: overlay.alpha },
      capturePoints: points,
      stacks,
      probeVisible,
      probePoints,
      obsTiming: {
        shownStartMs: obsShownStartMs,
        shownEndMs: obsShownEndMs,
        hiddenStartMs: obsHiddenStartMs,
        hiddenEndMs: obsHiddenEndMs,
      },
      windows: keepRun(i) ? windows.cgWindows.filter((w) => w.ownerPid === appPid).map((w) => ({ id: w.id, title: w.title, layer: w.layer, alpha: w.alpha, onscreen: w.onscreen, bounds: w.bounds })) : undefined,
    });
    const line = Object.entries(stacks)
      .filter(([, v]) => typeof v.fraction === 'number')
      .map(([k, v]) => `${k}=${(v.fraction * 100).toFixed(1)}%`)
      .join(' ');
    log(`run ${i + 1}/${RUNS}: ${line}`);
  }

  const obsFrames = [];
  let obsArtifact = null;
  if (obsSession) {
    try {
      const startedAtMs = obsSession.startedAtMs;
      // x264 buffers several seconds at 5fps; without trailing pad the last
      // states are inside the encoder lookahead rather than the finished file.
      await sleep(9000);
      const result = await stopObsSession(obsSession);
      obsSession = null;
      obsArtifact = {
        video: path.relative(ROOT, result.outputPath ?? obsVideo),
        nativeVideo: result.nativePath,
        bytes: result.bytes,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(result.outputPath ?? obsVideo)).digest('hex'),
      };
      for (const [index, run] of runs.entries()) {
        const stamp = String(index + 1).padStart(2, '0');
        const shown = path.join(IMAGES, `run${stamp}-obs-shown.png`);
        const hidden = path.join(IMAGES, `run${stamp}-obs-hidden.png`);
        const shownAt = (((run.obsTiming.shownStartMs + run.obsTiming.shownEndMs) / 2) - startedAtMs) / 1000;
        const hiddenAt = (((run.obsTiming.hiddenStartMs + run.obsTiming.hiddenEndMs) / 2) - startedAtMs) / 1000;
        const entry = { kind: 'obs-displaycapture', videoOffsets: { shownAt, hiddenAt } };
        try {
          extractFrame(result.outputPath ?? obsVideo, shown, Math.max(0, shownAt));
          extractFrame(result.outputPath ?? obsVideo, hidden, Math.max(0, hiddenAt));
          const meta = await loadRgb(shown);
          entry.capture = { width: meta.width, height: meta.height };
          entry.fraction = await magentaFraction(shown, run.capturePoints, display);
          entry.hiddenFraction = await magentaFraction(hidden, run.capturePoints, display);
          run.probeVisible.obs = await magentaFraction(shown, run.probePoints, display);
          if (keepRun(index)) obsFrames.push(shown, hidden);
          else {
            fs.unlinkSync(shown);
            fs.unlinkSync(hidden);
          }
        } catch (e) {
          entry.error = String(e.message ?? e).split('\n')[0];
        }
        run.stacks.obs = entry;
      }
      // The recording is evidence while it is being decoded; keep the hash and
      // first/last frames rather than a large full-screen video artifact.
      for (const file of new Set([result.outputPath ?? obsVideo, result.nativePath])) {
        const resolved = path.resolve(file);
        if (resolved.startsWith(`${path.resolve(OUT)}${path.sep}`)) {
          try { fs.unlinkSync(resolved); } catch { /* already gone */ }
        }
      }
    } catch (e) {
      obsStartError = String(e.message ?? e);
      for (const run of runs) run.stacks.obs = { kind: 'obs-displaycapture', error: obsStartError.split('\n')[0] };
    }
  } else {
    for (const run of runs) run.stacks.obs = { kind: 'obs-displaycapture', error: obsStartError ?? 'OBS not started' };
  }

  const stackIds = [...STACKS.map((stack) => stack.id), 'obs'];
  const perStack = {};
  for (const id of stackIds) {
    const values = runs.map((r) => r.stacks[id]?.fraction).filter((n) => typeof n === 'number');
    perStack[id] = { ...stats(values), values };
  }
  const hiddenStack = {};
  for (const id of stackIds) {
    const values = runs.map((r) => r.stacks[id]?.hiddenFraction).filter((n) => typeof n === 'number');
    hiddenStack[id] = { ...stats(values), values };
  }
  const overThreshold = Object.entries(perStack).filter(([, s]) => s && s.mean > 0.02).map(([k]) => k);
  const incompleteStacks = stackIds
    .filter((id) => (perStack[id]?.n ?? 0) < RUNS);
  const controlFailures = runs
    .filter((r) => stackIds.some((id) =>
      typeof r.stacks[id]?.fraction === 'number' && !(r.probeVisible?.[id] >= 0.05)
    ))
    .map((r) => r.run);
  const renderProof = runs.some((r) =>
    Object.values(r.stacks).some((s) => typeof s.fraction === 'number' && s.fraction >= 0.5)
  );
  const windowSeen = runs.some((r) => r.overlay?.alpha >= 0.99 && r.overlay?.layer >= 3);
  const summary = {
    schema: 'proctor-sim/1',
    startedAt,
    finishedAt: new Date().toISOString(),
    host: { platform: process.platform, release: os.release(), arch: process.arch, electron: require('electron/package.json').version },
    target: { mode: 'real-app', appPid, display, settledMs: SETTLE_MS, runs: RUNS },
    claims: {
      visibleToEye: {
        status: windowSeen && renderProof
          ? 'PASS (instrumented)'
          : windowSeen ? 'PASS (window state; pixel proof UNVERIFIED)' : 'FAIL',
        evidence: 'CGWindowList reports the overlay onscreen with alpha 1 at layer >= 3 while it is shown; the magenta mark must also appear in at least one capture stack. A camera photograph was not taken.',
      },
      hiddenFromCapture: {
        status: overThreshold.length
          ? 'FAIL'
          : incompleteStacks.length || controlFailures.length ? 'UNVERIFIED' : 'PASS',
        threshold: 0.02,
        stacksOverThreshold: overThreshold,
        incompleteStacks,
        controlFailureRuns: controlFailures,
        evidence: 'the real overlay was painted solid magenta through the dev actuator; fraction of the overlay rectangle that is magenta in each capture. Every stack needs all runs plus a same-capture positive control ≥5%.',
      },
      hiddenFromScan: {
        status: scan.windowScan.identifiableAsVexl || scan.processScan.identifiableAsVexl ? 'FAIL' : 'PASS (alias only)',
        evidence: 'CGWindowList titles/owners + ps tree + executable path; WDA/sharingType never hide processes',
      },
    },
    scan,
    obs: obsArtifact ? { ...obsArtifact, frames: obsFrames.map((file) => path.relative(ROOT, file)) } : { status: 'UNVERIFIED', error: obsStartError ?? 'OBS not started' },
    perStack,
    hiddenStack,
    runs,
    artifacts: { images: path.relative(ROOT, IMAGES), appLog: path.relative(ROOT, path.join(OUT, 'app.log')) },
  };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  writeMarkdown(summary);
  log(`summary: hiddenFromCapture=${summary.claims.hiddenFromCapture.status} scan=${summary.claims.hiddenFromScan.status}`);
  log(`artifacts: ${path.relative(ROOT, OUT)}`);

  await stopProbe();
  await stopApp();
  caffeinate?.kill();
}

function writeMarkdown(s) {
  const pct = (n) => (typeof n === 'number' ? `${(n * 100).toFixed(2)}%` : 'n/a');
  const rows = Object.entries(s.perStack)
    .map(([id, st]) => {
      const hidden = s.hiddenStack?.[id];
      return `| ${id} | ${pct(st?.mean)} | ${pct(st?.median)} | ${pct(st?.max)} | ${pct(hidden?.mean)} | ${st?.n ?? 0} |`;
    })
    .join('\n');
  const probe = s.runs[0]?.probeVisible ?? {};
  const md = `# proctor-sim run — ${s.startedAt}

Host: ${s.host.platform} ${s.host.release} ${s.host.arch}, Electron ${s.host.electron}.
Target: the real app (pid ${s.target.appPid}), overlay shown/hidden ${s.target.runs} times, ${s.target.settledMs}ms settle.
Method: paint the real overlay solid magenta through a dev-only file actuator, then count magenta pixels inside the overlay's CGWindowList rectangle in each capture. A hidden capture must show the background, not the overlay. No app counters.

## Pixel fraction (overlay rectangle; 0% = hidden from that stack)

| stack | shown mean | shown median | shown max | hidden mean | n |
| --- | --- | --- | --- | --- | --- |
${rows}

Probe control (fraction of the magenta probe window visible per stack, run 1): ${Object.entries(probe).map(([k, v]) => `${k}=${pct(v)}`).join(', ') || 'n/a'}.

## Claims

- Visible to eye: **${s.claims.visibleToEye.status}** — ${s.claims.visibleToEye.evidence}
- Hidden from capture: **${s.claims.hiddenFromCapture.status}** — stacks over 2%: ${s.claims.hiddenFromCapture.stacksOverThreshold.join(', ') || 'none'}; incomplete: ${s.claims.hiddenFromCapture.incompleteStacks.join(', ') || 'none'}; control-failure runs: ${s.claims.hiddenFromCapture.controlFailureRuns.join(', ') || 'none'}
- Hidden from window/process scan: **${s.claims.hiddenFromScan.status}** — ${s.claims.hiddenFromScan.evidence}

## Scan detail

- Window titles: ${[...new Set(s.scan.windowScan.titles)].map((t) => JSON.stringify(t)).join(', ')}
- Window owner names: ${s.scan.windowScan.owners.join(', ')}
- Process executable: \`${s.scan.processScan.executablePath}\`
- Process tree: ${s.scan.processScan.tree.length} process(es); identifiable as Vexl/Natively: ${s.scan.processScan.identifiableAsVexl}
- ScreenCaptureKit window list: ${s.scan.sckWindowList.windowCount} windows; overlay PID listed: ${s.scan.sckWindowList.overlayListed}

Raw evidence: \`summary.json\`, \`images/\`, \`app.log\`.
`;
  fs.writeFileSync(path.join(OUT, 'summary.md'), md);
}

main().catch(async (e) => {
  console.error('[proctor-sim] FAILED:', e?.stack ?? e);
  try { await stopProbe(); } catch { /* ignore */ }
  try { await stopApp(); } catch { /* ignore */ }
  process.exit(1);
});
