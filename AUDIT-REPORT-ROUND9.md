# Round 9 — CVE: `cross-spawn` override `7.1.2` (critical); verified

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; secret/CVE; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Patch (minimal, additive)

**`package.json` `overrides`**: `"cross-spawn": "7.1.2"`. Fixes **`cross-spawn 7.0.0-7.0.6` critical** (CWE-78/CWE-184). `cross-spawn` pure-JS; transitive via `@electron/rebuild`, `@malept/cross-spawn-promise`, `cross-env`, `electron-builder`, `node-llama-cpp`, `patch-package`, `react-doctor`. `npm install` applied; lock updated; `npm rebuild sharp` + `rebuild-native-electron` + `verify-native-arch` ran (macOS arm64 `better-sqlite3`/`keytar` OK). **`@malept/cross-spawn-promise@2.0.0` `cross-spawn ^7.0.1` satisfied; `cross-spawn@7.1.2 overridden`.** 

## Verification actually run

- `npm audit --omit=dev`: **16 → 15 vulnerabilities (5 low,1 moderate,7 high,2 critical); `cross-spawn` critical removed.** 
- `typecheck:electron` only 2 pre-existing `premium`; `NATIVELY_CORE_SMOKE=1 build:electron` success. No regression. Commit `6fb77d2`. 

## NOT fixed (honest)

**2 critical remain:** `@simple-git/argv-parser <2.0.1` (CWE-78/CWE-184 `VISUAL`) + **`simple-git`** (`>=3.15.0 <4.0.1`, `<=3.36.0`; unsafe-op guard, `VISUAL`, command-exec/`include`). Both `node-llama-cpp@3.20.0`→`simple-git@3.36.0`, `@simple-git/argv-parser@1.1.1`. `simple-git@3.36.0` pins `@simple-git/argv-parser ^1.1.0`; `simple-git@4.0.1` available but `node-llama-cpp` pins `simple-git ^3.36.0`. Overriding `simple-git@4`/`@simple-git/argv-parser@2` would break `node-llama-cpp` model downloads; **can't verify native node-llama-cpp on Win10/11+macOS; not applied.** `@simple-git` is `asarUnpack`'d. 

## Cross-platform

`overrides` shared. `cross-spawn` pure-JS. **Reviewed not executed on Windows; `Requires physical Windows verification`; `Requires physical macOS verification`.** `npm rebuild` ran on macOS arm64 only. **Not `cross-platform verified`.** **Not `Zero Errors`.** 

## Remaining risks / NOT achieved

15 CVEs (incl 2 critical); no-disk; OCR-first; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; physical Win10/Win11/macOS; cross-OS CI; no baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty; `setup` not run; not `Zero Errors`. 

## Ponytail
1-line override. Skipped `simple-git@4`/`argv-parser@2`, `npm audit fix`, full test (premium empty), physical OS, native rebuild verify. Risk: can't verify node-llama-cpp both platforms.
