// scripts/setup.mjs: Node gate, shell-free npm resolution on both platform layouts, and per-platform install remediation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { nodeTooOld, npmInvocation, installHints } from '../setup.mjs';

test('Node gate: engines.node >= 22.13.0', () => {
  assert.equal(nodeTooOld('v22.12.9'), true);
  assert.equal(nodeTooOld('v22.13.0'), false);
  assert.equal(nodeTooOld('v22.14.0'), false);
  assert.equal(nodeTooOld('v23.0.0'), false);
  assert.equal(nodeTooOld('v20.19.0'), true);
  assert.equal(nodeTooOld('garbage'), true);
});

test('npm is resolved to npm-cli.js and run through node with no shell on both layouts (never an npm.cmd without a shell)', () => {
  const winExec = 'C:\\Program Files\\nodejs\\node.exe';
  const winCli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  let [cmd, args, opts] = npmInvocation(['ci'], { platform: 'win32', env: {}, execPath: winExec, exists: (p) => p === winCli });
  assert.deepEqual([cmd, args, opts.shell], [winExec, [winCli, 'ci'], false]);

  const viaNpmRun = 'C:\\Users\\me\\AppData\\Roaming\\nvm\\v22\\node_modules\\npm\\bin\\npm-cli.js';
  [cmd, args] = npmInvocation(['ci'], { platform: 'win32', env: { npm_execpath: viaNpmRun }, execPath: winExec, exists: () => true });
  assert.equal(args[0], viaNpmRun);

  const macExec = '/opt/homebrew/Cellar/node/25.8.1/bin/node';
  const macCli = '/opt/homebrew/Cellar/node/25.8.1/lib/node_modules/npm/bin/npm-cli.js';
  [cmd, args, opts] = npmInvocation(['ci'], { platform: 'darwin', env: {}, execPath: macExec, exists: (p) => p === macCli });
  assert.deepEqual([cmd, args, opts.shell], [macExec, [macCli, 'ci'], false]);

  // yarn/pnpm in npm_execpath is ignored; with no npm-cli.js anywhere, fall back to the platform shim
  [cmd, , opts] = npmInvocation(['ci'], { platform: 'win32', env: { npm_execpath: 'C:\\x\\pnpm.cjs' }, execPath: winExec, exists: () => false });
  assert.deepEqual([cmd, opts.shell], ['npm.cmd', true]);
  [cmd, , opts] = npmInvocation(['ci'], { platform: 'darwin', env: { npm_execpath: '/x/pnpm.cjs' }, execPath: macExec, exists: () => false });
  assert.deepEqual([cmd, opts.shell], ['npm', false]);
});

test('on this host the resolved npm actually runs without a shell', () => {
  const [cmd, args, opts] = npmInvocation(['--version']);
  assert.match(execFileSync(cmd, args, { ...opts, encoding: 'utf8', windowsHide: true }).trim(), /^\d+\.\d+\.\d+/);
});

test('install failure hints are chosen by platform and by what npm printed, and never cross platforms', () => {
  const gyp = 'gyp ERR! find Xcode\nxcode-select: error: invalid active developer path\nMSB8020: The build tools for v143 cannot be found. Visual Studio';
  const mac = installHints('darwin', gyp).join('\n');
  assert.match(mac, /xcode-select --install/);
  assert.doesNotMatch(mac, /Visual Studio|Build Tools/);
  const win = installHints('win32', gyp).join('\n');
  assert.match(win, /Desktop development with C\+\+/);
  assert.doesNotMatch(win, /xcode/);

  // text captured from a real rebuild with the developer directory missing
  assert.match(installHints('darwin', 'xcrun: error: missing DEVELOPER_DIR path: /nonexistent\nError: `make` failed with exit code: 1').join('\n'), /xcode-select --install/);
  assert.match(installHints('win32', 'gyp ERR! find Python Could not find any Python installation to use').join('\n'), /winget install Python/);
  assert.doesNotMatch(installHints('darwin', 'gyp ERR! find Python Could not find any Python installation to use').join('\n'), /winget/);

  const net = installHints('win32', '[download-models] Error: getaddrinfo ENOTFOUND huggingface.co').join('\n');
  assert.match(net, /Network failure[\s\S]*proxy/);
  assert.doesNotMatch(net, /Visual Studio/);

  assert.match(installHints('win32', 'EBUSY: resource busy or locked, rmdir node_modules').join('\n'), /close Natively\/Electron[\s\S]*antivirus/);
  assert.doesNotMatch(installHints('darwin', 'EACCES: permission denied').join('\n'), /antivirus/);
  assert.match(installHints('darwin', 'something unexpected').join('\n'), /FIRST error above/);
});
