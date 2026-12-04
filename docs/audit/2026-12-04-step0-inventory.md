# STEP 0 — repo inventory at HEAD (read-only)

**Date:** 2026-12-04 · **Host:** macOS 27.2.1 / arm64 (Darwin 27.2.0) · **Checkout:** `/Users/quanlovesu/Desktop/natively-cluely-ai-assistant-main`
**HEAD:** `cda5341` ("Record end-to-end verify:release pass (2026-12-04)") at read time; three evidence commits were added afterwards (`986e774`, `f27cfec8`, `a1e38c93`). **Branch:** `main` · **package version:** 3.2.1 · **product brand:** Vexl

Everything below was read from this checkout unless the row says **UNVERIFIED**. `file:line` is the exact location checked.

## 1. Runtime and window creation

| Item | Finding | Evidence |
| --- | --- | --- |
| Electron | **43.9.0** | `package.json:439`; `node -e "require('electron/package.json').version"` |
| Node engine | `>=22.13.0`; host runs v25.8.1 | `package.json:engines` |
| App entry | `dist-electron/electron/main.js` (compiled from `electron/main.ts`, 13,376 lines) | `package.json:main` |
| Overlay window | frameless, `transparent: true`, `backgroundColor: #00000000`, `alwaysOnTop: true`, `skipTaskbar: true`, `hasShadow: false`; macOS adds `type: 'panel'` | `electron/WindowHelper.ts:868-905` |
| Overlay focus policy | created focusable, then Windows gets `WS_EX_NOACTIVATE` via `attachNoActivate`; macOS relies on NSPanel + nonactivating | `electron/WindowHelper.ts:907-916`, `electron/utils/windowsFocusPolicy.ts` |
| Always-on-top level | `setAlwaysOnTop(true, 'floating')` on overlay/pill/popover; one path uses `'screen-saver'` | `WindowHelper.ts:947,990,1331,2388,3124` (floating); `1862` (screen-saver) |
| Launcher window | frameless on Windows, `titleBarStyle: hiddenInset` on macOS, transparent, vibrancy on macOS, resizable 3:2 | `WindowHelper.ts:560-686` |
| Other windows | Settings, model selector, notes, cropper, popover catcher, pill, toggle, PDF export, capture host, exam toast — 10+ BrowserWindows | `grep -rn "new BrowserWindow" electron` (14 constructions) |
| `setContentProtection` | **PRESENT** — follows Undetectable mode and is re-applied to every window (launcher, overlay, settings, model selector, cropper, notes, pill, toggle, popover) | `electron/main.ts:1934-1938,10260-10264,10984-10989`; `electron/utils/stealthProtection.ts` |
| Native display-affinity call | No private/native call beyond Electron's documented `setContentProtection` (Win32 `SetWindowDisplayAffinity`, macOS `NSWindow.sharingType`). There is a native stealth module that force-applies sharingType at `ready-to-show` (**UNVERIFIED** exact native source location on this checkout; JS re-push exists) | `windowHelper` comment `:2750` region; `stealthProtection.ts:234-269` |
| Taskbar/Dock | `skipTaskbar` in Undetectable; macOS accessory activation policy + `app.dock.hide()`; Windows `WS_EX_TOOLWINDOW` policy | `WindowHelper.ts:360`, `electron/utils/windowsTaskbarPolicy.ts`, `electron/utils/macDockPolicy.ts` |

## 2. Capture path

- **Primary:** Electron `desktopCapturer.getSources()` — **not** `screenshot-desktop`, not native code. Three call sites in `electron/ScreenshotHelper.ts:267,519,631`; a 1×1 permission probe in `electron/main.ts:1083`.
- **Multi-monitor:** explicit setting `overlay | cursor | display:<id>`; a disconnected fixed display falls back to the default. Pure ordering/clamping in `electron/screenshotDisplay.ts` (tested without Electron `screen`).
- **DPI:** crop math uses each display's `scaleFactor` and the **thumbnail's actual pixel size**, with table-driven negative-origin / mixed-scale cases (`computeThumbnailCrop`, `electron/ScreenshotHelper.ts:147-352`; prior hardening fixed the left/top overhang bug).
- **Second capture stack:** `getDisplayMedia` (WebRTC) is exercised by `tests/capture/getdisplaymedia.check.mjs`; a browser-extension DOM path (`capture-dom`) is a text alternative, not a screenshot.
- **Fallback:** `BrowserPageCrop.ts` uses a PowerShell `-EncodedCommand`/`Add-Type` path on Windows for browser-page crops (EDR-visible; documented risk, not changed here).

## 3. LLM client

| Item | Finding | Evidence |
| --- | --- | --- |
| Providers | managed `natively`; Gemini, OpenAI, Claude, DeepSeek, Groq, OpenRouter, Ollama, LiteLLM, 9Router, NVIDIA NIM, Fluxion, AgentRouter, Codex CLI, Antigravity, user cURL templates | `electron/LLMHelper.ts:5768-5786` (fast switch) + `ProviderRouter.ts:511-612`; `electron/services/CredentialsManager.ts` |
| Default model IDs | `gemini-3.8-flash`, `gpt-5.4`, `claude-sonnet-4-6`, `deepseek-flash` (V4 Pro `deepseek-v4-pro`), Groq default `qwen/qwen3.8-27b`; AgentRouter default `agentrouter/gpt-5.6-sol` | `LLMHelper.ts:146,202-203,282`; `llm/deepseekModels.ts`; `ProviderRouter.ts:606-611`; `llm/agentRouter.ts:134` |
| Image encoding | `sharp` re-encode profiles: `fast` 1024 px q78 JPEG, `balanced` 1280 q85, `technical` 1536 q88, `best` 1920 q90; WebP available per provider hint; 4 MB body cap with up to 3 quality retries | `electron/services/screen/ImageOptimizer.ts:69-74,219-251` |
| Resolution actually used | coding/technical mode picks `technical` (1536 long edge); adaptive downgrade never downgrades below the technical preset on purpose | `electron/LLMHelper.ts:14359-14379`; `electron/llm/performance/wiring.ts:472-497` |
| 768 px WebP q70 | **NOT implemented** — the objective's proposed preset does not exist; current floor is 1024/1280 JPEG | `ImageOptimizer.ts` (no 768/q70 profile) |
| History per call | rolling transcript snapshot; prior-assistant answers are stripped unless the answer type allows `prior_assistant_responses`; no fixed "last N turns" constant — it is a layer-permission policy | `electron/llm/conversationHistoryPolicy.ts:1-70`; `electron/llm/contextRoute.ts` |
| max_tokens | one shared ceiling **16,384** (`MAX_OUTPUT_TOKENS`); per-provider caps (Claude 64,000, DeepSeek 393,216 clamped, LiteLLM 8,192 default, 9Router 64,000 default, NVIDIA 8,192, Ollama `num_predict` 8,192) | `LLMHelper.ts:388-446` |
| Streaming | yes — every provider is an `AsyncGenerator` (`streamWith*`), SSE; there is also a second vision "record" call in the answer path | `LLMHelper.ts:5768-5786`; prior audit §1 |
| Caching | in-memory `ImageOptimizer` output cache; Gemini prompt/cache helper; main-process answer cache for crash restore; cross-turn static-screen gate (`FrameChangeGate`); **no semantic answer cache** | `ImageOptimizer.ts:121-288`; `llm/GeminiPromptCache.ts`; `main.ts` restore cache; `services/screen/FrameChangeGate.ts` |
| Token/cost instrumentation | per-call usage exists in provider adapters (input/output/cached fields parsed); local token replay benchmark (`scripts/bench-token-replay.mjs`); **provider dashboard ground truth not reachable** (no keys/dashboard on this host) — **UNVERIFIED** | `electron/llm/performance/recorder.ts`; `scripts/bench-token-replay.mjs` |

## 4. Key storage

- **OS keyring via Electron `safeStorage`** (macOS Keychain / Windows DPAPI) into `userData/credentials.enc`.
- If the keyring is unavailable: AES-GCM fallback file `credentials.fallback.enc` with a per-install random salt (`credentials.salt`), machine-bound and explicitly "obfuscation-grade, never plaintext".
- Provenance hash + encrypted canary to detect a wrong/rotated keyring key; 3 consecutive decrypt failures ask the user to re-enter.
- **No plaintext provider keys in `settings.json` and none in `localStorage`.** Prior `verify:privacy` scanned the real userData folder and found zero provider-key shapes.
- Evidence: `electron/services/CredentialsManager.ts:1-60,494-724`; `electron/services/credentialFallbackCrypto.ts`; `scripts/verify-privacy-gates.mjs`.

## 5. Branch, remote, CI, license

| Item | Finding |
| --- | --- |
| Branch | `main` only; no tags; 209 commits |
| Remotes | `upstream` → the GitHub repo (added 2026-12-04 for STEP 5); **no `origin`**; no merge base with `upstream/main` because this snapshot's history was rewritten (see `docs/UPSTREAM.md`) |
| Submodules | `premium` → `https://github.com/Natively-AI-assistant/natively-premium.git` (private, **absent** in this checkout), `natively-api` → `https://github.com/evinjohnn/natively-api.git` (`.gitmodules`) |
| Workflows | `.github/workflows/`: `ci.yml`, `build-smoke.yml`, `release-macos.yml`, `release-windows.yml`, `windows-verify.yml`, `homebrew-cask-sync.yml`, `react-doctor.yml` |
| CI reality | `ci.yml` matrix = `macos-latest`, `windows-latest`, `windows-2022`; **never executed on GitHub from this checkout** — upstream is read-only here (no push rights), and the available `gh` token has scopes `gist, read:org, repo` (no `workflow`, which GitHub requires to push `.github/workflows`). See `docs/audit/2026-12-04-deliverables.md` §1. |
| License | **Natively Personal Use Source License v1.0** — source-available, "All rights reserved", personal/educational/research/non-commercial use. **Not OSI open source.** `LICENSE:1-5` |

## 6. Feature inventory (LOC excludes `__tests__` / `*.test.*`)

| Feature | LOC | Core to hotkey→capture→answer→HUD? |
| --- | ---: | --- |
| Electron main process (all) | 320,849 | — |
| Renderer components (`src/components`) | 94,231 | HUD/overlay UI = yes; settings/plans/calendar = no |
| Renderer libraries (`src/lib`) | 29,035 | shared logic; partly yes |
| LLM answer stack (`electron/llm`) | 51,782 | **yes** |
| `LLMHelper` (single file) | 16,524 | **yes** |
| Main process `electron/main.ts` | 13,376 | **yes** (orchestration/IPC) |
| Meeting notes/persistence (`services/meeting`) | 10,976 | no (post-meeting) |
| Screen pipeline (`services/screen`) | 5,340 | **yes** (capture→vision→dedupe) |
| Audio/STT (`electron/audio`) | 23,926 | no (live transcript feeds answers, but not the screenshot HUD path) |
| Context intelligence (`electron/context-intelligence`) | 16,951 | partly (context for answers) |
| Intelligence/routing (`electron/intelligence`) | 12,132 | partly |
| RAG (`electron/rag`) | 16,541 | no |
| Calendar (`services/calendar`) | 3,089 | no |
| Keybinds/global shortcuts (`KeybindManager.ts`) | 916 | **yes** |
| Stealth keyboard (`StealthKeyboardManager.ts`) | 730 | **yes** for typing path |
| Phone mirror (`PhoneMirrorService.ts`) | 2,749 | no (second-device path) |
| Cropper, settings, model selector, notes windows | ~2,000+ each | cropper yes; rest no |
| Premium (private submodule) | **absent** (53-line local shim) | licence/Pro gates — **UNVERIFIED** in this checkout |

The heavy majority of the 434k LOC is **not** on the hotkey→capture→answer→HUD path. The core path is roughly: `KeybindManager` → `main.ts` dispatch → `ScreenshotHelper` + `services/screen` → `LLMHelper`/answer stack → overlay renderer.

## 7. Explicitly UNVERIFIED here

1. Physical Windows 10/11 behavior (window levels, WDA, DPAPI, installer) — no Windows host.
2. OnVue / secure-browser behavior (Windows-only, needs a licensed VM) — see the stealth matrix.
3. Live provider dashboard token/cost ground truth — no API keys or dashboard on this host.
4. Real hotkey→answer latency — no provider credentials; only local/replay benchmarks were run.
5. `premium/` submodule contents and every Pro-gated path.
6. The exact native stealth module source (the JS-side re-apply is verified; the native side is only referenced by comments).

## 8. Method

Commands actually run for this inventory: `git status/log/remote`, `cat package.json`, `node -e` Electron version, `grep`/`read` over the files named above, LOC via `find`+`wc -l` excluding tests. No code was changed to produce this document.
