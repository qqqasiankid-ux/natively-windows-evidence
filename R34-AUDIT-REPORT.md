# R34 — Conservative dHash wiring + correctness hardening (Round 3)

Builds on R32/R33. Goal active. One concrete verified patch.

## What was open

R32 shipped a tested `dHash`/`FrameDeduper` primitive but **unwired**, and noted
"dHash near-duplicate is not a content proof." Core objective still asked to
**drop unchanged frames before the LLM** to cut token burn.

## Patch

### `electron/services/screen/PerceptualHash.ts`
New `dedupeUnchangedFrames(imagePaths, { threshold=0, brightnessEps=2 })`:
- Conservative single-request multi-image dedup. Drops a frame **only** if
  hamming(dHash) ≤ threshold **AND** mean-luminance matches within `brightnessEps`.
- Order preserved; first occurrence kept; compares vs previous **kept** frame.
- **On any hashing/read error the frame is KEPT** (never drop on uncertainty);
  never drops everything; reads in memory, writes nothing.

**Correctness finding (reproduced, then fixed):** dHash maps *every*
uniform/gradient-free frame to `0000000000000000`, so **uniform-black →
uniform-white collides**. A pure-dHash conservative drop would silently drop a
real change. Fixed by requiring brightness match (`mean` from `sharp.stats()`).
Round-1 `FrameDeduper`/`isUnchanged` remain pure-dHash (documented caveat); the
**safe production path uses `dedupeUnchangedFrames`.** Regression test added
(`uniform→uniform COLOR change NOT dropped`; `identical consecutive uniform
dropped`).

### `electron/ProcessingHelper.ts`
In `processScreenshots` (queue/interview-script path), filter `allPaths` through
`dedupeUnchangedFrames(allPaths)` before `generateRollingScript(...)`, with
`.catch(() => allPaths)` fallback and `dedupedPaths.length ? … : allPaths`. So a
duplicate-free set is unchanged; accidental identical screenshots aren't sent
twice. No behavior change otherwise. Import added.

## Verify (actually run)

- `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js` → success.
- `node --test electron/services/__tests__/PerceptualHash.test.mjs` → **13/13**
  (was 10; +3 dedup tests incl. uniform-collision + order + undecodable-keep).
- `npm run typecheck:electron` → **no new errors** (only pre-existing missing
  `premium` submodule `licenseVerifyPolicy`).
- Round-2 diagram ReDoS fix intact; round-1 10/10 intact within the 13.

## Honesty / limits

- **Not** a live measured token reduction; can't run Electron or a model in this
  sandbox. Conservative reduction = fewer duplicate images in one request; final
  token saving needs live replay on real captures (see R32 §4 / exit criteria).
- Electron test binary can't spawn here (`spawn EPERM`); validated via build +
  `node --test` on built output + typecheck. Both `darwin`/`win32` unaffected
  (pure JS; no `process.platform`; sharp cross-platform).
- `Reviewed but not executed on macOS`; `Reviewed but not executed on Windows`.

## Cross-platform & rollback

Additive + one call-site filter; no shared interface change; no native dep.
Checkpointed before edit (`$TMPDIR`). No test regressed → no revert needed.

## Still open (objective)

Volatile-memory-only screenshots (currently disk in `ScreenshotHelper` +
`ImageOptimizer` temp); strict per-call `max_tokens` (`65536`; one provider
sends none); local OCR before vision (built but runtime-disabled); ROI auto-crop;
prompt-cache verification; compact JSON; full typed-error/backoff/jitter/cancel
audit; single-command setup + preflight doctor; outbound-endpoint + zero-disk
trace; secret/CVE; fault-injection on Win10/11 + macOS; cross-OS CI; pre-existing
i18n `test:lib` + missing `premium`/`natively-api` submodules + sandbox
`spawn EPERM`.
