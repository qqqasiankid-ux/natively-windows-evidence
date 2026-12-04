// HindsightManager.spawnServer launches scripts/hindsight-start.sh with `bash`.
// That script is POSIX-only (bash, `command -v`, python3 probing at /opt/homebrew
// and /Library/Frameworks, `exec`), and `scripts/` is not in the packaged build's
// `files`, so only a source checkout ever reaches it. On Windows `bash` is either
// missing (spawn ENOENT, an opaque "failed to start server") or WSL's bash.exe,
// which cannot read a Windows path. Windows now fails up front with a typed,
// explained error instead.
//
// The platform is injected (launcherCommand(platform, ...) / spawnServer(platform));
// process.platform is never touched.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import childProcess from 'node:child_process';

const require = createRequire(import.meta.url);
const Mod = (await import('node:module')).default;
const origResolve = Mod._resolveFilename;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hindsight-launcher-'));
require.cache['electron-stub'] = {
  id: 'electron-stub', filename: 'electron-stub', loaded: true,
  exports: {
    app: { isReady: () => true, getPath: () => userData, getAppPath: () => process.cwd() },
    BrowserWindow: { getAllWindows: () => [] },
  },
};
Mod._resolveFilename = function (req, ...rest) {
  if (req === 'electron') return 'electron-stub';
  return origResolve.call(this, req, ...rest);
};

const mod = await import('../../../dist-electron/electron/services/HindsightManager.js');
const { HindsightManager, launcherCommand, HindsightLauncherUnsupportedError } = mod;

describe('launcherCommand (pure, platform injected)', () => {
  test('darwin and linux run the launcher with bash and array args', () => {
    for (const platform of ['darwin', 'linux']) {
      assert.deepEqual(launcherCommand(platform, '/opt/my app/scripts/hindsight-start.sh'), {
        command: 'bash', args: ['/opt/my app/scripts/hindsight-start.sh'],
      });
    }
  });

  for (const platform of ['win32', 'freebsd', 'aix']) {
    test(`${platform}: typed error, no command`, () => {
      assert.throws(
        () => launcherCommand(platform, 'C:\\app\\scripts\\hindsight-start.sh'),
        (err) => err instanceof HindsightLauncherUnsupportedError
          && err instanceof Error
          && err.code === 'HINDSIGHT_LAUNCHER_UNSUPPORTED'
          && err.platform === platform,
      );
    });
  }

  test('the Windows message says what to do instead, not "ENOENT"', () => {
    try { launcherCommand('win32', 'x'); assert.fail('should throw'); } catch (e) {
      assert.match(e.message, /Windows/);
      assert.match(e.message, /bash/i);
      assert.match(e.message, /pip install hindsight-all|running server|Settings/i);
      assert.doesNotMatch(e.message, /ENOENT/);
    }
  });
});

describe('spawnServer wiring', () => {
  const realSpawn = childProcess.spawn;
  let calls;
  before(() => {
    childProcess.spawn = (...args) => {
      calls.push(args);
      return { pid: undefined, unref() {}, on() {}, once() {} };
    };
  });
  after(() => { childProcess.spawn = realSpawn; });

  const fresh = () => {
    calls = [];
    delete globalThis.__nativelyHindsightManagerV1__;
    return HindsightManager.getInstance();
  };

  test('win32: nothing is spawned; the status carries the typed reason', () => {
    const hm = fresh();
    hm.spawnServer('win32');
    assert.equal(calls.length, 0, 'must not attempt to run bash on Windows');
    assert.equal(hm.serverProcess, null);
    assert.equal(hm.isAppManaged, false);
    const status = hm.getLastStatus();
    assert.equal(status.state, 'spawn-failed');
    assert.match(status.reason, /Windows/);
    assert.doesNotMatch(status.reason, /ENOENT/);
  });

  test('darwin: still bash <launcher>, no shell, own process group', () => {
    const hm = fresh();
    hm.spawnServer('darwin');
    assert.equal(calls.length, 1);
    const [command, args, opts] = calls[0];
    assert.equal(command, 'bash');
    assert.equal(args.length, 1);
    assert.ok(args[0].endsWith(path.join('scripts', 'hindsight-start.sh')));
    assert.equal(opts.shell, false);
    assert.equal(opts.detached, true);
    hm.isAppManaged = false;
  });
});
