# Gate evidence — 2026-12-03 (rounds 1–2 of the hardening goal)

Scope: this checkout, macOS 27.2.1 (arm64). Windows work is reviewed and
covered by automated branch tests; it is NOT physically executed.

## Gate 1 — build, typecheck, lint, tests

| Gate | Command | Result |
| --- | --- | --- |
| Renderer build | `npm run build` | **exit 0** (Vite, 12.3 s) |
| Electron build | `natively_core_smoke=1 npm run build:electron` | **exit 0** |
| Renderer typecheck | `node node_modules/typescript7/lib/tsc.js -p tsconfig.json --noEmit` | **exit 0** |
| Electron typecheck | `node node_modules/typescript7/lib/tsc.js -p electron/tsconfig.json --noEmit` | **exit 0** |
| Lint | `npm run lint` (new ESLint flat config) | **exit 0** |
| Tests (main) | `npm test` (new `scripts/run-tests.mjs`) | **exit 0** — 18/18 chunks, 0 failed |
| Tests (renderer lib) | `npm run test:lib` | **exit 0** — 3,240 tests, 0 fail |
| Tests (components) | `npm run test:components` | **exit 0** — 978 tests, 0 fail |
| Tests (build scripts) | `npm run test:scripts` | **exit 0** — 395 tests, 0 fail |
| Full chain | `npm run verify:gates` | **exit 0** — typecheck + lint + privacy + outbound + all four suites + the crash harness |

The private `premium` submodule is not present in this checkout. The runner
skips 70 test files that need it (65 by source reference, 5 that reach it at
runtime through `ipcHandlers`/`LicenseManager`); 1,407 core files run. A local,
gitignored `premium/electron/services/licenseVerifyPolicy.ts` dev shim restores
the two exports the core app requires (`normalizePastedKey`,
`classifyProVerify`), so `typecheck:electron` and the core licence tests are
real. A checkout with the submodule runs every test unchanged.

`npm run verify:gates` chains typecheck + lint + the privacy/outbound gates +
all four test suites. The Parakeet/Nemotron idle-timeout test exposed a real
race (a partial file recreated after cleanup when `destroy()` beat the stream's
lazy open); both downloaders now open the file synchronously before streaming.
The round-1 component/lib suites also had pre-existing source-vs-test drift
(brand copy moved behind `brandOrNeutral`); those pins were brought back in
step with the source and the i18n scan now understands brand-bearing strings.

## Gate 2 — keys at rest and non-configured traffic

- `npm run verify:privacy` (new): scans the real user-data folder
  (`~/Library/Application Support/Natively`) and tracked source text for
  provider-prefixed key shapes; asserts no PostHog/Axiom/Sentry dependency or
  reference; asserts the remote funnel requires `telemetryEnabled === true`.
  **PASS** — zero plaintext keys found on disk or in tracked sources.
- `Issue322KeychainPersistence` (keychain/DPAPI + encrypted fallback): **10/10 pass**.
- Remote funnel telemetry is now **opt-in**. A packaged install with no setting
  sends no funnel event and tags no checkout link (new test;
  `FunnelTelemetry` **39/39**).
- `npm run verify:outbound` (new): inventories every hardcoded host in the
  main process (49 origins across 870 files), refuses an unreviewed one, and
  classifies each as a provider / OS surface / link / opt-in endpoint. **PASS**.
  User-configured hosts (custom base URLs, Ollama, extension allowlists) come
  from settings at runtime and are allowed by construction.
- `npm run audit:egress` (new): boots the app with an isolated profile and
  `NATIVELY_EGRESS_AUDIT=1`, records every global `fetch` origin, and checks it
  against the same reviewed inventory. A 45-second boot recorded **17 requests
  to 4 hosts** — `localhost` / `127.0.0.1` (local model + phone-mirror calls),
  `api.natively.software` (one managed call) and one managed edge endpoint.
  No third-party analytics or unreviewed domain appeared; exit 0.
- Packaged build: built an Intel `.app` (`electron-builder --mac --dir --x64`,
  icon override for this non-Xcode-26 host), verified its identity
  (`ai.vexl.assistant` / `corespeechd` / `Vexl`), and booted it under Rosetta
  with the egress ledger. **13 requests, 2 hosts** — `localhost` (Ollama
  `/api/tags`) and `api.natively.software`; no unreviewed domain.
- Still not proven: a kernel/packet-level capture (the ledger wraps global
  `fetch`; native sockets in dependencies would bypass it).

## Windows capture exclusion (code-level, CI)

`tests/capture/windows-affinity.check.mjs` (run by `npm run test:capture:win`,
by the **CI matrix** on both `windows-latest` and `windows-2022` hosts for every
push/PR, and by the Windows release workflow) creates a control
and a protected window, then reads the Win32 flag back with
`GetWindowDisplayAffinity`: protected must report `WDA_EXCLUDEFROMCAPTURE`
(0x11) or `WDA_MONITOR` (0x01), control/off must report 0, and a `skipTaskbar`
window must carry `WS_EX_TOOLWINDOW`, and a non-focusable window must carry
`WS_EX_NOACTIVATE`. Pure parsing is covered by
`windowsAffinity` 3/3. This is the Windows half of gate 3; running it needs a
Windows host (the workflow does).

## Packaging identity

A real `electron-builder --mac dmg --x64` run produced
`corespeechd-3.2.1-x64.dmg` (677 MB), mounted it as **/Volumes/Vexl**, and the
app inside passed `verify-packaged-identity` (and the standard framework /
signature verification). The build used an icon override because this machine
lacks Xcode 26's `actool`; the release runner (`macos-26`) builds the real
Icon Composer document and the Parakeet helper.

An earlier `electron-builder --mac --dir` run produced an app with **CFBundleIdentifier
`ai.vexl.assistant`, CFBundleName `corespeechd`, CFBundleDisplayName `Vexl`** —
verified directly from the built Info.plist. Full packaging stops at the
Parakeet Neural Engine helper, which requires Xcode 26 / Swift 6.2; the release
workflow runs on `macos-26`, and both release workflows now call
`verify-packaged-identity.mjs` on their artifacts.

## Setup — first-run BYOK + installers

- The welcome screen offers “Use my own API keys”, which opens Settings › AI
  Providers and finishes onboarding (translated in ru/zh/ja/es). Covered by
  `FirstRunByok2026_12_04`.
- `.github/workflows/release-windows.yml` builds the NSIS setup + portable
  `.exe` on `windows-latest` (optional Authenticode secrets); the macOS
  workflow builds the signed/notarized DMG. `packaging-config` pins both.

## BYOK provider coverage

`ByokProviderCoverage` pins a live streaming path for each requested family —
OpenAI (`streamWithOpenai`/SDK), Anthropic (`streamWithClaude`/SDK), Gemini
(`streamWithGeminiModel`/SDK), OpenRouter and Ollama — and that the fast-model
seam still covers user-provided endpoints. The selected model is used for vision
when it supports images; local models resolve a dedicated vision model.

## Security — renderer isolation

`RendererSecurityFlags` scans every `webPreferences` block (10 windows): all
explicitly set `contextIsolation: true` / `nodeIntegration: false`, and no file
enables node integration. It also pins the shell CSP (`object-src 'none'`,
`base-uri 'none'`, no `unsafe-eval`, no `unsafe-inline`/remote scripts) and the
capture fallback page (`default-src 'none'`).

## Security — IPC validation

`electron/utils/ipcSchemas.ts` holds shared Zod schemas. `open-external` now
refuses anything but a bounded https / `x-apple.systempreferences` URL before
`shell.openExternal`, and `set-model` only accepts a bounded model selector
before the router sees it. `IpcSchemaValidation` covers valid/invalid inputs and
pins both call sites. Remaining handlers are still hand-validated; converting
the rest is follow-up work.

## Gate 2 — outbound domain allowlisting

The reviewed inventory is shared from `src/lib/outboundHosts.mjs`. The runtime
ledger can additionally ENFORCE it with `NATIVELY_EGRESS_ENFORCE=1`: an
unreviewed host is answered locally with 403 `outbound_blocked`, loopback and
user-configured provider hosts (registered from cURL templates) pass. Off by
default so managed/custom setups keep working. `audit:egress:enforce` boots with
it on; the boot completed cleanly.

## Gate 3 — capture exclusion

Two independent stacks are checked on macOS:

- `desktopCapturer` (Electron's screen thumbnail API): protected **0.0%** vs
  control **99.4%**, protection-off **99.5%**, re-protected **0.0%**.
- `navigator.mediaDevices.getDisplayMedia()` (the WebRTC path a browser-based
  proctor uses): protected **0.04%** vs control **2.97%**, protection-off
  **2.61%**, re-protected **0.04%**. Run with `npm run test:capture:gdm`.



`tests/capture/capture-exclusion.check.mjs`, run in Electron on this Mac:

```
A protected on : protected=0.0% control=99.4%
B protection off: protected=99.5% control=99.4%
C re-protect + hide/show: protected=0.0% control=99.4%
PASS on darwin 27.2.1
```

The harness was fixed for colour-managed displays (P3/macOS colour management
moved `rgb(10,200,80)` to `(91,197,95)`, so the old exact-RGB check reported
"control not visible"). It now measures each window's own device-pixel
rectangle and accepts the colour-managed tint, with phase B still proving the
capture is not blind.

A fresh run on the current build passes: protected **0.0%** vs control
**99.4%**, protection-off **99.5%**, re-protected **0.0%**. An earlier re-run
had been inconclusive because the display was asleep (macOS returns an empty
`desktopCapturer` source list); `pmset displaysleepnow` + `caffeinate -u`
restores it, and the harness now names that cause.

New `npm run test:stealth:mac` boots the real app in Undetectable mode with an
isolated profile and reads the OS's own view: `lsappinfo` reports
**type="UIElement"** (accessory — no Dock tile, absent from Cmd-Tab), all seven
window titles are **"corespeechd"**, and no brand name is present. **PASS**.

Taskbar/Dock/switcher absence is covered by automated tests
(`WindowsTaskbarPolicy`, `ActivationPolicyOrdering`, `DockTransition`,
`UndetectableDockLeak*`) but **requires physical Windows + macOS verification**
(Spotlight/Alt-Tab/Dock/Mission Control/OBS).

## Token efficiency — per-session cap

[SessionTokenBudget](electron/services/sessionTokenBudget.ts) estimates tokens
from characters (~4 chars/token, deterministic for every provider) and counts
each finalized answer. `sessionTokenCap` / `NATIVELY_SESSION_TOKEN_CAP` (0 =
unlimited) gates every paid entry point in `IntelligenceManager` — automatic
answers, manual chat, code hint, brainstorm, recap, clarify, follow-ups and live
helpers — and records refusals. A new meeting resets the ledger; `get-session-budget`
exposes it, and the cap is editable in Settings (live, no restart). Coverage: `SessionTokenBudget` 10/10.

## BYOK provider coverage

`ByokProviderCoverage` pins a live streaming path for each requested family —
OpenAI (`streamWithOpenai`/SDK), Anthropic (`streamWithClaude`/SDK), Gemini
(`streamWithGeminiModel`/SDK), OpenRouter and Ollama — and that the fast-model
seam still covers user-provided endpoints. The selected model is used for vision
when it supports images; local models resolve a dedicated vision model.

## Security — renderer isolation

`RendererSecurityFlags` scans every `webPreferences` block (10 windows): all
explicitly set `contextIsolation: true` / `nodeIntegration: false`, and no file
enables node integration. It also pins the shell CSP (`object-src 'none'`,
`base-uri 'none'`, no `unsafe-eval`, no `unsafe-inline`/remote scripts) and the
capture fallback page (`default-src 'none'`).

## Security — IPC validation

`electron/utils/ipcSchemas.ts` holds shared Zod schemas. `open-external` only
accepts a bounded https / `x-apple.systempreferences` URL, `set-model` only a
bounded model selector, every `*-api-key` setter only a bounded string (empty clears) with no control
characters (one central guard covers all 18 channels), and `set-setting` only
allowlisted keys with that key's own value type (boolean, disguise enum, bounded string). `IpcSchemaValidation` covers valid/invalid
inputs and pins all three call sites.

## Gate 4 — display refresh and renderer crash

- `display-metrics-changed` is now bound (debounced 250 ms) to
  `AppState.recoverAfterDisplayChange()`: launcher bounds are clamped/centred
  onto a surviving display, filled/zoomed state follows, the overlay group is
  re-clamped, content protection is re-applied to every window, and the macOS
  dock/stealth loop is re-asserted. `DisplayChangeRecovery` **7/7 pass**
  (bounds math is platform-neutral; Windows and macOS share it).
- Finalized answers (suggested / manual / refined) are cached in the MAIN
  process, meeting-scoped, bounded at 20 and 30 minutes. A reloaded renderer
  pulls them once on mount via `get-restorable-answers`; the cache is cleared
  where a meeting actually starts. `RendererCrashAnswerRestore` **6/6 pass**.
  The existing `render-process-gone` auto-reload (crash-loop capped at 3/60 s)
  remains the recovery path.
- End-to-end harness added: `node scripts/run-electron-check.mjs
  tests/crash/crash-restore.check.mjs` creates a real BrowserWindow behind the
  real main-process cache + IPC pull, calls `forcefullyCrashRenderer()`, reloads
  the way main.ts does, and stops the clock when the answer is on screen.
  **PASS — 105/101/98 ms**, re-run 108/103/160 ms across three cycles (budget 500 ms), window
  and content protection intact. `npm run test:crash` runs it; it is part of
  `verify:gates`.

## Gate 5 — token profiler

`node scripts/bench-token-replay.mjs --frames=20 --scenarios=static,static_noise --strategies=baseline,cross_turn --assert`

- `static`: 20 captures → **1 sent**, 87% fewer whole-turn tokens.
- `static_noise`: 20 captures → **1 sent**, 90% fewer.
- Verdicts: `h_crossTurnZeroVisionTokensOnUnchangedScreens: true`,
  `i_crossTurnNeverMissesARealChange: true`, `j_crossTurnPayloadBounded: true`
  (image token ceiling held at the 1536 px `technical` profile).
- `VisionStaticScreenGate` **7/7**: 20 separate captures of an unchanged screen
  send exactly one image; a changed screen, a new scope, a missing file and a
  junk file are all sent; `clear()` reopens the first send.

The gate compares dHash (≤6 bits) AND a 64×36 luma grid (<8 changed cells)
AND mean luma (≤2). It is wired into the answer image path after the in-request
tray collapse, before optimization/upload, and preserves formula images. A
non-decodable frame is always sent.

## Rebrand (round 2)

- The user-visible product is now **Vexl** (4 letters):
  - renderer text is rewritten at build/dev time (`vite.config.mts`
    `brandRendererText`), which covers onboarding, settings, guides, dialogs,
    alt text and prompts without touching identifiers / `natively_sk_` keys /
    `natively.software` domains / `NATIVELY_*` env vars;
  - native dialogs route through `brandOrNeutral` (Vexl, or "This app" while
    undetectable); meeting/calendar/OAuth copy is branded;
  - macOS `CFBundleDisplayName` = Vexl via `scripts/brand-name.cjs` and the
    ad-hoc signer (CFBundleName stays the stealth alias — the v2.9.1 crash
    guard), Windows shortcut name and DMG volume = Vexl;
  - a new V icon is generated on Apple's icon grid for the bundle, Dock tile,
    Windows `.ico` and PNGs (`scripts/generate-brand-icons.mjs`), and the
    inlined OAuth icon was regenerated;
  - README + 50 docs files branded (org/repo URLs and release history kept).
- The on-disk executable / bundle-name identity deliberately stays
  `corespeechd` / `audiodg` (process sanitization), but the bundle id is now
  `ai.vexl.assistant` (`build.appId`, Windows AUMID, TCC repair and the
  Homebrew zap paths). macOS may ask for screen/mic permission once more after
  the identifier change; Keychain's safeStorage item is keyed by app name, not
  bundle id, so stored keys survive.

## Not done / remaining

- Physical Windows verification of the new bundle id / AUMID and installer.
- Physical Windows 10/11 run: capture exclusion, Alt+Tab/Taskbar, DPAPI,
  installer.
- Runtime network egress capture (gate 2 second half).
- Full premium-dependent suite (private submodule).

## OS capture boundaries (documented, name-level)

- **What the app excludes itself from (user-mode APIs):** Electron's
  `win.setContentProtection(true)` → `SetWindowDisplayAffinity(hwnd,
  WDA_EXCLUDEFROMCAPTURE)` on Windows 10 2004+/11 (WDA_MONITOR below that
  build), and `NSWindow.sharingType = .none` on macOS. That covers
  `desktopCapturer`, `getDisplayMedia()`, OBS/ffmpeg Desktop Duplication and
  ScreenCaptureKit clients that honor sharingType.
- **Not covered by any user-mode exclusion:** kernel-level capture drivers
  (capture-card hardware, some EDR/DLP agents, a hypervisor screen recorder),
  and macOS 15+ ScreenCaptureKit clients that ignore `sharingType` (recorded as
  `unverified` in `utils/stealthProtection.ts`). Those require OS-level
  virtualization or a kernel extension, which an Electron app cannot do.
- **Switchers:** Windows `WS_EX_TOOLWINDOW` / `WS_EX_NOACTIVATE`
  (`windowsFocusPolicy`, `windowsTaskbarPolicy`), macOS `LSUIElement` /
  accessory activation policy + `app.dock.hide()`. Verified by unit tests; the
  physical Dock/Alt-Tab check is still pending.

## Cross-platform analysis

- Shared, platform-neutral and executed here: display-recovery bounds math,
  vision gate, answer cache, privacy scan, ESLint/typecheck/build.
- macOS-only executed: `setContentProtection` → `NSWindowSharingNone`
  (`desktopCapturer`), dock/activation-policy re-assert.
- Windows branches reviewed + unit-tested, not executed:
  `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` via the same
  `setContentProtection` path, `WS_EX_TOOLWINDOW`/`WS_EX_NOACTIVATE`
  (`windowsTaskbarPolicy`, `windowsFocusPolicy`), DPAPI via `safeStorage`.
