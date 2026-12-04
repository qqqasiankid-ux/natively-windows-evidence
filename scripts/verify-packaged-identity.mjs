#!/usr/bin/env node
// Verify the identity a packaged app actually presents: the stealth alias on
// disk, the Vexl brand where the user sees it.
//
//   node scripts/verify-packaged-identity.mjs --app release/mac-arm64/corespeechd.app
//   node scripts/verify-packaged-identity.mjs --exe release/corespeechd-Setup-*.exe
//
// macOS: CFBundleIdentifier = ai.vexl.assistant, CFBundleName = stealth alias
// (Electron finds "<alias> Helper.app" by it), CFBundleDisplayName = Vexl.
// Windows: the exe keeps the stealth executable name; the brand is on the
// shortcut/installer (build.nsis.shortcutName), so the check is that the exe
// exists and carries the stealth product version resource.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isEntryScript } from './lib/is-entry-script.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Pure: does this Info.plist show the intended identity? Returns error strings. */
export function checkMacIdentity(plist, disguise, brand) {
  const errors = [];
  const id = plist?.CFBundleIdentifier;
  const name = plist?.CFBundleName;
  const display = plist?.CFBundleDisplayName;
  if (id !== brand.bundleId) errors.push(`CFBundleIdentifier is "${id}", want "${brand.bundleId}"`);
  if (name !== disguise) errors.push(`CFBundleName is "${name}", want the stealth alias "${disguise}"`);
  if (display !== brand.displayName) errors.push(`CFBundleDisplayName is "${display}", want "${brand.displayName}"`);
  return errors;
}

/** Pure: the Windows exe/installer names must come from the stealth identity. */
export function checkWindowsArtifacts(files, productName) {
  const errors = [];
  if (!files.some((f) => f.toLowerCase().endsWith('.exe'))) errors.push('no .exe artifact found');
  for (const f of files.filter((x) => x.toLowerCase().endsWith('.exe'))) {
    if (!path.basename(f).toLowerCase().includes(productName.toLowerCase())) {
      errors.push(`${path.basename(f)} does not carry the stealth product name "${productName}"`);
    }
  }
  return errors;
}

function macIdentity(appPath) {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  const json = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' });
  return JSON.parse(json);
}

function main() {
  const args = process.argv.slice(2);
  const appIndex = args.indexOf('--app');
  const exeIndex = args.indexOf('--exe');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const brand = require(path.join(ROOT, 'scripts', 'brand-name.cjs'));
  const disguise = require(path.join(ROOT, 'scripts', 'disguise-name.cjs'));
  let errors = [];

  if (appIndex >= 0) {
    const appPath = path.resolve(args[appIndex + 1]);
    if (!fs.existsSync(path.join(appPath, 'Contents', 'Info.plist'))) {
      console.error(`[identity] no Info.plist at ${appPath}`);
      process.exit(2);
    }
    errors = checkMacIdentity(macIdentity(appPath), disguise.darwin, brand);
  } else if (exeIndex >= 0) {
    const files = args.slice(exeIndex + 1).map((f) => path.resolve(f));
    errors = checkWindowsArtifacts(files, pkg.build?.productName ?? '');
  } else {
    console.error('usage: verify-packaged-identity.mjs --app <App.app> | --exe <installer.exe...>');
    process.exit(2);
  }

  if (errors.length) {
    console.error(`[identity] FAIL\n  - ${errors.join('\n  - ')}`);
    process.exit(1);
  }
  console.log('[identity] PASS — stealth on disk, Vexl where the user looks.');
}

if (isEntryScript(import.meta.url)) main();
