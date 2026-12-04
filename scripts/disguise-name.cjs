// ────────────────────────────────────────────────────────────────────────────
// Single source of truth for the on-disk app identity name, PER PLATFORM.
//
// This is the name the bundle / main executable / helper bundles+executables
// (macOS) and the exe + PE version resource + install dir (Windows) present to
// the OS. It is what Activity Monitor, `proc_pidpath()`, and Task Manager show.
//
// STEALTH ACTIVE: the app presents as a platform-specific system process —
// `corespeechd` (macOS CoreSpeech daemon) and `audiodg` (Windows Audio Device
// Graph) — so the executable basename does not read as "Natively" to a
// proctoring scanner. The per-platform map keeps the target-specific identity
// in one place for every consumer.
//
// HOW THIS IS APPLIED:
//   - scripts/package-app.js sets package.json "build" → "productName" to the
//     value for the target platform before running electron-builder (and restores
//     it afterwards). The committed value is the darwin alias because
//     release-macos.yml invokes electron-builder directly. productName drives
//     the bundle/exe/helpers (macOS) and the exe name + PE version resource +
//     install dir (Windows) consistently.
//   - scripts/ad-hoc-sign.js reads `.darwin` to re-assert the helper plist names.
//   - electron/utils/migrateUserData.ts moves the 2.9.x disguise profile folder
//     (corespeechd/audiodg) back to "Natively" on first launch, so existing user
//     data stays in the brand profile while the process identity is disguised.
//
// NOTE: the bundle id (package.json build.appId, "ai.vexl.assistant") is
// deliberately LEFT as the 2.9.2 value. It is signature-/Keychain-/auto-update-
// bound, so keeping it means 2.9.2 users do not re-enter API keys and update in
// place. It is opaque (not an executable/Dock name), so it does not expose the
// visible app name. Normalising it is a separate, migration-bearing change.
//
// KEEP IN SYNC (static JSON that cannot require this file):
//   - package.json  →  "build" → "productName" (committed value; release-macos.yml
//     invokes electron-builder directly, so the committed value IS the release
//     identity) and  "build" → "win" → "executableName".
//   - package.json  →  "build" → "mac" → "extendInfo": CFBundleDisplayName =
//     "corespeechd" and the NS*UsageDescription strings ("This app needs …").
// ────────────────────────────────────────────────────────────────────────────
module.exports = {
  darwin: 'corespeechd',
  win32: 'audiodg',
};
