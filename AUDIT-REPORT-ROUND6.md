# Round 6 — `ImageHashService.computeHash` zero-buffers-after-use

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; zero buffers after use; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Concrete patch (minimal, additive, no output change, no API change)

**`electron/services/screen/ImageHashService.ts` `computeHash()`**: previously `const buffer = await fs.promises.readFile(imagePath); ... const pixels = new Uint8Array(data); ... return hex;` — full screenshot bytes (`buffer`), sharp raw output (`data`), and derived 16x16 grayscale (`pixels`) were left to GC, not zeroed. Now `let buffer/data/pixels`, `try/finally { zeroBuffer(buffer); zeroBuffer(data); zeroBuffer(pixels); }`. Only a hex `hashBuffer`/string escapes. `zeroBuffer` reused from `secureWipe` (already safe, never throws). `quickHash` already zeroes `firstChunk`. **Not claiming sharp/libvips internal buffers are zeroed; can't reach them.** 

## Verification actually run

- `NATIVELY_CORE_SMOKE=1 npm run build:electron` success; `typecheck:electron` only 2 pre-existing empty-`premium` errors; no new. 
- `ImageHashService` **2/2** (packed 64-hex, identical match, not ASCII-0/1-hex; quickHash). No regression. 

## Cross-platform

**Shared:** `ImageHashService`, `secureWipe`. Platform-independent Node `fs` + sharp. No Unix-only; no API change. **Covered by automated macOS branch tests; `Reviewed but not executed on Windows`; `Requires physical Windows verification`; `Requires physical macOS verification`.** Not `cross-platform verified`. 

## Remaining risks / NOT achieved

Zeroing our local Buffers ≠ **no-disk** and ≠ volatile-memory guarantee; sharp native buffers not zeroable; screenshots still written to disk then wiped; `ScreenContextService` residual; etc. Plus Rounds-1..5 open: no-disk; OCR-first off; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; secret/CVE; physical Win10/Win11/macOS; cross-OS CI; **no baseline/final token/CPU/RAM/latency/disk metrics; sub-second unverified; >=70% only offline replay**; `premium`/`natively-api` empty; `setup` not run; not `Zero Errors`. 

## Ponytail
Reused `zeroBuffer`; `try/finally`. Skipped sharp-internal, no-disk, OCR, ROI, physical OS, CVE, metrics. Risk: still not no-disk; not verifying actual memory zeroing of GC'd references/native.
