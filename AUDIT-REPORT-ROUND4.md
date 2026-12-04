# Round 4 — Fix `ScreenUnderstandingService` captureIfMissing screenshot leak (verified downstream first)

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; no residual screen data; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Round-3 follow-up: verified the risk before patching

Round 3 isolated `ScreenUnderstandingService.captureScreenshot` (`new ScreenshotHelper().takeScreenshot()`, throwaway, discarded) + `captureIfMissing` → file in `userData/screenshots`, no wipe, not in appState queue. Round 3 did NOT patch due to returned-path risk. 

**Round 4 re-verified downstream in current source:** `captureIfMissing` is **not set by any production caller** (only the check itself); **no consumer reads `result.imagePaths`/`imagePath` to re-load pixels**; `screenTranscription` re-reads only `imagePaths` it passed in (`hashImageSet`), never `result.imagePaths`; `ipcHandlers` uses `sur` only for `providerUsed`/`modelUsed`/`failureReason`/content; `lastResult` cache `imagePaths` not consumed. → safe. 

## Patch (minimal, additive, no API change, no provider change)

**`electron/services/screen/ScreenUnderstandingService.ts`:**
- `understand()` → thin wrapper: `const captured=[]; try { return await this.understandImpl(request, captured); } finally { await Promise.all(captured.map(secureWipeFile)); }`. `secureWipeFile` never throws. 
- current body renamed `private understandImpl(request, captured)`. 
- in `captureIfMissing`: `const shot=await this.captureScreenshot(); captured.push(shot); imagePaths=[shot];`. **Only the screenshot we capture is wiped; caller-supplied `imagePath(s)` are never touched.** 
- `secureWipeFile` imported. 
**`captureScreenshot` throwaway `new ScreenshotHelper()`** left as-is; its captured file is now wiped. 

## New test `electron/services/__tests__/ScreenUnderstandingCaptureIfMissingWipe.test.mjs`

Overrides `captureScreenshot`, real PNG, `__providersOverride:[]`. 
- `captureIfMissing` → after `understand`, captured shot **gone**. 
- caller-supplied `imagePaths` → **preserved**. 

## Verification actually run

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` success; `typecheck:electron` only 2 pre-existing empty-`premium` errors; no new. 
- New **2/2**. Regression ScreenUnderstanding* + (no screenTranscription test) **24 pass / 17 legacy-skipped / 0 fail**. No regression → no revert. 

## Cross-platform

**Shared:** `ScreenUnderstandingService`, `secureWipe`, `ScreenshotHelper`. **Reviewed not changed:** throwaway `ScreenshotHelper`, `validateImagePath`, Windows close-then-unlink `secureWipeFile`, macOS TCC, `os.tmpdir`/`userData`. No Unix-only addition; no API change. **Covered by automated macOS branch tests; `Reviewed but not executed on Windows`; `Requires physical Windows verification`; `Requires physical macOS verification`.** Not `cross-platform verified`. 

## Remaining risks / NOT achieved

**No-disk NOT satisfied.** `ScreenUnderstandingService` capture still writes a screenshot then wipes; `ScreenContextService` uses its own `screenshotHelper` + returns `ScreenContext.imagePath`, not wiped (returned-path risk; no production `captureIfMissing` there) — still residual; `ImageOptimizer`/`preparedJpeg` disk; quit/queue wipe reduces residual ≠ no-write. Plus Round-1/2/3 open: OCR-first off; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR physical; outbound-only/zero-telemetry; secret/CVE; physical Win10/Win11/macOS; cross-OS CI; **no baseline/final token/CPU/RAM/latency/disk metrics; sub-second unverified; >=70% only offline replay**; `premium`/`natively-api` empty; `setup` not run; full Electron not launched; not `Zero Errors` (2 pre-existing premium-import typecheck errors). 

## Ponytail
Reused `secureWipeFile`; +1 rename + `captured`. Skipped `ScreenContextService`, no-disk rework, OCR, ROI, physical OS, CVE, metrics. Risk: returned `imagePaths` may name a wiped `shot` for `captureIfMissing` (verified unused); `ScreenContextService` residual remains.
