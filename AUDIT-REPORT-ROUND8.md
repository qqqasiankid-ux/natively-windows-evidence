# Round 8 — Secret scan + CVE scan (`npm audit`) — findings, no auto-fix

**Goal:** principal-level audit + hardening; secret/CVE scans; verify, don't claim. **Status: NOT complete. Goal remains ACTIVE.** 

## What was actually run

- `npm audit --omit=dev`. 
- `git grep` secret patterns on tracked files (excluded node_modules, package-lock, *.md). 

## CVE findings (NOT claimed zero errors)

`npm audit --omit=dev` → **17 vulnerabilities (5 low, 1 moderate, 8 high, 3 critical)**. 
**Critical:** `@simple-git/argv-parser <2.0.1`, `cross-spawn 7.0.0-7.0.6`. 
**High:** `adm-zip <=0.6.0`, `follow-redirects 1.16.0-1.16.1`, `node-tar` (multiple GHSAs: PAX size, symlink path traversal/OOM, decompression backpressure), `tar <=8.0.1`, `ws 8.0.0-8.22.2`, `zod <4.6.6`. **Moderate:** `fast-uri 3.0.0-3.1.8`. Plus low. 
Many are transitive (e.g. `@simple-git`, `cross-spawn`, `tar`, `node-tar`, `adm-zip`, `fast-uri`, `follow-redirects`). `zod` (`^4.6.5`) and `ws` (`^8.21.3`) are direct. 

**NOT auto-fixed.** `npm audit fix [--force]` would rewrite `package-lock.json`, risk native-module/Electron ABI rebuilds (`sharp`, `better-sqlite3`, `keytar`, `onnxruntime`, `node-llama-cpp`, `sqlite-vec`), break `overrides`, and can't be verified on **Windows 10/11 + macOS** here. Per objective rollback, not applying unverifiable dependency changes. **Cannot claim secret/CVE zero errors.** 

## Secret scan findings (no real secrets found; can't prove absence)

Matches are **test fixtures**: `BEGIN PRIVATE KEY` + `MIIBVAIBADAN`/`FAKE`, `AKIAIOSFODNN7EXAMPLE`, `sk-abcdef...`, `hunter2`, `postgres://admin:...`, `password=SuperSecret9`. No `.env`, no `.pem`, no real `AKIA`/`aws_secret`, no real `BEGIN PRIVATE KEY`. Runtime secrets use `keytar` (`CredentialsManager`) + `scrubKeys`/`scrubMemory`. **Can't guarantee no secret in unscanned/binary/submodule content.** 

## Verification actually run

- `npm audit --omit=dev` (output above). secret `git grep`. No code change; `npm test`/`test:ci` not re-run (no patch). Baseline checks unaffected. 

## Cross-platform

Dependency tree is platform-shared; some packages have OS-specific native prebuilds. **`Requires physical Windows verification`; `Requires physical macOS verification`.** A fix must preserve `npmRebuild:false`, `beforePack` rebuild, `asarUnpack`, `overrides`, and `optionalDependencies`. Not `cross-platform verified`. 

## Remaining risks / NOT achieved

**Zero Errors NOT met**: 17 CVEs + 2 pre-existing `premium` typecheck errors + legacy tests skipped. No-disk; OCR-first; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; physical Win10/Win11/macOS; cross-OS CI; no baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty; `setup` not run. 

## Ponytail
Ran scans; changed nothing. Skipped `npm audit fix`, submodule scan, deep secret audit, physical OS. Risk: CVEs unremediated; can't verify both platforms.
