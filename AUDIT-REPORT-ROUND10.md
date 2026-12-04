# Round 10 — CVE: `simple-git@4.1.0` override (critical removed); verified node-llama-cpp loads

**Goal:** principal-level audit + hardening; `Reproduce -> Isolate -> Patch -> Verify`; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## Patch (minimal, additive)

**`package.json` `overrides`**: `"simple-git": "4.1.0"`. `simple-git@3.36.0` (`node-llama-cpp@3.20.0`, `simple-git ^3.36.0`) → `simple-git@4.1.0 overridden`, `@simple-git/argv-parser@3.0.0`. Fixes **`@simple-git/argv-parser <2.0.1` critical** (CWE-78/CWE-184 `VISUAL`) + **`simple-git`** critical/high (`>=3.15.0<4.0.1`, `<=3.36.0`; unsafe-op guard, command-exec/`include`, long-option abbreviation). `simple-git@4.1.0` uses `@simple-git/argv-parser 3.0.0`. 

## Verification actually run

- `npm audit --omit=dev`: **15 → 12 vulnerabilities (5 low,1 moderate,6 high); NO critical.** 
- `npm ls simple-git @simple-git/argv-parser`. 
- `require('simple-git')` → `simpleGit` fn. `import('node-llama-cpp')` → **loaded OK**. 
- `typecheck:electron` only 2 pre-existing `premium`; `NATIVELY_CORE_SMOKE=1 build:electron` success; `npm rebuild`+`verify-native-arch` macOS arm64. No regression. Commit `e4eb359`. 

## NOT verified / remaining

**Cannot verify `node-llama-cpp`'s actual `simple-git@4` usage (model download) on Win10/11 + macOS; `node-llama-cpp` pins `simple-git ^3.36.0`, override forces `4.1.0`; `simple-git@4` API assumed compatible.** No physical OS. 6 high + 1 moderate + 5 low remain. Not `Zero Errors`. `@simple-git` `asarUnpack`. **`Requires physical Windows verification`; `Requires physical macOS verification`.** Can't claim cross-platform. 

## Cross-platform
Shared override; `simple-git` pure-JS. Reviewed not executed on Windows. 

## Remaining risks / NOT achieved
12 CVEs; node-llama-cpp simple-git@4 unverified end-to-end; no-disk; OCR-first; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; physical Win10/Win11/macOS; cross-OS CI; no baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty; `setup` not run. 

## Ponytail
1-line override. Skipped full node-llama-cpp model-download test, physical OS, `npm audit fix`. Risk: can't verify both platforms.
