# Round 8 addendum — CVE: `zod` bump `^4.6.5` -> `^4.6.6`

**Verified, minimal, reversible.** `npm audit --omit=dev`: `zod <4.6.6` **high**. `zod` is a direct dep, pure-JS, no native binding. `package.json` `zod ^4.6.5`→`^4.6.6`; lock `zod@4.6.5`→`4.6.6`. 

**Verification actually run:** `npm run typecheck:ts5` clean; `typecheck:electron` only 2 pre-existing `premium`; `NATIVELY_CORE_SMOKE=1 build:electron` success; `PerceptualHash` 18/18; `npm audit --omit=dev` **17 → 16 vulnerabilities (5 low,1 moderate,7 high,3 critical); `zod` high removed**. No regression. Commit `e46a9c0`. 

**NOT fixed:** **`cross-spawn 7.0.0-7.0.6` critical** (transitive electron-builder/cross-env/node-llama-cpp; 7.1.2 exists but can't verify native/Electron-ABI rebuild on Win10/11+macOS); **`@simple-git/argv-parser <2.0.1` critical** (`simple-git@3.36.0` pins `^1.1.0`, node-llama-cpp; bumping breaks `simple-git` API); `@simple-git` packaging `asarUnpack`; rest. **Not `Zero Errors`.** `npm audit fix` not applied. **`Requires physical Windows verification`; `Requires physical macOS verification`.** Can't claim cross-platform. 

Skipped: `cross-spawn`/`argv-parser` override, `npm audit fix`, full `npm test` (premium empty), physical OS, native rebuild verify. Risk: can't verify transitive/native both platforms.
