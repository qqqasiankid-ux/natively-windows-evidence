# Round 7 — `OcrProvider` temp-image secure-wipe + partial-write cleanup

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; no residual screen data; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

Note: `OcrProvider` header says **LEGACY OCR PATH — RUNTIME-DISABLED**; `ScreenUnderstandingService` "Vision is always the path." `ScreenContextService` (separate) uses `OcrProviderManager`. This round hardens temp hygiene; **does NOT enable OCR-before-vision.** 

## Concrete patch (minimal, additive, no output change, no API change)

**`electron/services/screen/OcrProvider.ts`** reuses `secureWipeFile` (zero+unlink; never throws):
1. `prepareImageForOcr` (large screenshot → temp `app-ocr-<uuid>.png` in `os.tmpdir()`):
   - `sharp(...).toFile(tempPath)` wrapped; on reject `await secureWipeFile(tempPath)` + rethrow (previously partial temp left; `cleanup` not returned). 
   - `cleanup`: was `fs.promises.unlink` → now `secureWipeFile(tempPath)`. 
2. `recognizeBuffer` (writes `ocr-<uuid>.png`):
   - `await fs.promises.writeFile(...)` moved **inside** `try`. `finally { await secureWipeFile(tempPath); }`. Previously `writeFile` was **outside** `try`, so a partial-write reject skipped `finally`/unlink → residual; unlink wasn't secure. 

`secureWipeFile` imported. `fs.promises.writeFile` still used. 

## New test `electron/services/__tests__/OcrProviderSecureWipe.test.mjs`

`StubAdapter extends TesseractOcrAdapter`, `recognize` stubbed. 
- `recognizeBuffer` success → temp removed. 
- `fs.promises.writeFile` partial+`ENOSPC` → reject, `recognize` not called, no partial `ocr-*.png`. 

## Verification actually run

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` success; `typecheck:electron` only 2 pre-existing empty-`premium` errors; no new. 
- New **2/2**. `OcrRealFixtures` 6 legacy-skipped; `ScreenContextService` 7 legacy-skipped; `ScreenUnderstandingService` + screenshot tests green. No regression. 

## Cross-platform

**Shared:** `OcrProvider`, `secureWipe`. `os.tmpdir`, `node:path`, `node:fs`; Windows close-then-unlink; no Unix-only; no API change. **Covered by automated macOS branch tests; `Reviewed but not executed on Windows`; `Requires physical Windows verification`; `Requires physical macOS verification`.** Not `cross-platform verified`. 

## Remaining risks / NOT achieved

**OCR-first NOT enabled** (legacy OCR runtime-disabled; vision-first). **No-disk NOT satisfied** (temp OCR image written then securely wiped; screenshots written then wiped; not no-write). `ScreenContextService` residual; etc. Plus Rounds-1..6 open. **No baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty; not `Zero Errors`.** 

## Ponytail
Reused `secureWipeFile`. Skipped OCR-first enabling, no-disk, physical OS, CVE, metrics. Risk: still not no-disk; temp OCR image transiently on disk.
