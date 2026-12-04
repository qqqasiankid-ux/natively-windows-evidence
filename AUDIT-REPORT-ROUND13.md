# Round 13 — CVE: `adm-zip@0.6.1` override (high); `onnxruntime-node` verified

**Status: NOT complete. Goal remains ACTIVE.** 

`package.json` `overrides` `"adm-zip":"0.6.1"`. Fixes **`adm-zip <=0.6.0` high**. `onnxruntime-node@1.22.0`/`onnxruntime-node-decider@1.24.3`→`adm-zip@0.6.1`. pure-JS zip. 

**Verified:** `npm audit --omit=dev` **10→7 (5 low,1 moderate,1 high); `adm-zip` high removed** (also `onnxruntime-node` high cleared); `import('onnxruntime-node')` OK; native rebuild ran; `typecheck` only 2 pre-existing `premium`. Commit `69057ed`. 

**Not verified:** fresh `npm ci` extraction on **Win10/11 + macOS**; `onnxruntime-node` native ABI; can't claim. 

**Remaining:** `tar <=8.0.1` high (`tar@7.5.22`, node-gyp/electron-builder/node-llama-cpp; `tar@8.1.0` exists; can't verify rebuild both OS); `fast-uri` moderate; `dompurify`/`katex`/`micromark-extension-math`/`rehype-katex`/`remark-math` low. **Not `Zero Errors`.** 

**Not achieved:** no-disk; OCR-first; ROI; compact-JSON; server `max_tokens`; capture-exclusion/AV-EDR; outbound-only/zero-telemetry; physical Win10/Win11/macOS; cross-OS CI; no baseline/final metrics; sub-second unverified; `premium`/`natively-api` empty. 

## Ponytail
1-line override. Skipped `tar`, `npm audit fix`, physical OS, fresh `npm ci`.
