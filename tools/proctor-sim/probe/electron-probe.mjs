// proctor-sim capture probe — a separate Electron process, outside the app
// under test. It answers capture requests on stdin so the sim measures the
// real overlay through Chromium's two capture stacks:
//   dc <out.png>   desktopCapturer.getSources (screen thumbnail)
//   gdm <out.png>  navigator.mediaDevices.getDisplayMedia in a renderer
//   quit
// Prints "READY <pid> <hwnd-hex>" once, then "OK <kind> <path> <w> <h>" /
// "ERR <kind> <error>". The HWND is the probe window's real handle, so the
// external observer can measure it as a positive control instead of guessing
// a rectangle (Windows) or matching a title (macOS).
//
// Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron tools/proctor-sim/probe/electron-probe.mjs
// The probe window is small and parked bottom-right so its pixels are far from
// the overlay rectangle the sim measures.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const electron = await import('electron');
const api = electron.default ?? electron;
if (!api?.app) {
  console.error('run inside Electron');
  process.exit(2);
}
const { app, BrowserWindow, desktopCapturer, screen, session } = api;

const outLine = (s) => process.stdout.write(s + '\n');
let captureWin = null;

async function ensureCaptureWindow() {
  if (captureWin && !captureWin.isDestroyed()) return captureWin;
  const d = screen.getPrimaryDisplay();
  const wa = d.workArea;
  captureWin = new BrowserWindow({
    x: wa.x + wa.width - 340,
    y: wa.y + wa.height - 220,
    width: 320,
    height: 200,
    show: true,
    frame: false,
    alwaysOnTop: true,
    backgroundColor: '#101018',
    webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const page = path.join(app.getPath('temp'), `proctor-sim-probe-${process.pid}.html`);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#101018;color:#555;font:12px monospace"><div style="height:64px;background:#ff00ff"></div>capture probe</body>');
  await captureWin.loadURL(pathToFileURL(page).href);
  return captureWin;
}

async function grabDesktopCapturer(out) {
  const d = screen.getPrimaryDisplay();
  const width = Math.round(d.bounds.width * d.scaleFactor);
  const height = Math.round(d.bounds.height * d.scaleFactor);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
  const source = sources.find((s) => s.display_id === String(d.id)) ?? sources.find((s) => s.id.startsWith('screen:')) ?? sources[0];
  if (!source) throw new Error('desktopCapturer returned no screen source');
  const png = source.thumbnail.toPNG();
  if (!png.length) throw new Error('desktopCapturer returned an empty thumbnail');
  fs.writeFileSync(out, png);
  const size = source.thumbnail.getSize();
  return [size.width, size.height];
}

const gdmScript = `(async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 }, audio: false });
  const video = document.createElement('video');
  video.srcObject = stream; video.muted = true;
  await video.play();
  await new Promise(r => setTimeout(r, 400));
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  const url = canvas.toDataURL('image/png');
  for (const t of stream.getTracks()) t.stop();
  return { url, w: canvas.width, h: canvas.height };
})()`;

async function grabDisplayMedia(out) {
  const win = await ensureCaptureWindow();
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  const source = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
  if (!source) throw new Error('getDisplayMedia: no screen source to hand the picker');
  session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => callback({ video: source }), { useSystemPicker: false });
  const result = await win.webContents.executeJavaScript(gdmScript, true);
  if (!result?.url?.startsWith('data:image/png;base64,')) throw new Error('getDisplayMedia returned no frame');
  fs.writeFileSync(out, Buffer.from(result.url.slice('data:image/png;base64,'.length), 'base64'));
  return [result.w, result.h];
}

async function handle(line) {
  const [kind, out] = line.trim().split(/\s+/, 2);
  if (!kind) return;
  if (kind === 'quit') {
    app.exit(0);
    return;
  }
  if (kind !== 'dc' && kind !== 'gdm') return outLine(`ERR ${kind} unknown command`);
  if (!out) return outLine(`ERR ${kind} missing output path`);
  try {
    const [w, h] = kind === 'dc' ? await grabDesktopCapturer(out) : await grabDisplayMedia(out);
    outLine(`OK ${kind} ${out} ${w} ${h}`);
  } catch (e) {
    outLine(`ERR ${kind} ${String(e?.message ?? e).replace(/\s+/g, ' ')}`);
  }
}

app.whenReady().then(async () => {
  const win = await ensureCaptureWindow();
  // BigInt64/BigInt32 depending on arch; toString(16) is the HWND the Win32
  // dump reports, so the observer matches the real window, not a guess.
  let hwnd = '';
  try {
    const handle = win.getNativeWindowHandle();
    hwnd = (handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0))).toString(16);
  } catch { /* macOS/Linux: no HWND */ }
  outLine(`READY ${process.pid} ${hwnd}`);
  const rl = readline.createInterface({ input: process.stdin });
  let busy = Promise.resolve();
  rl.on('line', (line) => {
    busy = busy.then(() => handle(line)).catch((e) => outLine(`ERR internal ${e?.message ?? e}`));
  });
  rl.on('close', () => app.exit(0));
}).catch((e) => {
  outLine(`ERR startup ${e?.stack ?? e}`);
  app.exit(2);
});
