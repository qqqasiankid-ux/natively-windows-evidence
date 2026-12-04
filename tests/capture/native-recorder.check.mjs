// Native screen-recorder exclusion check (gate 3, macOS "OBS-class" path).
//
// desktopCapturer and getDisplayMedia are only two of three capture stacks a
// proctor can use. A native recorder (OBS Display Capture, QuickTime, a
// meeting app's own screen share) reads the display through AVFoundation /
// ScreenCaptureKit / the WindowServer instead. This harness asks two of those
// stacks — `ffmpeg -f avfoundation` (the same AVFoundation source OBS links)
// and Apple's `screencapture` (WindowServer) — to photograph the screen while
// a protected and a control window are up:
//   A protected on  -> control visible, protected absent in BOTH captures
//   B protection off-> protected visible in BOTH (proves A is not a blind file)
//   C re-protect    -> protected absent again
//
// macOS-only by design: it shells out to ffmpeg/screencapture. Windows has no
// equivalent CLI recorder in the image, and WDA_EXCLUDEFROMCAPTURE is already
// read back from Win32 in tests/capture/windows-affinity.check.mjs.
//
// Requires Screen Recording permission for the runner (and ffmpeg on PATH);
// skips instead of prompting. Run:
//   node scripts/run-electron-check.mjs tests/capture/native-recorder.check.mjs
//
// EXPECTED RESULT ON macOS 15+: FAIL for ffmpeg, PASS for screencapture.
// Measured on darwin 27.2.1: ffmpeg (AVFoundation / ScreenCaptureKit) captured
// the protected window at 99.4% in phases A and C while the WindowServer
// `screencapture` saw 0.3%. NSWindow.sharingType is honored by desktopCapturer,
// getDisplayMedia and WindowServer, but NOT by ScreenCaptureKit clients — which
// is what OBS Display Capture on macOS uses. A FAIL here is the finding, not a
// harness bug: macOS cannot hide an overlay from an SCK recorder through any
// public Electron API.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- pure helpers (platform + tool availability injected) ----

/** 'run' | 'skip:<reason>' — macOS + both tools present + a display. */
export function precheck(platform, hasFfmpeg, hasScreencapture) {
  if (platform !== 'darwin') return `skip:unsupported platform ${platform} (macOS-native recorders only)`;
  if (!hasFfmpeg) return 'skip:ffmpeg not on PATH';
  if (!hasScreencapture) return 'skip:screencapture not on PATH';
  return 'run';
}

/** A saturated random colour (never grey) so it cannot match ordinary desktop pixels. */
export function uniqueColour(rand = Math.random) {
  for (let i = 0; i < 1000; i++) {
    const c = [0, 1, 2].map(() => Math.floor(rand() * 256));
    if (Math.max(...c) - Math.min(...c) >= 150) return c;
  }
  return [255, 0, 170];
}

/** Channel order of a colour, so a colour-managed display's tint still matches. */
export function colourOrder(rgb) {
  return { max: rgb.indexOf(Math.max(...rgb)), min: rgb.indexOf(Math.min(...rgb)) };
}

/**
 * Fraction of `rect` (device pixels) whose pixels keep `rgb`'s channel ORDER
 * and stay saturated. Exactly what the desktopCapturer harness counts, so the
 * two harnesses agree on what "visible" means on a P3 panel.
 */
export function tintFraction(bgra, bitmapWidth, rect, rgb, minChroma = 40) {
  const order = colourOrder(rgb);
  const area = Math.max(1, rect.width * rect.height);
  const height = Math.floor(bgra.length / 4 / bitmapWidth);
  let n = 0;
  for (let y = Math.max(0, rect.y); y < Math.min(rect.y + rect.height, height); y++) {
    for (let x = Math.max(0, rect.x); x < Math.min(rect.x + rect.width, bitmapWidth); x++) {
      const i = (y * bitmapWidth + x) * 4;
      const r = bgra[i + 2], g = bgra[i + 1], b = bgra[i];
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
      if (hi - lo < minChroma) continue;
      const maxIdx = hi === r ? 0 : hi === g ? 1 : 2;
      const minIdx = lo === r ? 0 : lo === g ? 1 : 2;
      if (maxIdx === order.max && minIdx === order.min) n++;
    }
  }
  return n / area;
}

// The tint test alone can match wallpaper, so a window counts as captured only
// at solid coverage; the control window guards against a blind capture.
const VISIBLE = 0.4;
const HIDDEN = 0.15;

// ---- live part (Electron main process only) ----

const electron = await import('electron');
const api = electron.default ?? electron;
if (!api || typeof api === 'string' || !api.app) {
  console.error(
    'native-recorder: not running inside Electron. ' +
      'Run: node scripts/run-electron-check.mjs tests/capture/native-recorder.check.mjs',
  );
  process.exit(2);
}
const { app, BrowserWindow, screen } = api;

const hasTool = (cmd) => spawnSync(cmd, ['-version'], { stdio: 'ignore' }).status === 0 ||
  spawnSync('which', [cmd], { stdio: 'ignore' }).status === 0;
const decision = precheck(process.platform, hasTool('ffmpeg'), hasTool('screencapture'));
if (decision !== 'run') {
  console.log(`SKIPPED: ${decision.slice(5)}`);
  app.exit(0);
}

const WIN_W = 240;
const WIN_H = 160;
const SETTLE_MS = 1200;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'native-recorder-'));
const WATCHDOG_MS = 90_000;
setTimeout(() => { console.log('INCONCLUSIVE: watchdog'); app.exit(2); }, WATCHDOG_MS).unref();

function finish(code, line) {
  console.log(line);
  process.exitCode = code;
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  app.exit(code);
}

async function makeWindow(rgb, x, y, protect) {
  const win = new BrowserWindow({
    x, y, width: WIN_W, height: WIN_H,
    show: false, frame: false, resizable: false, movable: false, hasShadow: false,
    focusable: false, skipTaskbar: true, alwaysOnTop: true,
    backgroundColor: `rgb(${rgb.join(',')})`,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  if (protect) win.setContentProtection(true); // product order: protect, then show
  await win.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(`<!doctype html><body style="margin:0;background:rgb(${rgb.join(',')})"></body>`),
  );
  win.showInactive();
  return win;
}

/** One full-display still from a named stack -> { bgra, width }. */
async function grab(kind) {
  const out = path.join(tmp, `${kind}-${Date.now()}.png`);
  if (kind === 'ffmpeg') {
    await new Promise((resolve, reject) => {
      const p = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'avfoundation', '-i', 'Capture screen 0',
        '-frames:v', '1', '-y', out,
      ]);
      const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('ffmpeg timed out')); }, 20_000);
      p.on('error', reject);
      p.on('exit', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)); });
    });
  } else {
    const res = spawnSync('screencapture', ['-x', out], { timeout: 20_000 });
    if (res.status !== 0) throw new Error(`screencapture exited ${res.status}`);
  }
  const img = api.nativeImage.createFromPath(out);
  if (img.isEmpty()) throw new Error(`${kind} produced an unreadable image`);
  return { bgra: img.toBitmap(), width: img.getSize().width };
}

async function run() {
  await app.whenReady();
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  if (wa.width < 2 * WIN_W + 120 || wa.height < WIN_H + 120) return finish(2, 'INCONCLUSIVE: primary work area too small');
  const scale = display.scaleFactor || 1;

  const protectedRgb = uniqueColour();
  let controlRgb = uniqueColour();
  while (colourOrder(controlRgb).max === colourOrder(protectedRgb).max) controlRgb = uniqueColour();

  const protectedWin = await makeWindow(protectedRgb, wa.x + 40, wa.y + 60, true);
  const controlWin = await makeWindow(controlRgb, wa.x + 40 + WIN_W + 40, wa.y + 60, false);
  const rectOf = (win) => {
    const b = win.getBounds();
    return {
      x: Math.round((b.x - display.bounds.x) * scale),
      y: Math.round((b.y - display.bounds.y) * scale),
      width: Math.round(b.width * scale),
      height: Math.round(b.height * scale),
    };
  };
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const seen = async () => {
    await sleep(SETTLE_MS);
    const out = {};
    for (const kind of ['ffmpeg', 'screencapture']) {
      const shot = await grab(kind);
      out[kind] = {
        prot: tintFraction(shot.bgra, shot.width, rectOf(protectedWin), protectedRgb),
        ctrl: tintFraction(shot.bgra, shot.width, rectOf(controlWin), controlRgb),
      };
    }
    return out;
  };
  const fail = [];
  const line = (phase, r) =>
    `${phase} ffmpeg: protected=${pct(r.ffmpeg.prot)} control=${pct(r.ffmpeg.ctrl)} · ` +
    `screencapture: protected=${pct(r.screencapture.prot)} control=${pct(r.screencapture.ctrl)}`;

  try {
    const a = await seen();
    console.log(line('A protected on ', a));
    if (a.ffmpeg.ctrl < VISIBLE || a.screencapture.ctrl < VISIBLE) {
      return finish(2, 'INCONCLUSIVE: control window not visible to a native recorder (permission denied / blind capture)');
    }
    if (a.ffmpeg.prot > HIDDEN) fail.push(`A: ffmpeg captured the protected window (${pct(a.ffmpeg.prot)})`);
    if (a.screencapture.prot > HIDDEN) fail.push(`A: screencapture captured it (${pct(a.screencapture.prot)})`);

    protectedWin.setContentProtection(false);
    protectedWin.hide();
    protectedWin.showInactive();
    const b = await seen();
    console.log(line('B protection off', b));
    if (b.ffmpeg.prot < VISIBLE || b.screencapture.prot < VISIBLE) {
      return finish(fail.length ? 1 : 2, `INCONCLUSIVE: protection lifted but a native recorder still missed it ` +
        `(ffmpeg ${pct(b.ffmpeg.prot)}, screencapture ${pct(b.screencapture.prot)}) — A proves nothing`);
    }

    protectedWin.setContentProtection(true);
    protectedWin.hide();
    protectedWin.showInactive();
    const c = await seen();
    console.log(line('C re-protect    ', c));
    if (c.ffmpeg.prot > HIDDEN) fail.push(`C: ffmpeg captured it after hide/show (${pct(c.ffmpeg.prot)})`);
    if (c.screencapture.prot > HIDDEN) fail.push(`C: screencapture captured it after hide/show (${pct(c.screencapture.prot)})`);
  } finally {
    for (const w of [protectedWin, controlWin]) if (!w.isDestroyed()) w.destroy();
  }
  if (fail.length) return finish(1, `FAIL: ${fail.join('; ')}`);
  finish(0, `PASS: native recorders (ffmpeg AVFoundation, WindowServer screencapture) skipped the protected window on ` +
    `darwin ${process.getSystemVersion?.() ?? os.release()}`);
}

// NOT awaited: a top-level await in an ESM main script delays Electron's
// 'ready' event, and run() waits for it — a deadlock. Same pattern as
// capture-exclusion.check.mjs.
run().catch((err) => finish(2, `INCONCLUSIVE: ${err?.stack ?? err}`));
