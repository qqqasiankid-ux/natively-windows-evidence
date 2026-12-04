// Live capture-exclusion check for Electron's DOCUMENTED API only:
//   win.setContentProtection(true)  ->  SetWindowDisplayAffinity (Windows) /
//   NSWindow.sharingType = NSWindowSharingNone (macOS).
//
// Creates two solid-colour windows with unique random colours: a CONTROL
// (unprotected) and a PROTECTED one (protection applied BEFORE first show, the
// order the product uses). It captures the primary display with
// desktopCapturer and counts pixels of each colour.
//   A. protected colour absent, control colour present       -> PASS
//   B. protection switched OFF: protected colour now present -> proves A was the
//      API and not a blind capture (also the "user turned undetectable off" path)
//   C. protection back ON, window hidden + re-shown          -> absent again
//
// Exit codes:
//   0  PASS, or SKIP (no capture permission / unsupported platform)
//   1  FAIL (a protected window was captured, or protection could not be lifted)
//   2  INCONCLUSIVE / setup error (control window not seen, capture timed out)
//
// macOS Screen Recording is NEVER requested: getMediaAccessStatus('screen') is
// read-only, and desktopCapturer is only called when it already says 'granted'.
// A FAIL on macOS 15+ is a real finding about NSWindowSharingNone vs
// ScreenCaptureKit, not a harness bug (phase B guards against a blind capture).
//
// Run:  env -u ELECTRON_RUN_AS_NODE electron tests/capture/capture-exclusion.check.mjs
import { randomInt } from 'node:crypto';
import assert from 'node:assert/strict';

// ---- pure helpers (platform is injected; process.platform is read once, in main)

/** 'run' | 'skip:<reason>' for a platform + the read-only screen permission status. */
export function precheck(platform, screenStatus) {
  if (platform !== 'darwin' && platform !== 'win32') return `skip:unsupported platform ${platform}`;
  if (platform === 'darwin' && screenStatus !== 'granted') {
    return `skip:macOS Screen Recording permission is '${screenStatus}' for this runner (not prompting)`;
  }
  return 'run';
}

/** A saturated random colour (never grey) so it cannot match ordinary desktop pixels. */
export function uniqueColour(rand = (n) => randomInt(n)) {
  for (let i = 0; i < 1000; i++) {
    const c = [rand(256), rand(256), rand(256)];
    if (Math.max(...c) - Math.min(...c) >= 150) return c;
  }
  return [255, 0, 170];
}

/** Pixels of a BGRA bitmap within `tol` of rgb `[r,g,b]` on every channel. */
export function countColour(bgra, [r, g, b], tol = 3) {
  let n = 0;
  for (let i = 0; i + 3 < bgra.length; i += 4) {
    if (Math.abs(bgra[i] - b) <= tol && Math.abs(bgra[i + 1] - g) <= tol && Math.abs(bgra[i + 2] - r) <= tol) n++;
  }
  return n;
}

/** The same count, restricted to one window's device-pixel rectangle. */
export function countColourRect(bgra, bitmapWidth, rect, rgb, tol = 3) {
  const area = Math.max(1, rect.width * rect.height);
  let n = 0;
  for (let y = Math.max(0, rect.y); y < Math.min(rect.y + rect.height, Math.floor(bgra.length / 4 / bitmapWidth)); y++) {
    for (let x = Math.max(0, rect.x); x < Math.min(rect.x + rect.width, bitmapWidth); x++) {
      const i = (y * bitmapWidth + x) * 4;
      if (Math.abs(bgra[i] - rgb[2]) <= tol && Math.abs(bgra[i + 1] - rgb[1]) <= tol && Math.abs(bgra[i + 2] - rgb[0]) <= tol) n++;
    }
  }
  return { count: n, fraction: n / area };
}

/** Which colour channel is strongest/weakest — colour management desaturates, it does not swap them. */
export function colourOrder(rgb) {
  const max = rgb.indexOf(Math.max(...rgb));
  const min = rgb.indexOf(Math.min(...rgb));
  return { max, min };
}

/**
 * Count pixels in `rect` that keep the expected colour's channel ORDER and stay
 * saturated. Display colour profiles (P3 panels, macOS colour management) move
 * the captured RGB far from the requested RGB, so an exact match is blind on
 * those displays while the tint survives.
 */
export function countTintRect(bgra, bitmapWidth, rect, rgb, minChroma = 40) {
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
  return { count: n, fraction: n / area };
}

/** A window is visible if EITHER the exact colour or its colour-managed tint fills the rect. */
export function windowPresence(bgra, bitmapWidth, rect, rgb) {
  const exact = countColourRect(bgra, bitmapWidth, rect, rgb).fraction;
  const tint = countTintRect(bgra, bitmapWidth, rect, rgb).fraction;
  return Math.max(exact, tint);
}

assert.equal(precheck('darwin', 'granted'), 'run');
assert.ok(precheck('darwin', 'denied').startsWith('skip:'));
assert.ok(precheck('darwin', 'not-determined').startsWith('skip:'));
assert.equal(precheck('win32', 'granted'), 'run');
assert.equal(precheck('win32', 'denied'), 'run'); // Windows has no screen-permission gate
assert.ok(precheck('linux', 'granted').startsWith('skip:'));
assert.equal(countColour(Buffer.from([30, 20, 10, 255, 99, 99, 99, 255]), [10, 20, 30]), 1);
assert.equal(countColour(Buffer.from([31, 20, 10, 255]), [10, 20, 30], 0), 0);
// Colour-managed display: [10,200,80] arrives as [91,197,95]. The tint still matches.
const managed = Buffer.from([95, 197, 91, 255]);
assert.equal(countColour(managed, [10, 200, 80]), 0); // exact match is blind
assert.equal(countTintRect(managed, 1, { x: 0, y: 0, width: 1, height: 1 }, [10, 200, 80]).count, 1);
assert.equal(countTintRect(Buffer.from([21, 21, 23, 255]), 1, { x: 0, y: 0, width: 1, height: 1 }, [10, 200, 80]).count, 0); // grey desktop
assert.equal(windowPresence(managed, 1, { x: 0, y: 0, width: 1, height: 1 }, [10, 200, 80]), 1);
{
  const seq = [0, 0, 0, 10, 20, 250]; // grey rejected, then a saturated colour accepted
  let i = 0;
  assert.deepEqual(uniqueColour(() => seq[i++ % seq.length]), [10, 20, 250]);
}

// ---- live part (Electron main process only)

const electron = await import('electron');
const api = electron.default ?? electron;
if (!api || typeof api === 'string' || !api.app) {
  console.error(
    'capture-exclusion: not running inside Electron (ELECTRON_RUN_AS_NODE is set?). ' +
      'Run: env -u ELECTRON_RUN_AS_NODE electron tests/capture/capture-exclusion.check.mjs',
  );
  process.exit(2);
}
const { app, BrowserWindow, desktopCapturer, screen, systemPreferences } = api;

const WIN_W = 240;
const WIN_H = 160;
const SETTLE_MS = 1500; // compositor + capture pipeline settle after a show / protection change
const CAPTURE_TIMEOUT_MS = 10_000;
const WATCHDOG_MS = 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms}ms`)), ms))]);

function finish(code, line) {
  console.log(line);
  process.exitCode = code;
  app.exit(code); // app.exit (not quit): no window-all-closed dance, no helper left behind
}

async function makeWindow(rgb, x, y, protect) {
  const win = new BrowserWindow({
    x, y, width: WIN_W, height: WIN_H,
    show: false, frame: false, resizable: false, movable: false, hasShadow: false,
    focusable: false, skipTaskbar: true, alwaysOnTop: true,
    backgroundColor: `rgb(${rgb.join(',')})`,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  // The product order: protection first, show second.
  if (protect) win.setContentProtection(true);
  await win.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(`<!doctype html><body style="margin:0;background:rgb(${rgb.join(',')})"></body>`),
  );
  win.showInactive();
  return win;
}

async function capture(display) {
  const scale = display.scaleFactor || 1;
  const sources = await withTimeout(
    desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) },
    }),
    CAPTURE_TIMEOUT_MS,
    'desktopCapturer.getSources',
  );
  const src = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  // macOS returns an EMPTY source list when the display is asleep (pmset
  // displaysleepnow); wake it (caffeinate -u, or click) and re-run.
  if (!src) throw new Error('desktopCapturer returned no screen source (is the display asleep?)');
  if (src.thumbnail.isEmpty()) throw new Error('capture returned an empty image (is the display asleep?)');
  return src.thumbnail.toBitmap(); // BGRA on both supported platforms
}

async function run() {
  const status = process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'n/a';
  const decision = precheck(process.platform, status);
  if (decision !== 'run') return finish(0, `SKIPPED: ${decision.slice(5)}`);

  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  if (wa.width < 2 * WIN_W + 120 || wa.height < WIN_H + 120) return finish(2, 'INCONCLUSIVE: primary work area too small');
  const scale = display.scaleFactor || 1;
  const protectedRgb = uniqueColour();
  let controlRgb = uniqueColour();
  // Different channel ORDER as well as different values: the tint fallback tells
  // the two windows apart even when colour management moves both colours.
  while (controlRgb.every((v, i) => Math.abs(v - protectedRgb[i]) < 40) ||
         colourOrder(controlRgb).max === colourOrder(protectedRgb).max) controlRgb = uniqueColour();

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
  const seen = async () => {
    await sleep(SETTLE_MS);
    const bmp = await capture(display);
    const width = Math.round(display.size.width * scale);
    return {
      prot: windowPresence(bmp, width, rectOf(protectedWin), protectedRgb),
      ctrl: windowPresence(bmp, width, rectOf(controlWin), controlRgb),
    };
  };
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const fail = [];

  try {
    const a = await seen();
    console.log(`A protected on : protected=${pct(a.prot)} control=${pct(a.ctrl)} (of window area)`);
    if (a.ctrl < 0.4) return finish(2, 'INCONCLUSIVE: control window not visible in the capture (blind capture / wrong display)');
    // A solid window leaks at ~full coverage (or its colour-managed tint); a few
    // percent is wallpaper tint coincidentally matching the requested colour.
    if (a.prot > 0.15) fail.push(`A: protected window captured (${pct(a.prot)})`);

    protectedWin.setContentProtection(false);
    // Force a recomposite: on some macOS builds the tile is not repainted just
    // because the affinity flag flipped.
    protectedWin.hide();
    protectedWin.showInactive();
    const b = await seen();
    console.log(`B protection off: protected=${pct(b.prot)} control=${pct(b.ctrl)}`);
    if (b.prot < 0.4) return finish(fail.length ? 1 : 2, `INCONCLUSIVE: protection lifted but window still not captured (${pct(b.prot)}) — A proves nothing${fail.length ? '; ' + fail.join('; ') : ''}`);

    protectedWin.setContentProtection(true);
    protectedWin.hide();
    protectedWin.showInactive();
    const c = await seen();
    console.log(`C re-protect + hide/show: protected=${pct(c.prot)} control=${pct(c.ctrl)}`);
    if (c.prot > 0.15) fail.push(`C: protected window captured after hide/show (${pct(c.prot)})`);
  } finally {
    for (const w of [protectedWin, controlWin]) if (!w.isDestroyed()) w.destroy();
  }
  if (fail.length) return finish(1, `FAIL: ${fail.join('; ')}`);
  finish(0, `PASS: setContentProtection hid the window from desktopCapturer on ${process.platform} ` +
    `${process.getSystemVersion?.() ?? ''} (observed here only; not a guarantee for other capture APIs)`);
}

app.dock?.hide();
app.disableHardwareAcceleration();
setTimeout(() => finish(2, 'INCONCLUSIVE: watchdog timeout'), WATCHDOG_MS).unref();
app.whenReady().then(run).catch((e) => finish(2, `INCONCLUSIVE: ${e?.stack || e}`));
