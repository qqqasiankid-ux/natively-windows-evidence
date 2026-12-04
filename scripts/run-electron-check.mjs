#!/usr/bin/env node
// Run a script in the real Electron binary (not Node), cross-platform.
//
// `npm test` sets ELECTRON_RUN_AS_NODE=1 for the unit suite; a harness that
// needs a BrowserWindow (capture exclusion, crash recovery) must clear it.
// `env -u` is Unix-only, hence this launcher.
//
//   node scripts/run-electron-check.mjs tests/crash/crash-restore.check.mjs

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electronPath = require('electron'); // the binary path when run from Node
const script = process.argv[2];
if (!script) {
  console.error('usage: node scripts/run-electron-check.mjs <script>');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const result = spawnSync(electronPath, [path.resolve(script)], {
  cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  env,
  stdio: 'inherit',
});
process.exit(result.status ?? 2);
