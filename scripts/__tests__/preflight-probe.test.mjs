// The Node side of the Electron probe: array-arg spawn without a shell, hard timeout with tree kill,
// no zombies, cleanup of the throwaway profile, per-platform messages, and a clear fail when Electron is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runElectronProbe, runtimeChecks } from '../preflight-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-probe-test-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

// A stand-in "electron": plain node running a script that speaks the same marker protocol.
const fake = path.join(tmp, 'fake-electron.mjs');
fs.writeFileSync(fake, `
import fs from 'node:fs';
const mode = process.env.FAKE_MODE;
const userData = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
fs.writeFileSync(userData + '/touched', 'x'); // like Chromium writing its profile
if (mode === 'ok') process.stdout.write('chromium noise\\nNATIVELY_PREFLIGHT_JSON:' + JSON.stringify({ schema: 1, runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, userData, checks: [{ level: 'ok', name: 'x', detail: 'd' }, { level: 'bogus', name: 'y', detail: 'e' }] }) + '\\n');
if (mode === 'garbage') process.stdout.write('NATIVELY_PREFLIGHT_JSON:{not json\\n');
if (mode === 'crash') { process.stderr.write('dyld: Library not loaded\\n'); process.exit(3); }
if (mode === 'hang') { fs.writeFileSync(process.env.FAKE_PID_FILE, String(process.pid)); setInterval(() => {}, 1000); }
`);
const probe = (mode, extra = {}) => runElectronProbe({ electronPath: process.execPath, scriptPath: fake, env: { ...process.env, FAKE_MODE: mode }, ...extra });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('success: parses the marker line out of noisy stdout, strips ELECTRON_RUN_AS_NODE, removes the throwaway profile', async () => {
  const r = await runElectronProbe({ electronPath: process.execPath, scriptPath: fake, env: { ...process.env, FAKE_MODE: 'ok', ELECTRON_RUN_AS_NODE: '1' } });
  assert.equal(r.status, 'ok');
  assert.equal(r.report.runAsNode, null);
  assert.ok(r.report.userData.startsWith(os.tmpdir()));
  assert.ok(!fs.existsSync(r.report.userData), 'throwaway user-data-dir leaked');
});

test('a hung Electron is killed at the timeout and does not outlive the doctor', async () => {
  const pidFile = path.join(tmp, 'hang.pid');
  const t0 = Date.now();
  const r = await probe('hang', { timeoutMs: 700, env: { ...process.env, FAKE_MODE: 'hang', FAKE_PID_FILE: pidFile } });
  assert.equal(r.status, 'timeout');
  assert.ok(Date.now() - t0 < 5000);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((res) => setTimeout(res, 100)); // Windows taskkill is async
  assert.ok(!alive(pid), `zombie ${pid}`);
});

test('garbage output and crashes degrade to a warn that says permissions were NOT checked', async () => {
  for (const mode of ['garbage', 'crash']) {
    const [c] = await runtimeChecks({ root, platform: process.platform, electronPath: process.execPath, scriptPath: fake, env: { ...process.env, FAKE_MODE: mode } });
    assert.equal(c.level, 'warn', mode);
    assert.match(c.detail, /NOT checked/);
  }
  const [crash] = await runtimeChecks({ root, electronPath: process.execPath, scriptPath: fake, env: { ...process.env, FAKE_MODE: 'crash' } });
  assert.match(crash.detail, /exited 3[\s\S]*Library not loaded/);
});

test('runtimeChecks prefixes names, coerces unknown levels to warn, and keeps the child report otherwise', async () => {
  const checks = await runtimeChecks({ root, electronPath: process.execPath, scriptPath: fake, env: { ...process.env, FAKE_MODE: 'ok' } });
  assert.deepEqual(checks.map((c) => [c.level, c.name]), [['ok', 'runtime:x'], ['warn', 'runtime:y']]);
});

test('missing Electron: no package -> fail pointing at npm ci; package without the (lazily downloaded) binary -> warn pointing at install.js; neither crashes nor downloads', async () => {
  const empty = fs.mkdtempSync(path.join(tmp, 'noelectron-'));
  let [c] = await runtimeChecks({ root: empty });
  assert.deepEqual([c.level, c.name], ['fail', 'runtime:electron-binary']);
  assert.match(c.remediation, /npm ci/);

  const pkgOnly = fs.mkdtempSync(path.join(tmp, 'nobinary-'));
  fs.mkdirSync(path.join(pkgOnly, 'node_modules', 'electron'), { recursive: true });
  fs.writeFileSync(path.join(pkgOnly, 'node_modules', 'electron', 'package.json'), '{}');
  [c] = await runtimeChecks({ root: pkgOnly });
  assert.deepEqual([c.level, c.name], ['warn', 'runtime:electron-binary']);
  assert.match(c.remediation, /node node_modules\/electron\/install\.js/);
  assert.ok(!fs.existsSync(path.join(pkgOnly, 'node_modules', 'electron', 'dist')), 'the doctor must not trigger the download');
});

function fakeSpawn(log) {
  return (cmd, args, opts) => {
    const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    log.push({ cmd, args, opts });
    return child; // never closes: forces the timeout path
  };
}

test('spawn is shell-free with array args; hard timeout kills via the platform tree-kill; timeout advice is per-platform', async () => {
  const msgs = {};
  for (const platform of ['darwin', 'win32']) {
    const log = []; const killed = [];
    const [c] = await runtimeChecks({ root, platform, electronPath: '/x/electron', scriptPath: '/x/preflight-electron.cjs', timeoutMs: 30, spawnImpl: fakeSpawn(log), killImpl: (ch, p) => killed.push([ch.pid, p]) });
    const { cmd, args, opts } = log[0];
    assert.equal(cmd, '/x/electron');
    assert.ok(Array.isArray(args) && args[0] === '/x/preflight-electron.cjs' && args.includes('--json') && args.some((a) => a.startsWith('--user-data-dir=')));
    assert.equal(opts.shell, false);
    assert.equal(opts.windowsHide, true);
    assert.equal(opts.detached, platform !== 'win32'); // POSIX: own process group so the whole tree can be killed
    assert.ok(!('ELECTRON_RUN_AS_NODE' in opts.env));
    assert.deepEqual(killed, [[4242, platform]]);
    assert.equal(c.level, 'warn');
    assert.match(c.detail, /timed out/);
    msgs[platform] = c.remediation;
  }
  assert.match(msgs.darwin, /Keychain/);
  assert.doesNotMatch(msgs.darwin, /Antivirus|SmartScreen/);
  assert.match(msgs.win32, /Antivirus|SmartScreen/);
  assert.doesNotMatch(msgs.win32, /Keychain|macOS/);
});

test('real Electron on this host: headless run exits on its own and reports only this platform\'s checks', async (t) => {
  const rel = (() => { try { return fs.readFileSync(path.join(root, 'node_modules', 'electron', 'path.txt'), 'utf8').trim(); } catch { return null; } })();
  if (!rel || !fs.existsSync(path.join(root, 'node_modules', 'electron', 'dist', rel))) return t.skip('electron binary not downloaded');
  const checks = await runtimeChecks({ root });
  const names = checks.map((c) => c.name);
  assert.ok(checks.length > 0 && names.every((n) => n.startsWith('runtime:')));
  if (names.includes('runtime:electron-probe')) return t.diagnostic(`probe did not complete: ${JSON.stringify(checks)}`); // inconclusive host (e.g. no GUI session)
  assert.ok(names.includes('runtime:native-modules') && names.includes('runtime:secure-storage'));
  assert.equal(names.includes('runtime:screen-recording'), process.platform === 'darwin');
  assert.equal(names.includes('runtime:gpu'), process.platform === 'win32');
  assert.ok(!JSON.stringify(checks).match(process.platform === 'darwin' ? /Windows|DPAPI/ : /System Settings|Keychain|macOS/));
});
