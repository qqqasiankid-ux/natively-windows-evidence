#!/usr/bin/env node
// setup.mjs — one-command setup (`npm run setup`): Node check -> `npm ci` -> preflight doctor.
// Plain Node, Windows + macOS. The Node check runs BEFORE any install so an old Node fails fast,
// and a failed install prints a remediation matched to the platform and to what npm actually said.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntryScript } from './lib/is-entry-script.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_NODE = [22, 13, 0]; // package.json engines.node

export function nodeTooOld(version, min = MIN_NODE) {
  const m = String(version).replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return true;
  for (let i = 0; i < 3; i++) if (+m[i + 1] !== min[i]) return +m[i + 1] < min[i];
  return false;
}

/** [command, args, spawnOptions] for `npm <args>`: npm-cli.js under this node (no shell, no npm.cmd), else the platform shim. */
export function npmInvocation(args, { platform = process.platform, env = process.env, execPath = process.execPath, exists = fs.existsSync } = {}) {
  const sep = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [
    env.npm_execpath, // set by `npm run`; may be yarn/pnpm, hence the name check
    sep.join(sep.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Windows installer layout
    sep.join(sep.dirname(execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // macOS/Linux layout
  ];
  const cli = candidates.find((c) => c && /^npm-cli\.c?js$/.test(sep.basename(c)) && exists(c));
  if (cli) return [execPath, [cli, ...args], { shell: false }];
  // Last resort. Windows cannot spawn a .cmd without a shell (EINVAL since the 2024 Node security fix); args here are constants.
  return platform === 'win32' ? ['npm.cmd', args, { shell: true }] : ['npm', args, { shell: false }];
}

/** Remediation lines for a failed `npm ci`, from the platform and the text npm printed. Never mixes macOS and Windows advice. */
export function installHints(platform, output) {
  const hints = [];
  const out = String(output);
  if (platform === 'darwin' && /xcode-select|xcrun: error|CommandLineTools|gyp ERR! find Xcode|invalid active developer path/i.test(out)) {
    hints.push('Compiler toolchain missing: run `xcode-select --install`, then `npm run setup` again. On Apple Silicon use an arm64 Node (not Rosetta).');
  }
  if (platform === 'win32' && /MSB\d{4}|Visual Studio|VCINSTALLDIR|gyp ERR! find VS|MSVC/i.test(out)) {
    hints.push('C++ toolchain missing: install "Visual Studio Build Tools" with the "Desktop development with C++" workload (and Python 3), then `npm run setup` again.');
  }
  if (/gyp ERR! find Python|Could not find any Python|Python is not set/i.test(out)) {
    hints.push(platform === 'win32' ? 'node-gyp needs Python 3: `winget install Python.Python.3.12`, open a NEW terminal, then `npm run setup` again.' : 'node-gyp needs Python 3: `xcode-select --install` or `brew install python`, then `npm run setup` again.');
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|getaddrinfo|socket hang up|ERR_SOCKET_TIMEOUT|HTTP 4\d\d|HTTP 5\d\d/i.test(out)) {
    hints.push('Network failure (npm registry, Electron headers, or the model download from huggingface.co/github.com): check your connection/proxy/VPN and re-run. Verified downloads are kept, so a re-run is cheap.');
  }
  if (/EACCES|EPERM|EBUSY/i.test(out)) {
    hints.push(platform === 'win32'
      ? 'A file is locked or not writable: close Natively/Electron, editors and terminals using node_modules, pause antivirus scanning of the folder, and run again (do not use an elevated shell).'
      : 'A file is not writable: do not use sudo; fix ownership of the project folder and ~/.npm, close running Electron processes, and run again.');
  }
  if (hints.length === 0) hints.push('Scroll up to the FIRST error above (the last lines are usually just npm summarising it). Fix it and re-run `npm run setup`; it is safe to repeat.');
  return hints;
}

function run(cmd, args, opts) {
  return new Promise((resolve) => {
    let tail = '';
    const keep = (d) => { tail = (tail + d).slice(-60_000); };
    const child = spawn(cmd, args, { cwd: root, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true, ...opts });
    child.stdout.on('data', (d) => { process.stdout.write(d); keep(d); });
    child.stderr.on('data', (d) => { process.stderr.write(d); keep(d); });
    child.on('error', (e) => resolve({ code: 1, tail: `${tail}\nspawn ${cmd}: ${e.code || e.name}` }));
    child.on('close', (code) => resolve({ code: code ?? 1, tail }));
  });
}

async function main() {
  const say = (m) => process.stdout.write(`[setup] ${m}\n`);
  if (nodeTooOld(process.version)) {
    process.stderr.write(`[setup] Node ${process.version} is too old; Natively needs Node >= ${MIN_NODE.join('.')}.\n`
      + `        ${process.platform === 'win32' ? 'Windows: winget install OpenJS.NodeJS.LTS' : 'macOS: brew install node@22 (or nvm install 22)'} — then open a NEW terminal and run \`npm run setup\`.\n`);
    return 1;
  }
  say('1/4 Node OK; 2/4 installing dependencies with `npm ci` (the postinstall compiles native modules and downloads ~150 MB of models: several minutes on a clean machine)...');
  const [cmd, args, opts] = npmInvocation(['ci', '--no-audit', '--no-fund', '--foreground-scripts']);
  const install = await run(cmd, args, opts);
  if (install.code !== 0) {
    process.stderr.write(`\n[setup] \`npm ci\` failed (exit ${install.code}).\n${installHints(process.platform, install.tail).map((h) => `  -> ${h}`).join('\n')}\n`);
    return 1;
  }
  // Electron >= 42 fetches its binary on first use, not during `npm ci`; do it here so the doctor and the first launch are not surprised.
  say('3/4 downloading the Electron binary...');
  const dl = await run(process.execPath, [path.join(root, 'node_modules', 'electron', 'install.js')], { shell: false });
  if (dl.code !== 0) {
    process.stderr.write('\n[setup] The Electron binary download failed.\n  -> Check your network/proxy/VPN (it comes from github.com / artifacts.electronjs.org; set ELECTRON_MIRROR to use a mirror), then run `npm run setup` again.\n');
    return 1;
  }
  say('4/4 running the preflight doctor...');
  const pre = await run(process.execPath, [path.join(root, 'scripts', 'preflight-doctor.mjs'), '--warnings-ok', '--validate-api-keys'], { shell: false });
  if (pre.code !== 0) { process.stderr.write('\n[setup] Dependencies installed, but the preflight found a blocker (see [FAIL] above). Fix it and run `npm run preflight`.\n'); return 1; }
  say('done. Start the app in development with `npm run app:dev` (warnings above are optional capabilities, not blockers).');
  return 0;
}

if (isEntryScript(import.meta.url)) process.exitCode = await main();
