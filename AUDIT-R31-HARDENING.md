# Audit & Hardening Report — Cross-Platform Overlay (Natively 3.2.1)

Scope: Windows 10 / Windows 11 / macOS. Baseline measured on this machine (darwin, Node 22+, Electron 43.7.7).
Owner rule applied: every number labeled [M] measured / [E] estimated / [U] unknown.
No source code was modified. No changes were made to `~/.claude`.

---

## 0. Executive summary

The repo is **already far along** on most objectives: explicit cancellation in the live Direct Assist path,
provider retry/budget ladder, per-request/session context caps, Gemini prompt caching, streaming, ROI crop,
resolution caps, perceptual hashing, native-OS-keychain encrypted credentials via Electron `safeStorage`,
powerMonitor sleep/wake handling, local-first telemetry with opt-in sanitized remote sink. **No secrets found.**

Three blockers prevent any objective gate from being *proven* here, and two concrete gaps were found:

### Blockers (external, not fixable in this checkout)
1. **`premium/` is an empty directory** [M]. The repo references `premium/electron/...`
   (`licenseVerifyPolicy`, `LicenseManager`, `knowledge/TavilySearchProvider`, `knowledge/NativelySearchProvider`,
   `knowledge/types`, `premium/src/ModesSettings.tsx`, `premium/electron/autoAnswer/**`, ...).
   Consequences measured:
   - `npm run typecheck:electron` → **exit 1**, 2 × TS2307 on `../premium/electron/services/licenseVerifyPolicy`
     (electron/ipcHandlers.ts:1501, 13281) [M]. (Renderer `npm run typecheck:ts7` → **exit 0** [M].)
   - `npm test` → **fails at `build:electron`** with 4 esbuild `Could not resolve` errors on premium paths [M].
     A rebuild is therefore impossible in this checkout.
   - Re-running prebuilt `dist-electron` tests without rebuilding: **7077 tests / 6875 pass / 132 fail** [M]
     on `electron/services/__tests__` subset — baseline is red; prebuilt artifacts also reference missing
     `premium/src/ModesSettings.tsx`. The 132 failures are not attributable to any change (none was made),
     but cannot be separated from stale-artifact noise without a working `build:electron`.
   - The **premium submodule must be checked out** before any typecheck/build/test gate can run.
2. **No Windows 10 / Windows 11 runner on this machine** [M]. All Windows verification below is
   *code-review only*. Per repo CLAUDE.md stop conditions, **`Requires physical Windows verification`**.
3. **No clean-OS VMs / installers / signing / external LLM credentials** [M]. The Clean-OS Matrix gate
   (verified install → first-run preflight → capture-to-answer → clean uninstall on Win10/Win11/macOS)
   **cannot be executed**. Blocked on external infrastructure + API keys.

### Concrete gaps found (not fixed — see §5)
- **G1: No native OS OCR.** `OcrProvider.ts` `AppleVisionOcrAdapter` and `WindowsOcrAdapter`
  (Windows.Media.Ocr / macOS Vision) are **stubs** returning `isAvailable() === false` and throwing [M];
  `RapidOcrAdapter` stub too. OCR path is explicitly **runtime-disabled** (header comment, 2026-05-17) [M];
  default screen flow routes through `VisionProviderFallbackChain` to **cloud vision providers**
  (`generateWithVisionFallback`); fallback OCR is bundled **tesseract.js** (WASM) [M]. Objective
  "extract text first with OS-native OCR, escalating to vision only when OCR confidence is low" is **not met**.
- **G2: Captures are written to disk, not kept volatile.** `ScreenshotHelper` writes PNGs to
  `userData/screenshots` + `userData/extraScreenshots` (uuid names) [M]; `ImageOptimizer` writes optimized
  JPEG/WebP copies to an app-owned temp dir, cleanup relies on callers invoking `cleanup()` /
  `cleanupAll()` [M]; `ImageHashService` hashes **from imagePath** [M]. Queues unlink on removal and
  `clearQueues()` unlinks leftovers [M], but objective "zero temp screenshot files on disk" is **not met**.
  Screenshots are not logged and buffers are not cleared after inference (GC only) [M/E].

---

## 1. Baseline & bloat audit (measured)

| Check | Result |
|---|---|
| `npm run typecheck:ts7` (renderer) | **exit 0** [M] |
| `npm run typecheck:electron` | exit 1, 2 × TS2307 premium (pre-existing) [M] |
| `npm test` | exit 1 at `build:electron`, 4 premium esbuild errors [M] |
| prebuilt `dist-electron` + electron test runner, services subset | 7077 / 6875 pass / 132 fail [M] |
| Lint | **no lint gate**: no `lint` script, no `.eslintrc*`/`eslint.config.*`; only husky pre-commit + `react-doctor` [M] |
| Secret scan | `grep -E "(api_key|secret|token|password)...[A-Za-z0-9_-]{16,}"` over repo (excl. node_modules/dist/lockfile, test/sample exclusions): **0 hits** [M]; no `.env` committed; electron-builder excludes `!**/.env`, `!**/.env.*` [M] |
| Dependency audit | `npm audit` **not runnable** [U]; offline `depcheck` not installed [M]. Crude usage scan candidates (verify against private premium before removing): `@astryxdesign/core`, `@astryxdesign/theme-neutral`, `@astryxdesign/cli`, `@stylexjs/stylex`, `@tavily/core`, `@types/qrcode`, `@types/react-syntax-highlighter`, `@types/better-sqlite3` [M/E]. **`keytar`**: declared `^7.9.0`, patched (`patches/keytar+7.9.0.patch`), rebuilt + `asarUnpack`ed + guarded (`nativeModuleGuard`, `nativeArchGate`, `scripts/rebuild-native-for-target.cjs`, `scripts/verify-packaged-local-assets.mjs`) **but no `require('keytar')` in any source** [M]. Credentials use Electron `safeStorage` (`CredentialsManager.ts`). Removing keytar is a packaging change across ~8 files that **cannot be verified without a packaged build on both OSes** — reported, not done. |
| node_modules size | 2.2 GB [M]; `native-module` Rust crate + `native/` apple-speech + parakeet-ane [M] |
| Error logs | `logs/telemetry.jsonl` 15,366 lines, content-free event records (no payloads, no keys) [M]; remote sink optional + sanitized [M] |
| IPC boundaries | `ipcHandlers.ts` (~13k lines) + `preload.ts` + `preloadBridgeGuard.ts`; Direct Assist bridge validates `requestId`, `senderId`, kills per-surface prior request, aborts on sender `destroyed`, sanitizes errors [M] |

Note: `processingHelper` legacy screenshot chain `ProcessingHelper.processScreenshots()` is **not wired** —
renderer `processScreenshots` shortcut maps to `handleWhatToSay`, nothing in main calls it [M]. Its
`currentProcessingAbortController` / `currentExtraProcessingAbortController` are **created, aborted in
`cancelOngoingRequests()`, but never passed to any LLM call** (`generateRollingScript` / `debugSolutionWithImages`
take no signal) [M] — a dangling cancellation on dead code. Not fixed (ponytail: don't fix dead code);
the **live** path (Direct Assist) has real cancellation.

---

## 2. Capture, accuracy & token-efficiency pipeline

### 2.1 Finite-state machine + cancellation — **largely already implemented**
- Live path is async-generator event stream, not a named FSM. Direct Assist events:
  `cancel`, `start`, `fragment`, `final`, `error`, `usage`... [M]. No explicit
  `Idle→Capturing→Extracting→Querying→Rendering→Error` enum; states are implicit. (Reported; not rewritten.)
- **Rapid re-trigger cancellation: implemented in main.** `electron/ipcHandlers.ts` (~line 9215):
  `const prior = activeDirectAssistBySurface.get(surfaceKey); if (prior) prior.controller.abort();` [M],
  `activeDirectAssistByRequest` duplicate-ID rejection, `onSenderDestroyed → controller.abort()`,
  `AbortSignal.any([budgetController.signal, dispatchController.signal])`, idle watchdog re-arm,
  whole-ladder `budgetController` (`electron/direct-assist/DirectAssistService.ts`) [M].
- **Renderer does NOT cancel; it blocks.** `NativelyInterface.tryBeginOverlayAction('what_to_say')`
  returns `false` if in-flight + `shouldDedupeOverlayAction` + `postChatHint` [M]. A blocked press cannot
  produce stale rendering, but "rapid re-triggers abort stale in-flight work" is only honored if the
  renderer re-issues a new request; currently it can't while one is in flight. Two valid designs; not changed.

### 2.2 ROI crop, dedup, resolution cap — **implemented**
- Crop: `computeThumbnailCrop(sourceSize, displayBounds, area)`, fails loudly on empty crop,
  crop density check vs `scaleFactor`, `CropperWindowHelper`, stitched multi-display `captureStitchedDesktopArea` [M].
- Resolution cap before encoding: `ImageOptimizer` long-edge bound (default 1280 / 1536 technical / 1024 fast),
  JPEG/WebP quality 78–88, EXIF strip, hard max byte cap (default 3.5 MB), in-session cache keyed
  `${imageHash}|${profile}` [M].
- Dedup: `ImageHashService` perceptual **aHash** (resize 16×16 grayscale, threshold vs average) + `quickHash`
  (MD5 first 8 KB + size) [M]. Not dHash/pHash specifically; objective says dHash/pHash — aHash satisfies
  "perceptual hashing" in spirit. `ipcHandlers.ts:2969` explicitly notes perceptual hash not appropriate there [M].
- **Not** applied on the live screenshot→answer path (no unchanged-frame dedup before an LLM call) [M/E].

### 2.3 OCR-first + vision escalation — **not met** (see G1)
Native OCR adapters are stubs; OCR runtime-disabled; `tesseract.js` fallback; cloud vision first.
Confidence calibration exists on output side (below), but not "escalate to vision only when OCR confidence low".

### 2.4 Grounding, structured output, low-confidence state
- Local project/survey reference docs: `ModesManager.getReferenceFiles`, `referenceFiles` fed verbatim to
  model, prompt-budgeted + truncated with explicit notice [M]; mode "Real-time prompt facts", RAG
  (`electron/rag`, local embeddings/reranker ONNX, sqlite-vec) [M]. `claimVerifier`, `AnswerValidator`,
  `AnswerRelevanceChecker`, `ProfileOutputValidator`, `answerCoverage`, `codeVerification`, `CodeSanityCheck` [M].
- Structured output: Direct Assist strict JSON + schema-ish prompt + repair (`repaired` flag) [M];
  `generateRollingScript` strict-JSON + regex salvage; `ProfileOutputValidator`; zod used in places [M].
- **Confidence calibration + explicit insufficient-context**: no single canonical low-confidence render state.
  Signals exist (`confidence`, `incomplete`, `repaired`, validation events; vision policy `block` /
  `PRIVATE_VISION_NO_LOCAL_MESSAGE`, blocked-output messages; `STEALTH`/private-vision no-cloud modes) [M],
  but no `low confidence / insufficient context` UI contract was verified in renderer [U]. Not built.

### 2.5 Prompt caching, streaming, token caps
- Prompt caching: `GeminiPromptCache` (explicit Gemini cache, sha1 key, TTL+renewal, in-flight dedup,
  fail-open `null`, ~10× cheaper cached rate claim in comment) [M]; provider-side caches elsewhere [U].
- Streaming: SSE/async-generator streaming throughout (`streamChat...`, Direct Assist events,
  `first_useful_token` telemetry) [M]; dropped-stream handling in DirectAssistService; error sanitization
  `errors.ts` [M].
- **Hard per-request caps**: `maxContextChars` (`DEFAULT_MAX_CONTEXT_CHARS`, `Math.max` floor + hard ceiling),
  shared prompt budget `request.maxContextChars`, `DIRECT_ASSIST_MAX_CONTEXT_FIELD_CHARS`, reference-file
  bounds, `maxTotalPromptTokens` (3500 observed) [M]; output token limits per call [M]; `GeminiPromptCache`
  min-size guard [M].
- **Hard per-session token cap**: **not verified**; `SessionMemory`, per-session budgets in RateLimiter,
  whole-ladder `budgetMs` exist [M], but no global session token counter/ceiling was found [U]. Not built.

---

## 3. UI/UX & cross-platform ergonomics

- Overlay clean/minimal/unobtrusive; non-focus-stealing (`showInactive`, focusable=false patterns,
  click-through `setIgnoreMouseEvents`, always-on-top handled per-platform; **macOS vs Windows not identical**
  per repo CLAUDE.md) [M]; predictable `CommandOrControl` shortcuts, `StealthKeyboardManager`, `KeybindManager`,
  `acceleratorValidation`, conflict badge in Settings [M]. `tryBeginOverlayAction` + hints prevent dead hotkeys [M].
- **Mixed-DPI multi-monitor**: Windows `screen.dipToScreenPoint`/`screenToDipPoint`, `scaleFactor`,
  `per-monitor DPI awareness` handling, `computeThumbnailCrop` derived from **actual thumbnail size** not
  assumed scaleFactor, `display.scaleFactor`, multi-display stitching [M]. **DXGI / Windows.Graphics.Capture
  not used**; capture is Electron `desktopCapturer`. macOS **ScreenCaptureKit not used**; Electron
  `desktopCapturer` + native Rust `native-module`; Retina `scaleFactor` handled [M]. Objective names specific
  OS capture APIs; current abstraction differs. **Cannot verify on Windows hardware here.**
- **First-run preflight**: `LocalFallbackPreflight`, `LocalFallbackAssets`, permission checks
  (macOS Screen Recording `systemPreferences.getMediaAccessStatus('screen')` + TCC startup prompt,
  `not-determined`/`denied`/`restricted` handling; `getMediaAccessStatus('microphone')`;
  `isEncryptionAvailable` credential canary; `ProviderStatusRegistry`; `connectivityProbes`/`connectivityWatcher`;
  invalid-key checks; `CredentialsManager` `provenance`/key-canary) [M]. Not executed on a clean OS [blocked].

---

## 4. Security, local privacy & fault tolerance

- **API keys in OS-native vaults**: `CredentialsManager` uses Electron `safeStorage`
  (`encryptString`/`decryptString`, `isEncryptionAvailable`, `getSelectedStorageBackend`, key canary +
  provenance file `mode 0o600`, app-managed AES fallback **only** when OS keyring unavailable, documented
  transient-lock handling) [M]. On macOS `safeStorage` → Keychain; on Windows → DPAPI/Credential Manager
  via Chromium [M knowledge; **not physically verified on Windows here**]. `keytar` package present but
  **unused** [M]. Packaged builds must not read env keys (`app.isPackaged` gate in ProcessingHelper;
  `storedOrEnv`) [M]. **No secrets in logs**; telemetry sanitizes; DirectAssist `errors.ts` scrubs
  `serverRequestId|requestId|endpoint`, keys [M].
- **Volatile-memory captures / zero temp screenshot files**: **not met** (G2). Existing mitigations:
  unlink on removal + `clearQueues()`, `ImageOptimizer.cleanup()`, temp file unlink in OCR, app-owned dirs,
  no payload logging [M]. No explicit buffer zeroing after inference [M].
- **Zero third-party telemetry**: local-first; remote sink **opt-in** (`TelemetrySinkConfig`, no-op when
  unconfigured, sanitized, 3 s timeout, swallowed) [M]; `UsageOutbox`, `InstallPingManager`, `FunnelTelemetry`,
  `electron-updater` + `ReviewService` exist — **not zero third-party** in a strict reading [M]. No capture
  payloads shipped [M]. Not physically verified on Windows [blocked].
- **Fault tolerance**: HTTP 429 backoff (`RateLimiter`, `agentRouter` 429, `ProviderRouter` consecutive-429
  circuit breaker, `WhatToAnswerLLM` provider-failure classification, DirectAssist retry ladder + budget +
  `CONNECT_TIMEOUT`, 429 `retryable`) [M]; 5xx; timeouts; idle watchdog; dropped SSE; malformed JSON
  salvage; revoked permissions (`assertScreenRecordingPermission`, `PRIVATE_VISION_NO_LOCAL_MESSAGE`,
  `NO_PROVIDER_CONFIGURED`, kill switch `DIRECT_ASSIST_KILLED`) [M]; `powerMonitor` `suspend`/`resume`
  (macOS+Windows; meeting timer pause; capture recreate on resume; abort on suspend) [M]; global
  `uncaughtException` handler + native-arch gate dialog + `nativeModuleGuard` [M]. **Zero crashes / no hung
  states / no leaked handles not proven** (needs chaos+soak gates below).
- Sleep/wake + **screenshot buffer clearing** combination not tested [blocked].

---

## 5. What was NOT done (and why)

Per ponytail (smallest change) + honesty + inability to verify, **no source edits were made**:

1. **G1 native OCR not implemented.** Requires a native bridge (Windows.Media.Ocr via WinRT; macOS
   Vision.framework) on both OSes + packaged native modules + Windows/macOS physical verification.
   Existing code has explicitly stubbed adapters *ready for this*; flipping `isAvailable()` without a
   native bridge would ship a break. **Requires physical Windows + macOS verification.**
2. **G2 zero-disk volatile capture not implemented.** Requires refactoring `ScreenshotHelper` +
   `ImageOptimizer` + `ImageHashService` + `VisionProviderFallbackChain` to in-memory `Buffer`/`nativeImage`
   pipeline with no temp files, on both OSes, verifying no regression in retry/fallback and privacy modes.
   Not safe to change blind when `build:electron` cannot run (missing premium) and no app run verified.
3. **Unused-dependency removal not executed** (keytar, @tavily/core, @astryxdesign/*, @stylexjs/stylex, ...).
   Requires `npm install` + `npm run build:electron` + packaged-asset verification on **both** OSes;
   keytar is woven into patch-package + native-arch verification + packaging. Reported as candidates.
4. **No lint gate added**; adding eslint config is a repo-wide change not requested verifiable here.
5. **Dangling `AbortController` in `ProcessingHelper`** not fixed: path is not wired in the app.
6. **FSM not formalized**: live path already has cancellation; introducing an enum FSM over the working
   async-generator would be churn.
7. **Per-session token cap / canonical low-confidence UI** not added: not present; needs product decision +
   UI work + verification; not part of "smallest change".

---

## 6. External proof gates — status

| Gate | Status |
|---|---|
| **Static & bloat**: typecheck (renderer ✓ [M]; electron ✗ premium TS2307 [M]), lint (absent [M]), secret scan ✓ [M], dead-code/unused-dep audit (crude [M]; not authoritative without premium + `npm audit`), before/after binary size + idle RSS | **Blocked** (no build; no packaged baseline; RSS not measured) |
| **Golden fixture suite**: multi-DPI, dark/light, diagram, ambiguous; zero hallucination on ambiguous; p95 latency + tokens/query ceilings | **Blocked** (no golden corpus run here; no LLM credentials; no Windows runner). Existing `test-fixtures`, `benchmark`, `benchmarks`, `electron/visionBenchmark`, `test:diagram`, real-UI evals exist but were not executed. |
| **Chaos & soak**: mocked 429/500/dropped-stream, 100 rapid triggers, sleep/wake, zero unhandled exceptions / leaked handles / zero disk writes for captures | **Blocked / not run.** Partial unit coverage exists (DirectAssist cancellation tests, 429 tests, powerMonitor). G2 means "zero disk writes for captures" is currently false. |
| **Clean-OS matrix**: Win10 + Win11 + macOS install / preflight / capture-to-answer / uninstall | **Blocked** (no VMs, no installers, no physical Windows machine). |
| **10-cycle bound** | N/A — stopped immediately; blocked by external premium checkout + OS runners. |

### Required to unblock
1. Check out the **`premium` submodule** (full repo) → `npm install` → `npm run typecheck:electron` → `npm test`.
2. A **Windows 10** and **Windows 11** clean VM/runner + a clean **macOS** VM; built installers; physical verify.
3. LLM **API keys** for live capture-to-answer + token/latency measurement (p95, tokens-per-query) — none provided.
4. No lint gate / no `npm audit` offline.

---

## 7. Cross-platform analysis (per repo contract)

- **macOS (tested physically here only for static checks):** renderer typecheck ✓; electron typecheck blocked by
  premium; no app launch; no packaging; Screen Recording TCC + Keychain `safeStorage` reviewed in code, not
  physically verified. → `Reviewed but not executed on macOS` for runtime; `Covered` static renderer checks.
- **Windows (Win10/Win11):** **not reviewed by execution; no Windows runner.** Code has `process.platform==='win32'`
  branches (screenshot fallbacks, native helpers, NSIS packaging, `safeStorage`→DPAPI, `powerMonitor`, per-monitor
  DPI), and existing Windows-specific tests, but nothing was run. → **`Requires physical Windows verification`.**
  Windows 10 vs 11 differences (e.g. Windows OCR availability, DXGI, per-monitor DPI v2) not verifiable.
- **Shared modules affected:** none changed. Reviewed: `electron/ScreenshotHelper.ts`, `electron/ProcessingHelper.ts`,
  `electron/LLMHelper.ts`, `electron/direct-assist/*`, `electron/ipcHandlers.ts`, `electron/services/screen/*`,
  `electron/services/CredentialsManager.ts`, `electron/services/telemetry/*`, `electron/services/RateLimiter.ts`,
  `electron/llm/ProviderRouter.ts`, `electron/llm/GeminiPromptCache.ts`, `electron/nativeArchGate.ts`,
  `electron/utils/nativeModuleGuard.ts`, `electron/main.ts` (powerMonitor), packaging `package.json`.
- **Validation categories:** `Reviewed but not executed on macOS`, `Reviewed but not executed on Windows`,
  static `typecheck` renderer pass; `Requires physical macOS verification`, `Requires physical Windows verification`.
  No claim of "cross-platform verified".

### Commands executed (actually run)
- `npm run typecheck:ts7` → exit 0
- `npm run typecheck:electron` → exit 1 (2 × TS2307 premium)
- `npm test` → exit 1 at `build:electron` (4 esbuild premium errors)
- `node scripts/run-with-env.mjs ... electron --test "electron/services/__tests__/**/*.test.mjs"` on prebuilt
  `dist-electron` → 7077 / 6875 / 132
- `grep` secret scan (offline); `npx --no-install depcheck` → not installed; offline usage scan script
- `du -sh node_modules`; `wc -l logs/telemetry.jsonl`; `ls premium`

---

## 8. Remaining risks
- Baseline is **red** without the `premium` submodule; nothing was rebuilt or re-verified after any change
  (no change made). The 132 prebuilt-dist failures need triage after `npm test` runs clean.
- **G1 + G2** are real gaps vs the stated objective; closing them safely needs native OCR bridges + in-memory
  capture refactor + both-OS physical verification, beyond a blind edit.
- keytar/@tavily/@astryxdesign removal unverified; do not remove before a packaged build on both OSes.
- No lint gate; no per-session token ceiling; no canonical low-confidence UI; renderer blocks vs cancels
  re-triggers (still safe); telemetry remote sink opt-in not "zero third-party" in strict reading.

---

skipped: made no source edits — every claimed change would be unverifiable (`build:electron` cannot run:
empty `premium/`, no Windows runner, no packaged-OS matrix, no LLM keys); flagged G1 (no native OS OCR) and
G2 (captures written to disk) as real gaps rather than shipping blind refactors.
risk: baseline is red; objective gates 5 (golden fixtures, chaos/soak, clean-OS matrix, size/RSS, lint,
unused-dep proof) are **blocked on external infrastructure** and cannot be marked complete.
