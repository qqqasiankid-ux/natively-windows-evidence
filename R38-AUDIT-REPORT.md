# R38 — secure-wipe privacy hardening (Round 19)

## Patch A — `electron/services/secureWipe.ts` (new)

`zeroBuffer`, `secureWipeFile` (overwrite zeros + `fsync` + `unlink`, best-effort,
never throws, Windows-safe close-then-unlink, chunked 1 MiB), `secureWipeFileSync`.
Honest caveat in code: APFS/NTFS journaling/COW may retain overwritten bytes in
free space; **real fix = don't persist sensitive data**; this reduces residual
data. Platform-independent Node `fs`. 

## Patch B — `ImageOptimizer`

`cleanup()` + `cleanupAll()` now `secureWipeFile(...)` instead of bare `fs.unlink`.
Optimized screenshot temp copies are zeroed + removed. (Not claiming no-disk.)

## Verify (actually run)

- build success; `secureWipe.test.mjs` **4/4**; `ImageOptimizer + secureWipe` **12/12**; `typecheck:electron` no new errors.

## Limits

Can't run Electron; can't prove physical disk-residual removal; **no-disk still
not satisfied**; `ScreenshotHelper` screenshots not yet routed through this;
macOS/Windows not physically tested.
