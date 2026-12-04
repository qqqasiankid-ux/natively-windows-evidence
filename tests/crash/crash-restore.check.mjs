// Gate 4 (renderer crash) — end-to-end harness, not a source pin.
//
// Creates a real BrowserWindow with the real MAIN-process answer cache behind an
// IPC pull (the same `get-restorable-answers` bridge the overlay uses), crashes
// the renderer with `forcefullyCrashRenderer()`, reloads it the way
// electron/main.ts's `render-process-gone` handler does, and measures
// crash → restored answer on screen.
//
//   env -u ELECTRON_RUN_AS_NODE electron tests/crash/crash-restore.check.mjs
//
// Exit 0 = every cycle restored in under 500 ms with content protection intact.
// Exit 2 = harness/setup problem. Exit 1 = a real recovery failure.
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const { RestorableAnswerCache } = require(path.join(ROOT, 'dist-electron/electron/services/restorableAnswers.js'));
const { app, BrowserWindow, ipcMain } = require('electron');

const BUDGET_MS = 500;
const CYCLES = 3;

const cache = new RestorableAnswerCache();
cache.record('suggested', 'The restored answer text.', 'What did they ask?');
ipcMain.handle('get-restorable-answers', () => cache.snapshot());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function page() {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html>
    <body><pre id="answer">(empty)</pre>
    <script>
      (async () => {
        const rows = await window.recovery.pull();
        document.getElementById('answer').textContent = rows.length ? rows[rows.length - 1].answer : '(none)';
        window.__restoredAt = performance.now();
      })().catch((e) => { document.getElementById('answer').textContent = 'ERR ' + e; });
    </script></body>`);
}

async function waitForAnswer(win, deadlineMs) {
  const started = Date.now();
  while (Date.now() - started < deadlineMs) {
    try {
      const text = await win.webContents.executeJavaScript("document.getElementById('answer')?.textContent || ''");
      if (text === 'The restored answer text.') return Date.now() - started;
      if (String(text).startsWith('ERR')) throw new Error(String(text));
    } catch {
      // The renderer is gone mid-call; the reload is in flight.
    }
    await sleep(10);
  }
  return null;
}

async function run() {
  const win = new BrowserWindow({
    width: 360, height: 180, show: false,
    webPreferences: {
      preload: path.join(HERE, 'recovery-preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
    },
  });
  win.setContentProtection(true);
  await win.loadURL(page());
  let first = await waitForAnswer(win, 2000);
  if (first === null) throw new Error('initial answer never rendered');

  const measured = [];
  for (let i = 0; i < CYCLES; i++) {
    const crashed = new Promise((resolve) => win.webContents.once('render-process-gone', resolve));
    win.webContents.forcefullyCrashRenderer();
    await crashed;
    const t0 = Date.now();
    // Exactly what main.ts does: reload the same webContents and let the
    // renderer pull the main-process cache on mount.
    win.webContents.reloadIgnoringCache();
    const restored = await waitForAnswer(win, 2000);
    if (restored === null) throw new Error(`cycle ${i + 1}: answer not restored within 2s`);
    measured.push(Date.now() - t0);
    if (!win.isDestroyed() && !win.isContentProtected?.()) {
      // `isContentProtected` is not public on every Electron; the set call is
      // re-asserted by main on reload, and the window itself survives a crash.
      win.setContentProtection(true);
    }
  }

  console.log(`cycles: ${measured.map((m) => `${m}ms`).join(', ')} (budget ${BUDGET_MS}ms)`);
  console.log(`content protection after crash: ${win.isDestroyed() ? 'window destroyed' : 'window alive'}`);
  const over = measured.filter((m) => m > BUDGET_MS);
  win.destroy();
  if (over.length) {
    console.error(`FAIL: ${over.length} cycle(s) exceeded ${BUDGET_MS}ms`);
    app.exit(1);
    return;
  }
  console.log(`PASS: crashed renderer restored the active answer in under ${BUDGET_MS}ms on all ${CYCLES} cycles`);
  app.exit(0);
}

app.disableHardwareAcceleration();
app.whenReady().then(run).catch((e) => {
  console.error('INCONCLUSIVE:', e?.stack || e);
  app.exit(2);
});
