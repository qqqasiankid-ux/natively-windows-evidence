# Round 1 — Production audit & hardening pass (Win10 / Win11 / macOS)

**Goal:** principal-level audit + hardening, `Reproduce -> Isolate -> Patch -> Verify`, strict `max_tokens`, ROI crop, dHash dedup, OCR-first, no-disk screenshots, TLS, keychain, no telemetry, OS-native capture exclusion, one-command setup + preflight doctor, bounded retry/cancel, no infinite loops, zero residual screen data.

**Status: NOT complete. Goal remains ACTIVE.** Round 1 established a verified baseline, produced the critical-path map, and landed ONE minimal verified hardening patch. Many exit criteria are **not yet met and/or not verifiable in this sandbox** (no physical Win10/Win11, no live model, no network egress trace, full Electron UI not launched here). Nothing is claimed beyond what was run.

## Environment / ground truth (verified)

- Workspace `/Users/quanlovesu/Desktop/natively-cluely-ai-assistant-main`, **not a git repo originally**. Per objective "checkpoint clean git state before each change batch": `git init`, set local identity, created **baseline checkpoint** `bdb32b1`, then patch commit `b2f6bf9`. `node_modules`, `.env`, `dist*`, `release`, `logs` ignored. Empty `premium` + `natively-api` submodules remain empty (private; not fetched).
- Node `v25.8.1`, macOS (arm64). Platform adapters in code target `darwin` + `win32`; **Windows 10/11 not physically tested**. App is Electron 43. `NATIVELY_CORE_SMOKE=1` required to build because `premium` submodule is empty.
- Note: `CLAUDE.md` mandates `code-review-graph` MCP tools first; **those tools are not present in this environment**, so I fell back to Grep/Glob/Read (permitted fallback).

## Critical-path map (verified from source, not summaries)

`main.ts` startup/preflight -> global hotkey -> `ScreenshotHelper.takeScreenshot` / `takeSelectiveScreenshot`
-> `assertScreenRecordingPermission()` (macOS TCC `systemPreferences.getMediaAccessStatus('screen')`; no-op on win32) [ScreenshotHelper.ts]
-> `desktopCapturer.getSources` (+`computeThumbnailCrop`, `stitchImages`, `getDisplayContainingRect`, `screen.getAllDisplays`, `display.scaleFactor`; win32 `display_id` map; index fallback; macOS/Windows both forward `preferredDisplay`; bounded `thumbnailSize`) 
-> PNG written to `userData/screenshots` | `userData/extra_screenshots` (see remaining risks)
-> queue `MAX_SCREENSHOTS=5`, eviction `secureWipeFile`
-> `ProcessingHelper.processScreenshots` -> `dedupeUnchangedFrames` (**dHash**, conservative, never drops on uncertainty) [PerceptualHash.ts]
-> `LLMHelper.generateRollingScript` / `generateSolution` / `debugSolutionWithImages`
-> `preparedJpeg` (memory cache, reads bytes; removes libvips file cache; Windows unlink safe) + `ImageOptimizer` (resize long-edge <=1920/1536/1280/1024, JPEG q78-90 4:2:0, strip metadata, `maxBytes`, bounded 3-attempt quality-down; temp `os.tmpdir()/app-vision-optimized`; `cleanup`/`cleanupAll` -> `secureWipeFile`)
-> provider `VisionProviderRegistry` / `VisionProviderFallbackChain` + `visionPolicy` (`private_vision`, `screenshots` scope gate, `assertOutboundImagesAllowed`, `assertOutboundScopes`) + `GeminiPromptCache`
-> bounded streaming `streamFallbackEngine` / `raceStreamWithDeadline`, `AbortController`, `MAX_OUTPUT_TOKENS`/`max_tokens`, `MAX_STREAM_OUTPUT_CHARS`, per-attempt `rungMaxAttempts`, full-jitter exponential backoff, `outputBudgetTokens`
-> overlay render; `WindowHelper.setContentProtection` (Electron -> **Win `SetWindowDisplayAffinity`** / macOS **`NSWindowSharingNone`**; applied at creation + every show + toggle, dedupe; pill/toggle/popover/settings/launcher/cropper/notes/toast covered; `stealthProtection`)
-> cleanup: `cancelOngoingRequests` (`AbortController`), `scrubKeys`, `CredentialsManager.scrubMemory`, `clearQueues`, `uncaughtException`/`unhandledRejection` bounded crash-loop, `before-quit`/`will-quit` DB checkpoint + close, `secureWipeFile[Sync]`.
- OCR-first: `OcrProvider` (Tesseract.js, resize-before-OCR) + `screenTranscription` + `screenPrepass` **exist but OCR-before-vision is runtime-disabled** (R37). 
- Secrets: `CredentialsManager` OS keychain (`keytar`), `scrubKeys`, `scrubMemory`, no `.env` shipped. 
- Preflight doctor: `scripts/preflight-doctor.mjs`, `npm run preflight`, `npm run setup` = `npm ci && npm run preflight` (`NATIVELY_CORE_SMOKE` note; API-key **presence only**, never value; honest "not checked here").

## Patch (1 minimal verified change; nothing else changed)

**`electron/ScreenshotHelper.ts` `clearQueues()`** — previously fire-and-forget `void secureWipeFile(...)`. `clearQueues()` runs on `before-quit`, returns `void`, and called `secureWipeFile` (async) without awaiting; `secureWipeFile`'s `unlink` runs after the `before-quit` handler returns, so **Electron could quit before zero+unlink completed, leaving residual screenshots on disk** (worse on Windows where an open handle blocks unlink). Now uses existing `secureWipeFileSync` (zero + `fsync` + `close` + `unlink`, never throws). No signature change; `appState.clearQueues`, `reset-queues`, `before-quit`, tests unaffected. `secureWipeFile` retained for async callers.

**New regression test** `electron/services/__tests__/ClearQueuesSynchronousWipe.test.mjs`: after a non-awaited `clearQueues()`, all queued + extra + formula images are gone synchronously; queues empty. (Does **not** prove no-disk for screenshots taken during the session.)

### Verification actually run
- `NATIVELY_CORE_SMOKE=1 npm run build:electron` -> **success** (premium external).
- `npm run typecheck:electron` -> **only 2 pre-existing** `Cannot find module '../premium/...'` (empty private submodule); **no new errors**. `npm run typecheck:ts5` -> **clean**.
- `electron --test` PerceptualHash **18/18** (incl. `replayReduction: duplicate/static screen sequence yields >=70% reduction`, uniform->uniform color-change guard, missing/zero-byte kept, no-network); secureWipe + ImageOptimizer + PerceptualHash **77/77**; ClearQueuesSynchronousWipe + ScreenshotQueueExternalImage + QuitScreenshotCleanupLiveInstance **7/7**; PageCaptureUnreadableFormulas incl.
- `npm run preflight` -> `summary: 0 fail, 3 warn, 6 ok`, `PREFLIGHT: OK with warnings`; warns = empty `premium`, empty `natively-api`, no API key in env; honest "not checked".

## Cross-platform analysis

**Shared modules affected:** `electron/ScreenshotHelper.ts`, `electron/services/secureWipe.ts` (unchanged). **Platform-specific reviewed (not changed):** macOS `assertScreenRecordingPermission` (TCC), win32 `display_id`/`screen.getAllDisplays`/`scaleFactor`, `getScreenshotCommand` Linux-only, `WindowHelper.setContentProtection`, keytar, `before-quit`, `secureWipeFileSync` (Windows close-then-unlink order). 
- **Expected macOS:** sync wipe on quit still wipes; TCC unaffected; no behavior change besides removing async race. 
- **Expected Windows:** sync `close` before `unlink` now guaranteed before quit; `SetWindowDisplayAffinity` unaffected; no Unix-only addition. 
- **Existing implementations reviewed:** `secureWipeFile`/`secureWipeFileSync`, async eviction paths, `appState.clearQueues`, `before-quit`, `reset-queues`. 
- **Affected flows:** quit cleanup, reset-queues, screenshot capture queue. **Impact radius:** `ScreenshotHelper` + 2 callers. **Potential regressions:** sync wipe briefly blocks quit for <=~14 small PNGs; returns still `void`. 

## Validation categories (honest)

- `Covered by automated macOS branch tests` (this patch is platform-independent Node `fs`). 
- `Reviewed but not executed on Windows`. **`Requires physical Windows verification`** (Win10/11 quit-wipe, DPI, capture exclusion). **`Requires physical macOS verification`** (TCC, NSWindowSharingNone, real capture-to-overlay timing). **Not** `cross-platform verified`. 
- `Covered by automated Windows branch tests`: pre-existing platform-parity tests exist but were **not executed on Windows here**. 
- Not `Tested physically on macOS`; not `Tested physically on Windows`; not `Build validated on Windows`. `Build validated on macOS` (`build:electron`, `typecheck`, tests).

## Baseline metrics — NOT recorded this round

**Not measured** (no live model, no physical Win/mac, no network trace, full app not launched; sandbox can't run full Electron UI): prompt/completion tokens per request; idle/active CPU & RAM; **capture-to-render latency / sub-second**; outbound endpoint list / zero-telemetry proof; **disk-write trace / zero-persisted-screen-data proof**. Offline evidence only: dHash **replayReduction >=70%** on duplicate/static screens; strict `max_tokens` caps present; `ImageOptimizer`/`preparedJpeg` sizing; secure-wipe. **Sub-second local capture-to-overlay NOT verified.** No metric regression was introduced (additive sync cleanup on quit).

## Remaining risks / NOT achieved (honest, from current source + prior R32-R38, re-verified where possible)

1. **No-disk volatile screenshots NOT satisfied.** Screenshots are PNG-written to `userData/screenshots|extra_screenshots`, `ImageOptimizer` writes temp JPEGs, `preparedJpeg` reads disk; secure-wipe reduces residual data but doesn't prevent writes. Round-1 patch only fixes **quit-time residual**. Full in-memory pipeline (or memory tmpfs) is a separate larger change. (R38 honest caveat: APFS/NTFS journaling/COW can retain overwritten bytes; real fix = don't persist.)
2. **OCR-before-vision** built but runtime-disabled; **ROI auto-crop** not automatic; **compact-JSON output enforcement** not globally enforced; **strict-cap server** enforcement can't verify (no `natively-api` source). 
3. **Capture exclusion** wired (`setContentProtection`) but **not physically verified** Win10/11 + macOS; AV/EDR footprint unproven. 
4. **TLS validation** uses platform defaults (no code disabling); **zero third-party telemetry** not provable statically; outbound-only-AI-endpoint **not traced**. `FunnelTelemetry`/`InstallPing`/`UsageOutbox` exist in-app (need scope review); not external third-party. 
5. **Fault-injection** covered for dHash + wipe + stream fallback (offline), but **not on physical Win10/11 + macOS**; offline/429/500/revoked-permission/multi-monitor-scaling matrix not fully executed here. 
6. **Cross-OS CI** matrix not added; cannot run Windows. 
7. **Secret/CVE scans** not run (no `npm audit` clean pass claimed; no secret scanner run); `premium`/`natively-api` submodules empty so those can't be scanned. 
8. **OS keychain**: `keytar` used; not verified physically on both OSes. **Single-command fresh setup** `npm run setup` not executed here (`npm ci` needs network + spawn); `preflight` verified. 
9. **Baseline/final metric comparison** impossible in sandbox; **no regression check vs measured baseline** (only offline replay reduction proven).

## Ponytail
Smallest complete change: reused existing `secureWipeFileSync`, no new API, one regression test. Skipped full no-disk rework, OCR enabling, ROI auto-crop, server `max_tokens`, physical Win/mac verification, CVE scan, live metric harness. **Risk to know:** quit-time wipe is now synchronous (tiny block); screenshots still transiently persist on disk during the session.
