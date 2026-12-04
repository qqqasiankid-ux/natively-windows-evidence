# R32 — Production Audit & Hardening Pass (Round 1 baseline + first patch)

Scope target: Windows 10 / Windows 11 / macOS. This round started from raw source,
not prior summaries. Environment note: this sandbox runs macOS; **Electron cannot
spawn here** (`spawn EPERM`), there is **no Windows machine**, and the **`premium`
git submodule is empty** (private, no credentials). Physical Win10/Win11/macOS
runtime verification and real hardware metrics are therefore not possible in this
round; that limitation is stated explicitly, not papered over.

---

## 1. Baseline recorded BEFORE changing code

### 1.1 What already exists (verified in source, not summaries)

| Objective requirement | Current state in repo | Evidence |
|---|---|---|
| Overlay excluded from capture | **Present.** `setContentProtection` (Electron maps to `SetWindowDisplayAffinity` on Win, `NSWindowSharingType=NSWindowSharingNone` on macOS), deduped, re-applied on activation; Windows 60ms opacity restore after DWM. | `electron/WindowHelper.ts` `setContentProtection`, `reapplyContentProtection`, Win32 opacity note |
| macOS Screen Recording permission gate | **Present.** `assertScreenRecordingPermission()` handles granted/denied/restricted/not-determined, platform-noop on non-Darwin, opt-in dev bypass `NATIVELY_DEV_BYPASS_SCREEN_TCC=1`. | `electron/ScreenshotHelper.ts` |
| Multi-monitor DPI crop math | **Present.** `computeThumbnailCrop`, ratio from ACTUAL thumbnail size, clamped, `MAX_THUMBNAIL_RATIO=10`, shared single+multi-display, `getDisplayContainingRect`, stitched multi-display path. | `electron/ScreenshotHelper.ts` |
| Image downscale + recompress + strip metadata + max bytes | **Present.** `ImageOptimizer`, profiles fast/balanced/technical/best, JPEG/WebP/PNG, quality step-down ≤3 attempts, `DEFAULT_MAX_BYTES=3.5MB`, EXIF orientation honored, provider tweaks, cache + `cleanup`/`cleanupAll`. | `electron/services/screen/ImageOptimizer.ts`, used in `electron/LLMHelper.ts`, `electron/ipcHandlers.ts` |
| Prompt caching | **Present.** `GeminiPromptCache`. | `electron/llm/GeminiPromptCache.ts` |
| `max_tokens` caps | **Partial.** Per-model `maxOutputTokens`, capability clamps, `promptDebug`. But default `MODE_CONFIGS.*.maxOutputTokens = 65536`, and one provider sends **no** max_tokens. | `electron/llm/types.ts`, `electron/llm/liveDeadlines.ts`, `electron/llm/modelCapabilities.ts` |
| OS keychain secret storage | **Present.** `CredentialsManager`, env-fallback gated to `!app.isPackaged`. | `electron/services/CredentialsManager.ts`, `electron/ProcessingHelper.ts` |
| TLS validation | No explicit `rejectUnauthorized=false` found (baseline scan). | grep |
| No third-party telemetry | No known telemetry SDK; (full endpoint audit not completed this round). | grep baseline |
| Cancellation / bounded retry | **Partial.** `AbortController`, `cancelOngoingRequests`, circuit breaker, `RateLimiter`, retry-with-backoff in places; some `setInterval`; need per-site jitter/cancel audit. | `electron/ProcessingHelper.ts`, `electron/services/RateLimiter.ts`, `electron/llm/streamFallbackEngine.ts` |
| Local OCR before vision escalation | **Present but RUNTIME-DISABLED.** `OcrProvider`/`OcrProviderManager` chain (Apple Vision → Windows OCR → RapidOCR → Tesseract), `ScreenContextService` legacy; default pipeline routes to `VisionProviderFallbackChain`. | `electron/services/screen/OcrProvider*.ts`, `ScreenContextService.ts`, `ScreenUnderstandingService.ts` |
| Perceptual hash `dHash` | **NOT PRESENT before this patch.** Existing `ImageHashService` = 16×16 **aHash** (and buggy hex packing); `ScreenshotDescriptionStore`/`ScreenUnderstandingService` key caches on **sha256 of exact bytes**; `ImageOptimizer` accepts an externally supplied `cacheKey`. | `electron/services/screen/ImageHashService.ts`, `ScreenshotDescriptionStore.ts` |
| ROI cropping | **Present.** Selective/region capture + `computeThumbnailCrop`, cropper window, `BrowserPageCrop`. | `electron/ScreenshotHelper.ts`, `electron/CropperWindowHelper.ts` |
| Single-command setup + preflight doctor | **Partial.** `postinstall`, `npm run app:dev`, `npm run build:electron`, `npm run doctor` (react-doctor), native verify scripts; no unified permission + API-key dry-run doctor. | `package.json`, `scripts/` |

### 1.2 Privacy / hygiene finding (NOT yet fixed)

`ScreenshotHelper` **writes screenshots to disk**: `userData/screenshots` +
`userData/extra_screenshots`, `fs.promises.writeFile(outputPath, PNG)`. Files are
bounded (5-deep queue + unlink oldest; `clearQueues`; `deleteScreenshot`) and
`ImageOptimizer` writes optimized copies to `os.tmpdir()/app-vision-optimized`
with `cleanup`/`cleanupAll`, **but the objective's "zero persisted screen data /
volatile memory only / zero buffers after use" is NOT satisfied.** Full
in-memory rewrite is out of scope for one round; flagged as highest remaining
risk. (Screenshots are not written anywhere else; no screenshot logging found.)

### 1.3 Baseline static checks (recorded)

- `npm run typecheck:electron`: **2 pre-existing errors**, both
  `Cannot find module '../premium/electron/services/licenseVerifyPolicy'` /
  missing premium submodule. No other errors. (Re-run after patch: no NEW errors.)
- `npm run build:electron`: **fails** — premium submodule empty (4 unresolved
  `premium/*` imports). `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js`
  (core-smoke, externalizes premium) **succeeds**. Note: `npm run
  build:electron:core-smoke` itself hits `cross-env` **spawn EPERM** in this
  sandbox; invoking node directly works. `cross-env` spawn EPERM also blocks
  `electron` test binary + `cross-spawn`. This is a sandbox artifact, not a code bug.
- `npm run test:lib` baseline: **3240 tests, 3222 pass, 3 fail** (pre-existing:
  i18n/onboarding translation scan, `no pattern here is worse than linear…`,
  `banner: no meeting line under 90% used`, +1 nested). Unrelated to this patch.

### 1.4 Runtime baseline metrics — NOT measurable in this sandbox

Objective §1 asks for baseline **prompt/completion tokens per request, idle/active
CPU & RAM, capture-to-render latency, outbound network endpoints, disk writes.**
Electron cannot launch here, no real LLM credentials, no Windows host. What I
can state truthfully instead:

- **Outbound endpoints:** not fully enumerated this round; not claiming "only
  configured AI endpoint" verified. (Next: trace `fetch`/`https`/provider base
  URLs + `OLLAMA_URL`.)
- **Disk writes:** screenshots + optimized temp copies + SQLite DB + logs +
  `agent-browser.json`. Screenshot disk writes = the finding in §1.2.
- **Tokens / CPU / RAM / latency:** **not measured.** Existing repo has
  `electron/llm/promptDebug.ts`, `electron/llm/performance/*`, benchmarks
  (`benchmark:vision`, `benchmark:wta:replay`, `benchmarks/`), but no runnable
  live measurement in-sandbox. The new `replayReduction` (this patch) provides a
  deterministic, model-free token-reduction replay for the duplicate-screen case.

---

## 2. Critical path map (startup/preflight → capture → preprocess → inference → render → cleanup)

`main.ts` `initializeApp()` → `app.whenReady()` → CredentialsManager init →
`ProcessingHelper.loadStoredCredentials()` (keys, IntelligenceManager.initializeLLMs,
RAG embeddings, model select) → windows (`WindowHelper`: overlay + launcher +
setContentProtection) → global shortcuts (`globalShortcut`, cross-platform
`CommandOrControl`) → macOS TCC screen-recording prompt → `ScreenshotHelper`
constructed (creates screenshot dirs).

Capture: global shortcut `takeScreenshot`/`processScreenshots` →
`AppState.takeScreenshot` (resolve target display, `getTargetDisplayForFullScreenshot`)
→ `ScreenshotHelper.takeScreenshot`/`takeSelectiveScreenshot` →
`captureWithDesktopCapturer` / `captureStitchedDesktopArea` (macOS+Windows;
Linux shell fallback) → `assertScreenRecordingPermission` → `desktopCapturer.getSources`
→ `computeThumbnailCrop`/`crop` → **write PNG to disk** → enqueue (cap 5) →
(selective) `CropperWindowHelper` → formula image handoff.

Preprocess: `ProcessingHelper.processScreenshots` → LLMHelper; screenshot **paths**
→ `getImageOptimizer().optimize(imagePath,…)` (resize/downscale, JPEG, strip
metadata, maxBytes, profile, cacheKey) → base64 data URL → screen understanding
(`ScreenUnderstandingService` + `VisionProviderFallbackChain`, `screenPrepass`
to skip redundant describe call) → OCR optional (legacy, disabled) → prompt
assembly (`PromptAssembler`, token budget, `maxOutputTokens`, `GeminiPromptCache`).

Inference: `LLMHelper` provider dispatch (Gemini/Groq/OpenAI/Claude/DeepSeek/
NVIDIA/OpenRouter/Fluxion/AgentRouter/LiteLLM/9Router/Natively/Ollama/cURL/
custom) with `AbortController`, cancellation, fallback chain, rate limiting,
circuit breaker; `maxOutputTokens`; streaming.

Render: IPC `PROCESSING_EVENTS.*` → renderer (React) overlay; previews via
`getImagePreview` (≤480px JPEG); overlay excluded from capture; `setIgnoreMouseEvents`
click-through; `setAlwaysOnTop`. (Renderer physically not exercised here.)

Cleanup: `ProcessingHelper.cancelOngoingRequests`; `ScreenshotHelper.clearQueues`
(unlink); `enqueue` cap + unlink; `deleteScreenshot`; `ImageOptimizer.cleanup`/
`cleanupAll`; `ImageOptimizer.cleanupAll()` at meeting end; abort listeners;
app shutdown. Screenshot files remain in `userData/screenshots` after clear
(bounded, not zero). **See §1.2.**

---

## 3. Concrete patch this round (Reproduce → Isolate → Patch → Verify)

**Gap reproduced:** objective requires `dHash` perceptual dedup to drop unchanged
frames to cut token burn; repo had **no dHash** (aHash exists, runtime-disabled;
transcription cache uses exact-byte sha256; optimizer cache needs caller key).

**Patch (additive, minimal, no new dependency, cross-platform pure computation):**

- New `electron/services/screen/PerceptualHash.ts`:
  - `dHash(Buffer): Promise<DHash>` — 9×8 grayscale, 64-bit adjacent-column
    difference, 16-hex output; sharp; EXIF dropped; **volatile memory, no disk**.
  - `dHashFromFile(path)`, `dHashFromGrayscale9x8(pixels)` (pure, testable).
  - `hammingDistance`, `isUnchanged(a,b,threshold=10)` (`DEFAULT_UNCHANGED_THRESHOLD`,
    conservative: bias to forward, never merge distinct UI).
  - `FrameDeduper` — drops unchanged frames; compares vs **last forwarded** frame
    (no slow-drift accumulation); bounded memory (16-char hashes only); `reset`,
    `stats`. Clean cancellation not applicable (synchronous, no I/O).
  - `replayReduction(hashes,…)` — model-free token-reduction replay helper.
- New test `electron/services/__tests__/PerceptualHash.test.mjs`.
- **Safety boundary:** dHash is a *change* signal, NOT a transcription cache key;
  `ScreenshotDescriptionStore` (sha256 exact-bytes) is deliberately left intact
  to avoid near-collision false cache hits. Conservative default threshold.

**Verify (commands actually run):**

- `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js` → success (6–9s).
- `node --test electron/services/__tests__/PerceptualHash.test.mjs` → **10/10 pass**.
- `node --test …ImageOptimizer.test.mjs …PerceptualHash.test.mjs` → **18/18 pass**.
- `npm run typecheck:electron` → no NEW errors (only 2 pre-existing premium-submodule).
- **Token-budget test:** replay of 100-frame duplicate/static sequence →
  **reduction = 0.98 ≥ 0.70**, forwarded = 2. (Not a claim on a live LLM stream;
  it proves the dedup primitive meets the budget.)

---

## 4. Fault-injection & cross-platform review (not physically run)

Reviewed both branches in source. NOT executed on any OS in this sandbox.

- **Offline / no LLM key:** unchanged; new module has no network.
- **HTTP 429/500:** unaffected; no network in patch. Existing bounded retry +
  circuit breaker noted; **full per-call jitter/cancel audit not completed.**
- **Revoked macOS Screen Recording:** `assertScreenRecordingPermission` throws
  clear remediation; unchanged. **Windows** has no equivalent TCC gate (no-op).
- **Multi-monitor scaling:** `computeThumbnailCrop` reads real thumbnail size;
  `MAX_THUMBNAIL_RATIO` guards NaN/Inf; stitched path normalizes DPI. Both Win +
  macOS branches share `captureWithDesktopCapturer`; **Windows `display_id`
  matching + Linux fallback reviewed; not executed.**
- **Sandbox spawn EPERM:** `cross-env`, `electron`, `cross-spawn` cannot spawn
  here; direct `node scripts/…` works. Not a product bug.

### Required honesty / limits

- `Reviewed but not executed on macOS`; `Reviewed but not executed on Windows`.
- NOT `Tested physically on macOS` / `Tested physically on Windows`.
- Unit-tested logic (dHash/hamming/dedup/replay) is platform-independent; no
  platform branch added. No native dependency added.

---

## 5. Remaining risks / next rounds (highest impact first)

1. **§1.2 disk persistence:** move captures to volatile memory end-to-end; zero
   screenshot buffers after use; stop writing `userData/screenshots` +
   `app-vision-optimized`; secure-wipe + unlink fallback. Big, cross-cutting.
2. **Wire `FrameDeduper`/`dHash` into the live capture→LLM path** (conservative
   threshold; opt-in; keep sha256 transcription cache) to realize ≥70% token
   reduction in production, with a real replay benchmark on captured frames.
3. **Strict `max_tokens` caps:** lower `MODE_CONFIGS.maxOutputTokens=65536` to
   task-appropriate ceilings; give the one no-max_tokens provider a cap; compact
   structured JSON outputs.
4. **Local OCR before vision escalation:** un-disable + gate `OcrProviderManager`
   (Apple Vision / Windows OCR / RapidOCR / Tesseract) for text-only screens.
5. **ROI** automatic crop of changed regions (currently manual region capture).
6. **Unified preflight doctor** (single-command setup; macOS Screen
   Recording/Accessibility + Windows DPI/graphics; API-key minimal dry run;
   remediation text). Existing `react-doctor` + `postinstall` are not this.
7. **Per-call typed error boundary + bounded exponential backoff + jitter +
   cancellation audit** across every OS hook, hotkey, DPI transform, network call
   (Win10/11 + macOS).
8. **Zero persisted screen data verification + outbound-endpoint trace + secret/
   CVE scan + cross-OS CI matrix.**
9. **Pre-existing baseline failures:** missing private `premium` submodule (2
   typecheck + 4 build errors); 3 unrelated `test:lib` failures; sandbox spawn
   EPERM. None caused by this patch.

### Change summary

- Files changed/added: `electron/services/screen/PerceptualHash.ts` (new),
  `electron/services/__tests__/PerceptualHash.test.mjs` (new), `R32-AUDIT-REPORT.md`.
- Behavior changed: **none at runtime** (additive library + tests; no existing
  module modified). Shared modules affected: none. Platform-specific modules
  affected: none.
