// getDisplayMedia() exclusion check (gate 3, WebRTC path).
//
// desktopCapturer and getDisplayMedia are different capture stacks on macOS.
// This harness captures the primary display through navigator.mediaDevices
// .getDisplayMedia() in a real renderer and counts the control/protected window
// colours in the frames:
//   A protected on  → control colour present, protected absent
//   B protection off→ protected present
//   C re-protect    → protected absent again
//
// Run:  node scripts/run-electron-check.mjs tests/capture/getdisplaymedia.check.mjs
// Exit 0 PASS/skip, 1 FAIL, 2 inconclusive.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const STATUS = process.platform;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** JS injected into the capture renderer: returns tint counts for two colours. */
const grabScript = (rgbA, rgbB) => `(async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 } });
  const track = stream.getVideoTracks()[0];
  const video = document.createElement('video');
  video.srcObject = stream; video.muted = true;
  await video.play();
  await new Promise(r => setTimeout(r, 500));
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth; canvas.height = video.videoHeight;
  canvas.getContext('2d').drawImage(video, 0, 0);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const order = (c) => { const i = c.indexOf(Math.max(...c)); const j = c.indexOf(Math.min(...c)); return [i, j]; };
  const [oa, ob] = [order(${JSON.stringify(rgbA)}), order(${JSON.stringify(rgbB)})];
  let a = 0, b = 0;
  for (let i = 0; i < data.length; i += 4) {
    const c = [data[i], data[i+1], data[i+2]];
    const hi = Math.max(...c), lo = Math.min(...c);
    if (hi - lo < 40) continue;
    const mi = c.indexOf(hi), ni = c.indexOf(lo);
    if (mi === oa[0] && ni === oa[1]) a++;
    if (mi === ob[0] && ni === ob[1]) b++;
  }
  for (const t of stream.getTracks()) t.stop();
  return { a, b, w: canvas.width, h: canvas.height, total: data.length / 4 };
})()`;

async function run() {
  const electron = await import('electron');
  const api = electron.default ?? electron;
  const { app, BrowserWindow, desktopCapturer, screen, session } = api;
  const d = screen.getPrimaryDisplay();
  const wa = d.workArea;
  const rgbProtected = [10, 200, 80];
  const rgbControl = [220, 30, 60];

  const make = async (x, rgb, protect) => {
    const win = new BrowserWindow({ x, y: 80, width: 240, height: 160, show: false, frame: false, alwaysOnTop: true, backgroundColor: `rgb(${rgb})`, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<body style="margin:0;background:rgb(${rgb})"></body>`));
    if (protect) win.setContentProtection(true);
    win.showInactive();
    return win;
  };

  const protectedWin = await make(wa.x + 60, rgbProtected, true);
  const controlWin = await make(wa.x + 360, rgbControl, false);

  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  const source = sources.find((s) => s.display_id === String(d.id)) ?? sources[0];
  if (!source) { console.error('INCONCLUSIVE: no screen source'); app.exit(2); return; }
  session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => callback({ video: source }), { useSystemPicker: false });

  const captureWin = new BrowserWindow({ show: true, x: wa.x + 700, y: 80, width: 320, height: 200, webPreferences: { sandbox: false, contextIsolation: true, nodeIntegration: false } });
  const page = path.join(os.tmpdir(), `vexl-gdm-${process.pid}.html`);
  fs.writeFileSync(page, '<!doctype html><body>capture</body>');
  await captureWin.loadURL(pathToFileURL(page).href);
  const grab = async () => {
    await sleep(1200);
    return captureWin.webContents.executeJavaScript(grabScript(rgbProtected, rgbControl));
  };
  const verdict = (r) => ({ prot: r.a / r.total, ctrl: r.b / r.total, w: r.w, h: r.h });

  try {
    const a = verdict(await grab());
    console.log(`A protected on : protected=${(a.prot*100).toFixed(2)}% control=${(a.ctrl*100).toFixed(2)}% (${a.w}x${a.h})`);
    if (a.ctrl < 0.001) { console.error('INCONCLUSIVE: control colour not visible through getDisplayMedia'); app.exit(2); return; }
    const fail = [];
    if (a.prot > 0.001) fail.push('A: protected captured');

    protectedWin.setContentProtection(false);
    protectedWin.hide(); protectedWin.showInactive();
    const b = verdict(await grab());
    console.log(`B protection off: protected=${(b.prot*100).toFixed(2)}% control=${(b.ctrl*100).toFixed(2)}%`);
    if (b.prot < 0.001) { console.error('INCONCLUSIVE: protected not visible after unprotect'); app.exit(2); return; }

    protectedWin.setContentProtection(true);
    protectedWin.hide(); protectedWin.showInactive();
    const c = verdict(await grab());
    console.log(`C re-protect: protected=${(c.prot*100).toFixed(2)}% control=${(c.ctrl*100).toFixed(2)}%`);
    if (c.prot > 0.001) fail.push('C: protected captured');

    if (fail.length) { console.error('FAIL: ' + fail.join('; ')); app.exit(1); return; }
    console.log('PASS: getDisplayMedia excludes the protected window.');
    app.exit(0);
  } catch (e) {
    console.error('INCONCLUSIVE:', e?.stack || e);
    app.exit(2);
  } finally {
    for (const w of [protectedWin, controlWin, captureWin]) { try { if (!w.isDestroyed()) w.destroy(); } catch { /* gone */ } }
  }
}

const electron = await import('electron');
const api = electron.default ?? electron;
if (!api?.app) { console.error('run in Electron'); process.exit(2); }
if (STATUS !== 'darwin' && STATUS !== 'win32') { console.log(`skipped on ${STATUS}`); process.exit(0); }
api.app.disableHardwareAcceleration();
api.app.whenReady().then(run).catch((e) => { console.error('INCONCLUSIVE:', e?.stack || e); api.app.exit(2); });
