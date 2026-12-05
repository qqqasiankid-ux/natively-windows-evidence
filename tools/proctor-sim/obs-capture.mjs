#!/usr/bin/env node
// Direct OBS verification for proctor-sim. OBS records its own program output
// (not a screenshot of the OBS window, which would include the overlay again).
// Starts OBS with a local-only obs-websocket server, creates a display-capture
// scene, records the real screen, and prints the resulting media path.
//
//   node tools/proctor-sim/obs-capture.mjs --seconds=3 --out=evidence/obs.mkv
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seconds = Math.max(1, Number(arg('seconds', '3')) || 3);
const out = path.resolve(arg('out', `obs-${Date.now()}.mkv`));
const stopFile = arg('stop-file', '');
const startedFile = arg('started-file', '');
const port = Number(arg('port', '4455')) || 4455;
const configHome = process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support', 'obs-studio')
  : process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'obs-studio')
    : path.join(os.homedir(), '.config', 'obs-studio');

function obsBinary() {
  if (process.env.OBS_BIN) return process.env.OBS_BIN;
  if (process.platform === 'darwin') return '/Applications/OBS.app/Contents/MacOS/OBS';
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'obs-studio', 'bin', '64bit', 'obs64.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'obs-studio', 'bin', '64bit', 'obs64.exe'),
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? 'obs64.exe';
  }
  return 'obs';
}

function enableWebsocket() {
  const dir = path.join(configHome, 'plugin_config', 'obs-websocket');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'config.json');
  let current = {};
  try { current = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  fs.writeFileSync(file, JSON.stringify({
    ...current,
    alerts_enabled: false,
    auth_required: false,
    server_enabled: true,
    server_port: port,
    server_password: '',
  }, null, 2));
}

const requestId = () => crypto.randomUUID();
function authResponse(secret, salt, challenge) {
  const secretHash = crypto.createHash('sha256').update(secret + salt).digest('base64');
  return crypto.createHash('sha256').update(secretHash + challenge).digest('base64');
}

async function connect() {
  const deadline = Date.now() + 45_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      return ws;
    } catch (e) {
      lastError = e;
      await sleep(500);
    }
  }
  throw new Error(`OBS websocket did not open: ${lastError?.message ?? lastError}`);
}

function rpc(ws) {
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.op === 7) {
      const p = pending.get(msg.d.requestId);
      if (p) {
        pending.delete(msg.d.requestId);
        clearTimeout(p.timer);
        if (msg.d.requestStatus?.result) p.resolve(msg.d.responseData ?? {});
        else p.reject(new Error(`${msg.d.requestType}: ${msg.d.requestStatus?.comment || msg.d.requestStatus?.code}`));
      }
    }
  });
  return (requestType, requestData = {}) => new Promise((resolve, reject) => {
    const id = requestId();
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${requestType} timed out`));
    }, 30_000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId: id, requestData } }));
  });
}

async function handshake(ws) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('OBS identify timed out')), 15_000);
    ws.addEventListener('message', function onMessage(event) {
      const msg = JSON.parse(String(event.data));
      if (msg.op === 0) {
        const auth = msg.d.authentication;
        ws.send(JSON.stringify({
          op: 1,
          d: {
            rpcVersion: 1,
            ...(auth ? { authentication: authResponse('', auth.salt, auth.challenge) } : {}),
            eventSubscriptions: 0,
          },
        }));
      } else if (msg.op === 2) {
        clearTimeout(timer);
        ws.removeEventListener('message', onMessage);
        resolve();
      }
    });
  });
}

async function waitUntilReady(call) {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      await call('GetSceneList');
      return;
    } catch (e) {
      lastError = e;
      if (!/not ready/i.test(String(e?.message ?? e))) throw e;
      await sleep(250);
    }
  }
  throw lastError ?? new Error('OBS did not become ready');
}

function displayId() {
  const explicit = Number(arg('display-id', '0'));
  if (explicit > 0) return explicit;
  if (process.platform !== 'darwin') return 0;
  try {
    const script = "import ctypes;cg=ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');print(cg.CGMainDisplayID())";
    return Number(execFileSync('python3', ['-c', script], { encoding: 'utf8', timeout: 5000 }).trim()) || 0;
  } catch {
    return 0;
  }
}

async function selectDisplay(call, input) {
  if (process.platform !== 'darwin') return;
  const id = displayId();
  if (!id) throw new Error('pass --display-id=<CGDirectDisplayID>; no main display id was detected');
  await call('SetInputSettings', {
    inputName: input,
    inputSettings: { type: 0, display: id, show_cursor: false },
    overlay: true,
  });
}

async function fitDisplaySource(call, scene, input) {
  const deadline = Date.now() + 10_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const items = await call('GetSceneItemList', { sceneName: scene });
      const item = items.sceneItems?.find((x) => x.inputName === input || x.sourceName === input);
      const transform = item && await call('GetSceneItemTransform', { sceneName: scene, sceneItemId: item.sceneItemId });
      const source = transform?.sceneItemTransform;
      const video = await call('GetVideoSettings');
      if (item && source?.sourceWidth > 0 && source?.sourceHeight > 0) {
        const scale = Math.min(video.baseWidth / source.sourceWidth, video.baseHeight / source.sourceHeight);
        await call('SetSceneItemTransform', {
          sceneName: scene,
          sceneItemId: item.sceneItemId,
          sceneItemTransform: { positionX: 0, positionY: 0, scaleX: scale, scaleY: scale },
        });
        return;
      }
    } catch (e) { lastError = e; }
    await sleep(250);
  }
  throw lastError ?? new Error('OBS display source did not report a size');
}

async function waitForFinishedFile(file) {
  let last = -1;
  let stable = 0;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { /* not written yet */ }
    if (size > 0 && size === last) {
      stable += 1;
      if (stable >= 2) return size;
    } else {
      stable = 0;
      last = size;
    }
    await sleep(300);
  }
  return Math.max(0, last);
}

async function main() {
  if (!fs.existsSync(obsBinary())) throw new Error(`OBS not found at ${obsBinary()}`);
  enableWebsocket();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // OBS 32+ blocks startup on stale crash sentinels; they are zero-byte
  // markers, not recordings or scene data.
  const sentinelDir = path.join(configHome, '.sentinel');
  try {
    for (const name of fs.readdirSync(sentinelDir)) {
      const file = path.join(sentinelDir, name);
      if (name.startsWith('run_') && fs.statSync(file).size === 0) fs.unlinkSync(file);
    }
  } catch { /* first run */ }
  const child = spawn(obsBinary(), ['--minimize-to-tray', '--multi', '--disable-updater', '--disable-missing-files-check'], {
    stdio: 'ignore',
    detached: false,
    env: { ...process.env },
  });
  let exited = false;
  child.on('exit', () => { exited = true; });
  let ws;
  try {
    ws = await connect();
    await handshake(ws);
    const call = rpc(ws);
    await waitUntilReady(call);
    const scene = 'proctor-sim';
    const input = 'proctor-display';
    try { await call('CreateProfile', { profileName: 'proctor-sim' }); } catch { /* exists */ }
    for (let i = 0; i < 20; i++) {
      const profiles = await call('GetProfileList');
      if (profiles.currentProfileName === 'proctor-sim') break;
      try { await call('SetCurrentProfile', { profileName: 'proctor-sim' }); } catch { /* already switching */ }
      await sleep(150);
      if (i === 19) throw new Error('OBS did not switch to the proctor-sim profile');
    }
    try { await call('CreateSceneCollection', { sceneCollectionName: 'proctor-sim' }); } catch { /* exists */ }
    try { await call('CreateScene', { sceneName: scene }); } catch { /* exists */ }
    for (const [parameterName, parameterValue] of [['VBitrate', '1000'], ['ABitrate', '64']]) {
      try { await call('SetProfileParameter', { parameterCategory: 'SimpleOutput', parameterName, parameterValue }); } catch { /* use defaults */ }
    }
    const videoSettings = { fpsNumerator: 5, fpsDenominator: 1 };
    for (const [key, name] of [['baseWidth', 'base-width'], ['baseHeight', 'base-height'], ['outputWidth', 'output-width'], ['outputHeight', 'output-height']]) {
      const value = Number(arg(name, '0'));
      if (value > 0) videoSettings[key] = value;
    }
    try { await call('SetVideoSettings', videoSettings); } catch { /* use the profile default */ }
    const kinds = process.platform === 'darwin'
      ? ['screen_capture', 'display_capture']
      : process.platform === 'win32' ? ['monitor_capture', 'screen_capture'] : ['xshm_input'];
    let created = false;
    let lastError;
    for (const kind of kinds) {
      try {
        await call('CreateInput', {
          sceneName: scene,
          inputName: input,
          inputKind: kind,
          inputSettings: { show_cursor: false, shows_cursor: false },
          sceneItemEnabled: true,
        });
        created = true;
        break;
      } catch (e) { lastError = e; }
    }
    if (!created) {
      // Reuse an input from an earlier run, but fail if the scene has no source.
      const list = await call('GetInputList');
      if (!list.inputs?.some((i) => i.inputName === input)) throw lastError;
    }
    await selectDisplay(call, input);
    await call('SetCurrentProgramScene', { sceneName: scene });
    await fitDisplaySource(call, scene, input);
    try { await call('SetRecordDirectory', { recordDirectory: path.dirname(out) }); } catch { /* older OBS */ }
    await call('StartRecord');
    if (startedFile) {
      fs.mkdirSync(path.dirname(path.resolve(startedFile)), { recursive: true });
      fs.writeFileSync(startedFile, JSON.stringify({ startedAt: new Date().toISOString(), pid: process.pid }));
    }
    if (stopFile) {
      const deadline = Date.now() + 45 * 60_000;
      while (!fs.existsSync(stopFile) && Date.now() < deadline) await sleep(250);
      if (!fs.existsSync(stopFile)) throw new Error(`stop-file did not appear: ${stopFile}`);
    } else {
      await sleep(seconds * 1000);
    }
    const stopped = await call('StopRecord');
    const media = stopped.outputPath || stopped.recordingPath;
    if (!media) throw new Error(`OBS did not report an output path: ${JSON.stringify(stopped)}`);
    const bytes = await waitForFinishedFile(media);
    if (!bytes) throw new Error(`OBS recording stayed empty: ${media}`);
    if (path.resolve(media) !== out) fs.copyFileSync(media, out);
    console.log(JSON.stringify({ ok: true, outputPath: out, nativePath: media, bytes: fs.statSync(out).size }));
  } finally {
    try { ws?.close(); } catch { /* gone */ }
    try { child.kill('SIGTERM'); } catch { /* gone */ }
    await sleep(1500);
    if (!exited) {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
    }
  }
}

main().catch((e) => {
  console.error(e?.stack ?? e);
  process.exit(1);
});