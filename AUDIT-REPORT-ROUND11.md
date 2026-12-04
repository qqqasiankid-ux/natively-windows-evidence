# Round 11 — CVE: `ws` update `8.23.1` (high); verified

**Status: NOT complete. Goal remains ACTIVE.** 

## Patch
`npm update ws`. `ws@8.21.3`→`8.23.1` (package `ws ^8.21.3` unchanged; lock). Fixes **`ws 8.0.0-8.22.2` high** (memory-exhaustion DoS via unbounded automatic pong). Pure-JS. 

## Verification actually run
`npm audit --omit=dev`: **12→11 (5 low,1 moderate,5 high); `ws` high removed; no critical.** `typecheck:electron` only 2 pre-existing `premium`; `build:electron` success; native rebuild. Commit `e389f87`. 

## NOT fixed (can't verify both OS / native)
Remaining 5 high: `@huggingface/transformers`, `adm-zip`, `follow-redirects`, `onnxruntime-node`, `tar`; 1 moderate;5 low. **`onnxruntime-node` is native + `overrides`-pinned `1.22.0`; `@huggingface/transformers@3.8.1`; can't verify rebuild on Win10/11+macOS.** Not `Zero Errors`. `Requires physical Windows verification`. `npm audit fix` not applied. 

## Remaining risks / NOT achieved
11 CVEs; no-disk; OCR-first; ROI; compact-JSON; strict server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; physical Win10/Win11/macOS; cross-OS CI; no baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty; `setup` not run. 

## Ponytail
`npm update ws`. Skipped native onnxruntime/transformers, `npm audit fix`, physical OS. Risk: can't verify both platforms.
