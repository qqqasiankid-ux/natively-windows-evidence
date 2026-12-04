// Brand identity — the ONE user-facing product name.
//
// It is deliberately separate from the on-disk stealth identity
// (scripts/disguise-name.cjs: "corespeechd" on macOS, "audiodg" on Windows).
// The executable / bundle / helper names stay system-daemon aliases so a
// proctoring scanner does not read a product name; Finder, the installer, the
// UI and the docs show this brand instead.
//
// KEEP IN SYNC (static files that cannot require this module):
//   - package.json → build.mac.extendInfo.CFBundleDisplayName
//   - package.json → build.nsis.shortcutName, build.dmg.title
//   - vite.config.mts → BRAND_NAME (renderer text transform)
//   - electron/main.ts → BRAND_DISPLAY_NAME (native dialogs)
module.exports = {
  displayName: 'Vexl',
  // macOS CFBundleIdentifier / Windows NSIS AUMID. KEEP IN SYNC with
  // package.json build.appId and electron/utils/windowsTaskbarPolicy.ts.
  bundleId: 'ai.vexl.assistant',
};
