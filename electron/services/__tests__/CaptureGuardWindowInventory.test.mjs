// Inventory of every window-creating / OS-notification call site in electron/,
// so a NEW window that shows content without capture protection cannot land
// silently: the test fails until the new site is classified here on purpose.
//
//   protected    -> the file must apply setContentProtection at creation
//   never shown  -> show:false and no show()/showInactive()/focus() in the file
//   notification -> OS toasts cannot be content-protected; each site must be
//                   gated by Undetectable (promptsBlocked / Undetectable)
//
// Source-level (reads electron/**/*.ts, not compiled output): it proves the
// classification, not runtime behaviour. Runtime ordering is covered by
// CaptureGuardWindowProtection.test.mjs.
//
// Run: node --test electron/services/__tests__/CaptureGuardWindowInventory.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__tests__' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name)) yield p;
  }
}
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const files = new Map();
for (const f of walk(root)) files.set(path.relative(root, f).split(path.sep).join('/'), strip(fs.readFileSync(f, 'utf8')));
const count = (src, re) => (src.match(re) ?? []).length;
const sitesOf = (re) => [...files].map(([f, s]) => [f, count(s, re)]).filter(([, n]) => n > 0);

const WINDOWS = {
  // launcher, overlay, popover catcher, pill, toggle
  'WindowHelper.ts': { count: 5, protect: [/\.setContentProtection\(this\.contentProtection\)/] },
  'SettingsWindowHelper.ts': { count: 1, protect: [/settingsWindow\.setContentProtection\(this\.contentProtection\)/] },
  'ModelSelectorWindowHelper.ts': { count: 1, protect: [/window\.setContentProtection\(this\.contentProtection\)/] },
  // utils/notesWindowPolicy.applyNotesWindowPlatformBehaviour calls setContentProtection first
  'NotesWindowHelper.ts': { count: 1, protect: [/applyNotesWindowPlatformBehaviour\(win, process\.platform, this\.contentProtection\)/] },
  'CropperWindowHelper.ts': { count: 1, protect: [/win\.setContentProtection\(this\.isUndetectable\)/] },
  // exam-answer toast: always protected, before it is shown
  'main.ts': { count: 1, protect: [/toast\.setContentProtection\(true\)/] },
  // hidden audio-capture page: never shown, protected anyway
  'audio/fallback/captureHost.ts': { count: 1, protect: [/win\.setContentProtection\(true\)/] },
  // offscreen PDF renderer: never composited to a display
  'services/outputs/pdfExport.ts': { count: 1, neverShown: true },
};

test('every BrowserWindow creation site is classified (a new one must be added here on purpose)', () => {
  const found = Object.fromEntries(sitesOf(/new BrowserWindow\(/g));
  assert.deepEqual(found, Object.fromEntries(Object.entries(WINDOWS).map(([f, w]) => [f, w.count])));
});

test('no other window-creating Electron API is in use (BaseWindow, BrowserView, WebContentsView)', () => {
  assert.deepEqual(sitesOf(/new (BaseWindow|BrowserView|WebContentsView)\b/g), []);
});

for (const [file, w] of Object.entries(WINDOWS)) {
  if (w.neverShown) {
    test(`${file}: never shown (show:false, no show()/showInactive()/focus())`, () => {
      const s = files.get(file);
      assert.match(s, /show:\s*false/);
      assert.doesNotMatch(s, /\.(show|showInactive|focus)\(/);
    });
  } else {
    test(`${file}: applies content protection at creation`, () => {
      const s = files.get(file);
      for (const re of w.protect) assert.match(s, re, `BUG: ${file} creates a window without ${re}`);
    });
  }
}

test('notes window policy applies protection before anything else on creation', () => {
  const s = files.get('utils/notesWindowPolicy.ts');
  const body = s.slice(s.indexOf('export function applyNotesWindowPlatformBehaviour'));
  assert.ok(body.indexOf('win.setContentProtection(contentProtection)') < body.indexOf('setAlwaysOnTop'));
});

test('every OS notification site is gated by Undetectable (OS toasts cannot be content-protected)', () => {
  const sites = sitesOf(/new Notification\(/g).map(([f]) => f).sort();
  assert.deepEqual(sites, [
    'services/CalendarManager.ts',
    'services/dictation/wireDictation.ts',
    'services/meetingDetection/wireMeetingDetection.ts',
  ]);
  for (const f of sites) assert.match(files.get(f), /promptsBlocked|Undetectable/, `${f}: notification not tied to the Undetectable gate`);
});

test('the tray (cannot be content-protected) is created once and hidden while Undetectable', () => {
  assert.deepEqual(sitesOf(/new Tray\(/g), [['main.ts', 1]]);
  const main = files.get('main.ts');
  assert.match(main, /if \(state\) this\.hideTray\(\)/, 'win32 undetectable toggle must hide the tray');
  assert.ok(count(main, /this\.hideTray\(\)/g) >= 2, 'both the win32 toggle and the darwin dock-hide path must hide the tray');
});
