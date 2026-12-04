# Round 3 — Temp-image partial-write hardening + re-verify; no-disk still open

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; no residual screen data; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Re-verified current state (not trusting prior narration)

- Git repo: yes. Rounds 1–2 committed. Checkpointed before batch; committed after. 
- Re-inspected `ImageOptimizer`, `secureWipe`, `ScreenshotHelper`, `ScreenUnderstandingService`, `ScreenContextService`. 
- **Re-confirmed Round-1/2 claims in committed source.**

## Investigated a real leak; did NOT patch it (honest)

**`ScreenUnderstandingService` `captureIfMissing` + throwaway helper.** `captureScreenshot()` does `new ScreenshotHelper().takeScreenshot()` (throwaway, discarded) writing `userData/screenshots/<uuid>.png`, **not** in appState queue → not wiped by `clearQueues`. No `secureWipe` in `ScreenUnderstandingService`. Also `ScreenContextService` constructs its **own** `this.screenshotHelper` (not appState) and `captureScreen`/`captureCropper` don't wipe. 

**Reproduce -> Isolate done; Patch NOT applied.** A minimal `try/finally secureWipeFile` on the captured shot would wipe it, but `ScreenUnderstandingResult.imagePaths`/`imagePath` **returns `validPaths` including that shot**, and `this.lastResult` caches it; `screenTranscription` later does `hashImageSet(imagePaths)`. Wiping it could break returned-path consumers. **Cannot verify downstream here; not claiming.** (Round-1 quit-wipe + `clearQueues` don't cover a non-appState throwaway/own instance.) 

`ScreenContextService.captureScreen` returns `ScreenContext.imagePath = screenshotPath`; wiping would break callers; not patched. 

## Concrete patch this round (minimal, additive, verified, no returned-path change)

**`electron/services/screen/ImageOptimizer.ts` `optimize()`**: `await fs.writeFile(outPath, buffer)` wrapped. On rejection, `await secureWipeFile(outPath)` (existing `secureWipe`; never throws) then rethrow. `outPath` isn't in `ownedFiles` yet, so `cleanupAll()` wouldn't sweep a partial; previously a rejected write left residual screen-data temp in `os.tmpdir()/app-vision-optimized`. Success path unchanged; result/still-disk semantics unchanged. 

**New fault-injection test** `electron/services/__tests__/ImageOptimizer.test.mjs`: patch `fs.writeFile` to create partial then throw `ENOSPC`; `optimize` rejects; no leftover temp in `tempDir`. 

## Verification actually run

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` success; `typecheck:electron` only 2 pre-existing empty-`premium` errors; no new. 
- `electron --test ImageOptimizer` **9/9**; regression ImageOptimizer+secureWipe+CaptureFaultInjection+ClearQueuesSynchronousWipe **18/18**. No regression → no revert. 

## Cross-platform

**Shared:** `ImageOptimizer` + `secureWipe`. **Reviewed not changed:** Windows partial-write + unlink-after-close (`secureWipeFile` closes before unlink); macOS; `os.tmpdir`; `node:path`. No Unix-only addition. No API change. **Covered by automated macOS branch tests; `Reviewed but not executed on Windows`; `Requires physical Windows verification`; `Requires physical macOS verification`.** Not `cross-platform verified`. 

## Remaining risks / NOT achieved

**No-disk NOT satisfied.** Screenshots → `userData/screenshots`; `ImageOptimizer` temp; `preparedJpeg` reads disk; `ScreenUnderstandingService`/`ScreenContextService` throwaway/own helper leaks (above) unresolved; wipe reduces residual but not no-write. Plus all Round-1/2 open items: OCR-first off (service comment says "Vision is always the path"); ROI auto-crop; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR physical; outbound-only/zero-telemetry; secret/CVE; physical Win10/Win11/macOS; cross-OS CI; **no baseline/final token/CPU/RAM/latency/disk metrics; sub-second not verified; >=70% only offline replay**; `premium`/`natively-api` empty; `setup` not run; full Electron not launched. 

## Ponytail
Reused `secureWipeFile`. Skipped `ScreenUnderstandingService`/`ScreenContextService` wipe (returned-path risk), no-disk rework, OCR, ROI, physical OS, CVE, metrics. Risk: still not no-disk; `ScreenUnderstandingService`/`ScreenContextService` residual noted.
