# Vexl 3.2.1

Vexl is the production identity of this release. The app presents as **Vexl**
in the UI, Finder/Spotlight, the macOS DMG volume, the Windows shortcut and the
docs. The executable, bundle name and helper names remain the stealth aliases
(`corespeechd` / `audiodg`), and the bundle id is `ai.vexl.assistant`.

## Highlights

- **Stealth** — `NSWindow.sharingType = .none` / `WDA_EXCLUDEFROMCAPTURE`,
  accessory (no Dock/Cmd-Tab) on macOS, `WS_EX_TOOLWINDOW` +
  `WS_EX_NOACTIVATE` on Windows; sanitized process and window titles.
- **Resilience** — display changes restore placement and re-assert capture
  exclusion; a crashed renderer reloads and restores the meeting's answers from
  the main process in ~100 ms.
- **Token efficiency** — perceptual frame gate sends an unchanged screen once,
  then zero times; adaptive JPEG downscale; per-meeting token budget.
- **BYOK / privacy** — OpenAI, Anthropic, Gemini, OpenRouter, Ollama; keys in
  the OS vault; remote telemetry opt-in; BYOK-only mode answers managed-backend
  calls locally; Zod-validated IPC; reviewed outbound-host inventory.
- **Setup** — first-run welcome offers “Use my own API keys”; macOS DMG and
  Windows NSIS/portable installers; `Scripts/verify-packaged-identity.mjs`
  guards the stealth/brand split.

## Compatibility

- macOS 14+ (Apple Silicon and Intel), Windows 10 19041+ / Windows 11 x64.
- Existing user data and stored keys survive the bundle-id change; macOS may
  ask for screen/microphone permission once more.

## Install

- macOS: `Vexl` DMG (volume) containing `corespeechd.app`.
- Windows: NSIS setup or portable `.exe`.

## Known limits

- Physical Windows results are produced by the CI matrix
  (`test:capture:win`) and the Windows release workflow; they were not run on
  this development checkout.
- Kernel-level capture (capture cards, EDR/DLP, hypervisor recorders) is outside
  any user-mode exclusion API.
