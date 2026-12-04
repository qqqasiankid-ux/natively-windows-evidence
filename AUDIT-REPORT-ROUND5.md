# Round 5 — `addExternalImage` partial-write hardening + `ScreenContextService` leak re-verified

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; no residual screen data; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Re-verified `ScreenContextService` (Round-4 open item) — NOT patched

`ScreenContextService` constructs its **own** `this.screenshotHelper`. `captureScreen()`/`captureCropper()` `takeScreenshot`/`takeSelectiveScreenshot` then `captureScreenFromPath`, **no wipe**; `captureScreenFromPath` returns `ScreenContext.imagePath = screenshotPath` and stores it in `this.ocrCache`. **No production caller** of `captureScreen`/`captureCropper`/`captureScreenFromPath` (`ipcHandlers` says `LEGACY OCR PATH DISABLED`). **No caller reads `imagePath` to re-load pixels.** 

**Still NOT patched.** Unlike `ScreenUnderstandingService`, `captureScreen`/`captureCropper` **return `ScreenContext` whose `imagePath` is the on-disk path** and `ocrCache` caches it; wiping would return/cache a dead path and change returned data. Leak exists only if called; **not verifiable end-to-end here.** Own (non-appState) instance → `before-quit appState.clearQueues()` can't wipe it. Honest. 

## Concrete patch this round (minimal, additive, verified, no returned-path change)

**`electron/ScreenshotHelper.ts` `addExternalImage()`**: `await fs.promises.writeFile(imagePath, data)` wrapped. On reject `await secureWipeFile(imagePath)` then rethrow. `imagePath` isn't queued yet; `addExternalImage` only returns `imagePath` on success; rejects otherwise. Previously a rejected write left a **partial sensitive image** (Phone Mirror / phone-sent photo or screenshot) on disk, not in queue, not wiped. Success path unchanged. `secureWipeFile` already imported. Caller's `data` Buffer not zeroed (caller owns it). 

**New fault-injection** appended to `ScreenshotQueueExternalImage2026_09_27`: patch `fs.promises.writeFile` partial+`ENOSPC` → `addExternalImage` rejects, nothing queued, no leftover file. 

## Verification actually run

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` success; `typecheck:electron` only 2 pre-existing empty-`premium` errors; no new. 
- `ScreenshotQueueExternalImage` **6/6**. No regression → no revert. 

## Cross-platform

**Shared:** `ScreenshotHelper`, `secureWipe`. **Reviewed not changed:** `ScreenContextService`, `addFormulaImages`, `enqueue`, `PHONE_IMAGE_PREFIX`, Windows close-then-unlink, macOS, `path.join`. No Unix-only; no API change. **Covered by automated macOS branch tests; `Reviewed but not executed on Windows`; `Requires physical Windows verification`; `Requires physical macOS verification`.** Not `cross-platform verified`. 

## Remaining risks / NOT achieved

**No-disk NOT satisfied.** `ScreenContextService` residual; `ScreenUnderstandingService` capture still writes then wipes; `ImageOptimizer` temp; `preparedJpeg` reads disk; `userData/screenshots` queue; wipe reduces residual ≠ no-write. Round-1/2/3/4 open: OCR-first off; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR physical; outbound-only/zero-telemetry; secret/CVE; physical Win10/Win11/macOS; cross-OS CI; **no baseline/final token/CPU/RAM/latency/disk metrics; sub-second unverified; >=70% only offline replay**; `premium`/`natively-api` empty; `setup` not run; not `Zero Errors`. 

## Ponytail
Reused `secureWipeFile`. Skipped `ScreenContextService` wipe (returned-path + cache + no production caller; can't verify), no-disk, OCR, ROI, physical OS, CVE, metrics. Risk: still not no-disk; `ScreenContextService` residual remains.
