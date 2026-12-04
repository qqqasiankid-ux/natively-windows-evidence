# Round 2 — Capture-path fault hardening (Win10 / Win11 / macOS)

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; no residual screen data; zero buffers after use; typed error boundaries; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** Continuing from Round 1 baseline. Honest scope below.

## Ground truth (re-verified, not trusting Round-1 narration)

- Git repo now: `yes`. HEAD includes Round-1. Checkpoint created before this batch; will commit after. 
- Re-inspected `electron/ScreenshotHelper.ts`, `electron/services/secureWipe.ts`, `electron/ProcessingHelper.ts`, `electron/services/screen/*`, callers of `clearQueues`/`secureWipeFile`, `assertScreenRecordingPermission`, `captureWithDesktopCapturer`, `captureStitchedDesktopArea`. 
- Re-ran baseline after edits (see Verification).

## Concrete patch this round (minimal, additive, no new deps)

**`electron/ScreenshotHelper.ts`** (builds on Round-1 sync `clearQueues`):

1. `captureWithDesktopCapturer` write path: capture PNG into `const png = image.toPNG();`
   - `try { await fs.promises.writeFile(outputPath, png); }`
   - `catch { await secureWipeFile(outputPath); /* remove partial; never throws */ throw new Error(...) }` 
   - `finally { zeroBuffer(png); }`
   Previously a `writeFile` rejection (ENOSPC/disk full) could leave a **partial screenshot** at `outputPath`. `outputPath` is not yet in a queue, so nothing else wiped it → residual screen data (worse on Windows file-locking). Now any partial file is securely zeroed + unlinked. Captured bytes in memory are zeroed on both success and failure.
2. `captureStitchedDesktopArea`: wrap `writeFile`; on error `await secureWipeFile(outputPath)`; `finally { zeroBuffer(stitchedBuffer); for (c of captures) zeroBuffer(c.imageBuffer); }`. Removes partial stitched image; zeros stitched + per-display PNG buffers after use.
3. `zeroBuffer` imported from existing `secureWipe`. (`zeroBuffer` + `secureWipeFile` already existed; reused.)

**Scope kept minimal.** No change to `addExternalImage` (external phone images, not captured frames); no change to `addFormulaImages` (already wipes on error); no API/IPC change; no async→sync change beyond Round 1; no OCR/ROI/no-disk rework.

## New fault-injection test `electron/services/__tests__/CaptureFaultInjection.test.mjs`

Loads real compiled `ScreenshotHelper` with an electron stub (no shell/network). 
- **macOS Screen Recording revoked** (`getMediaAccessStatus='denied'`, skipped off-darwin): loud failure, nothing written, nothing enqueued. 
- **`desktopCapturer.getSources` rejects** (`NotAllowedError`): loud failure, nothing written, nothing enqueued. 
- **no screen sources** (`[]`): loud failure. 
- **partial write then reject** (`fs.promises.writeFile` creates partial bytes then throws `ENOSPC`): partial file securely removed, nothing enqueued. 
(Offline mode = `getSources` rejection path; no 429/500 here — those are network-side in `streamFallbackEngine`, unchanged.)

## Verification actually run (this round)

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` -> **success**. 
- `npm run typecheck:electron` -> **only 2 pre-existing** `Cannot find module '../premium/...'` (empty private submodule); **no new errors**. 
- `electron --test CaptureFaultInjection` -> **4/4**. 
- Regression: ClearQueuesSynchronousWipe + CaptureFaultInjection + ScreenshotQueueExternalImage + secureWipe + PerceptualHash -> **32/32**. 
- Round-1 tests still green; `clearQueues` unaffected. 
**No test/latency/token regression introduced; nothing reverted** (no measured baseline to regress against; changes are purely additive cleanup on error paths + in-memory zeroing).

## Cross-platform analysis

**Shared modules affected:** `electron/ScreenshotHelper.ts`, `electron/services/secureWipe.ts` (unchanged, reused). 
**Platform-specific reviewed (not changed):** macOS `assertScreenRecordingPermission` (TCC `denied`/`restricted`/`not-determined`; darwin-only, no-op win32; opt-in dev bypass); `NotAllowedError`/`NotFoundError` mapping with **macOS-only** remediation string vs platform-neutral on Windows; `process.platform` `darwin`/`win32` both forward `preferredDisplay`; win32 `display_id`; `SetWindowDisplayAffinity` vs macOS `NSWindowSharingNone`. 
**Expected macOS:** partial-write wipe + zero-buffer; revoked-TCC still throws clear message; no new async. **Expected Windows:** partial `unlink` relief (file closed before unlink in `secureWipeFile`; sync variant close-then-unlink); `NotAllowedError`→platform-neutral; no Unix-only addition. **Fault-injection test** runs on macOS here; revoked-TCC test `skip: process.platform!=='darwin'`. 
**Not executed on Windows.** `Requires physical Windows verification`. `Requires physical macOS verification`. 

## Validation categories

- `Covered by automated macOS branch tests`. `Reviewed but not executed on Windows`. Not `Tested physically on Windows`. Not `cross-platform verified`. 

## Remaining risks / NOT achieved (unchanged honest list; not re-litigated)

No-disk volatile screenshots still NOT satisfied (capture+queue+temp JPEG write to disk; wipe reduces residual; partial-write now also wiped; but no in-memory pipeline); OCR-before-vision runtime-disabled; ROI auto-crop; compact-JSON; strict server `max_tokens`; physical capture-exclusion/AV-EDR; outbound-only/zero-telemetry trace; secret/CVE; physical Win10/Win11/macOS; cross-OS CI; **baseline + final token/CPU/RAM/latency/disk metrics not measured**; **sub-second capture-to-overlay not verified**; `premium`/`natively-api` empty; `npm run setup` not run; full Electron UI not launched. 

## Ponytail
Smallest complete change: reused `zeroBuffer` + `secureWipeFile`; +1 test. Skipped no-disk rework, OCR, ROI, physical OS, CVE, metrics. **Risk:** sync quit-wipe (Round 1) + partial-write wipe slightly more cleanup on rare error paths; no behavior change on success.
