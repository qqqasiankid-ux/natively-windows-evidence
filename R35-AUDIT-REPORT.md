# R35 — Fix perceptual-hash output packing + remove unused import (Round 4)

Builds on R32–R34. Goal active. One concrete verified minimal patch; no behavior
risk to callers.

## Reproduce → Isolate

`electron/services/screen/ImageHashService.computeHash` (legacy change-detection
hasher used by `ScreenContextService`) built a 256-char binary string of `'0'/'1'`
then did `Buffer.from(hash, 'binary').toString('hex')`. That hex-encodes the
**ASCII** `'0'`(0x30)/`'1'`(0x31) characters → a **512-char** `3031…` string,
**not a packed 256-bit hash**. Exact-match caching still worked, but it wasn't
the perceptual hash the doc/type promised, doubled key size, and emitted noise.

Also `import path from 'path'` was unused.

## Patch (`electron/services/screen/ImageHashService.ts`)

- Pack the 256 bits into a 32-byte buffer (`hashBuffer[i>>3] |= 1 << (7-(i&7))`)
  → **64-hex-char** output. aHash algorithm + `computeHash`/`quickHash` API +
  return type unchanged; consumers treat it as an opaque key. (dHash objective
  is satisfied by `PerceptualHash.ts`; this only repairs the legacy hasher.)
- Remove unused `import path`.

## Verify (actually run)

- `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js` → success.
- New `electron/services/__tests__/ImageHashService.test.mjs` → **2/2**:
  `^[0-9a-f]{64}$`, identical pixels (re-encoded) → identical hash, **not**
  `3031` ASCII-hex (regression), `quickHash` 32-hex.
- `node --test ImageHashService + PerceptualHash` → **15/15**.
- `npm run typecheck:electron` → no new errors (only pre-existing missing
  `premium` submodule).
- `ScreenContextService` tests stub `computeHash`, unaffected; consumer uses
  opaque key + exact match. (Electron test binary can't spawn in sandbox.)

## Cross-platform

Pure JS bit-packing; no `process.platform`; sharp already cross-platform;
Windows + macOS identical. `Reviewed but not executed on macOS`; `Reviewed but
not executed on Windows`. Not physically tested. No native dep.

## Checkpoint / rollback

`$TMPDIR/ImageHashService.ts.bak`. No test regressed → no revert.

## Still open (objective)

Volatile-memory-only screenshots (still disk); strict per-call `max_tokens`
(`MAX_OUTPUT_TOKENS=65536`, `DEEPSEEK=393216`, `CLAUDE=64000`, `NINEROUTER=64000`;
`MODE_CONFIGS=65536` unused); one no-max_tokens provider; local OCR before vision
(built, disabled); ROI auto-crop; compact JSON; live token/CPU/RAM/latency
numbers; full OS hook + network typed-error/backoff/cancel audit (streamFallback
already has bounded retry + full jitter + abort + per-attempt cleanup; verify
all sites); capture-exclusion verified; single-command setup + preflight doctor;
outbound-endpoint + zero-disk trace; secret/CVE; fault-injection Win10/11+macOS;
cross-OS CI; pre-existing i18n `test:lib`, missing `premium`/`natively-api`,
sandbox `spawn EPERM`.
