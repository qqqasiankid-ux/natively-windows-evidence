# Production hardening pass — 2026-12-03

Scope: screen capture → preprocessing → AI inference → overlay → cleanup, for macOS and Windows 10/11.
Everything below was **executed on one macOS 27.2 / arm64 machine**. Nothing was run on Windows; Windows
claims are "reviewed, unit-tested with injected platform values", never "verified".

Evidence legend: **measured** (ran here) · **estimate** (published formula / chars÷4) · **reviewed** (read, not run).

## 1. Baseline (commit `36b1680`, before any change)

| Item | Baseline | Kind |
|---|---|---|
| `npm test` | 17,922 tests · 17,608 pass · **184 fail** · 24 cancelled · 105 skipped · 3m53s | measured |
| `typecheck:electron` | 2 errors (empty private `premium/` submodule) | measured |
| `npm audit --omit=dev` / all | 0 / 8 (7 moderate, **1 high: electron 43.7.7**, cert-trust advisory) | measured |
| Screen data on disk | PNG of every capture in `userData/screenshots`; optimizer JPEGs in `$TMPDIR/app-vision-optimized` (**398 residual files / 7.0 MB found on the audit machine**); OCR temp PNGs; SQLite table `screenshot_descriptions` (text of the screen); every delete = zero-overwrite + fsync | measured + source |
| Third-party telemetry | PostHog / Axiom / Sentry sinks in `telemetrySinks.ts` (env-gated) | source |
| Output ceiling | 65,536 tokens on every call; Ollama `num_predict` unset | source |
| Tokens per screenshot turn | ≈ 11.5 k (image 23 %, prompt 64 %, output 12 %): answer call + a second "record" vision call | estimate |
| Cross-turn dedupe | none on the live path (`dedupeUnchangedFrames` has no caller; dHash gate is dead code; it also missed 5/6 real paragraph changes) | measured |
| Idle footprint of the whole app (see §3 for method) | summed process RSS ≈ 1.89–1.94 GB, CPU median ≈ 8.1 %, `screenshots/` and `extra_screenshots/` created at start-up | measured |
| Local capture→preprocess latency (1080p) | p95 29–381 ms per capture (synthetic frames; excludes `desktopCapturer` and overlay IPC) | measured |
| Fresh `npm ci` on a clean machine | **broken**: `overrides.tar=8.1.0` makes node-gyp's Electron-header install throw `extract needs input or file` | measured |

## 2. What changed

**Privacy / data hygiene**
- Frames are held **only in memory** (`services/screen/volatileImages.ts`): same path strings (IPC, validation and renderer contracts unchanged), readers get private copies, `secureWipe*()` zeroes and drops, bounded (64 entries / 384 MB, derived frames evicted first), zeroed on quit and on fatal exit. Capture, stitched capture, phone/clipboard/drop images, formula images, optimizer output, OCR, the browser-page crop and the vision-capability probe image no longer touch the disk. Start-up purges residue from older builds.
- Screen **transcriptions** are memory-only (bounded LRU); migration v35 drops `screenshot_descriptions` and VACUUMs.
- PostHog/Axiom/Sentry code removed; telemetry is local JSONL only. Log redaction now covers free-text `Authorization:` / `x-goog-api-key:` / `?key=` / `token=`.
- Electron 43.7.7 → **43.9.0** (compromised intermediate-certificate advisory; ABI unchanged, no native rebuild needed).
- Second wave: `hindsightApiKey` and `stealthProxy` (a URL that can embed credentials) moved out of `settings.json` into a `safeStorage` file (Keychain / DPAPI), session-only when unavailable, one-time scrubbing migration; a custom embedding endpoint that would send text + API key over cleartext `http://` to a non-local host is refused (scheme-less remote hosts default to `https`); LiteLLM / 9Router auto-derived output budgets held to the shared ceiling.
- `.gitignore` covers `.env.*`, `*.pem/*.p12/*.pfx/*.key/*.cer/*.keystore/*.mobileprovision`; `.gitleaks.toml` allow-lists only synthetic test fixtures.

**Token efficiency**
- Within one request, of several captures of the same unchanged screen only the **newest** is sent (`FrameChangeGate.ts`: dHash + 64×36 luma-grid + mean-luma; strict; never throws; unreadable input is always kept; formula images exempt). Wired into answer, code-hint and brainstorm.
- One shared output ceiling **16,384** tokens (was 65,536) and Ollama `num_predict` **8,192** (was unlimited); Ollama now receives the same 1536 px JPEG as every other adapter instead of the raw frame.

**Reliability (bounded, jittered, cancellable)**
- New `utils/retry.ts` (`retryWithBackoff`, Retry-After, abortable waits). Capture: typed `CaptureError` codes + 3 bounded tries only for "OS has no frame yet". Fixed: Codex OAuth refresh had no timeout (wedged forever); Qwen STT infinite revive loop; no jitter in 6 reconnect loops; ElevenLabs gave up non-terminally; Deepgram handshake could pin `isConnecting`; embedding fetches had no timeout; a throwing hotkey subscriber escaped as `uncaughtException` (app exit); `os.networkInterfaces()` throw on Windows; late native/stream errors after `destroy()`; model-download wall-clock cap made 650 MB files impossible on slow links; **write-after-destroy race in the model downloaders**; LLM `withRetry` had no jitter, ignored Retry-After and slept after the last attempt; a fatal exit orphaned the Hindsight process tree.
- `computeThumbnailCrop`: a selection overhanging the left/top edge returned a non-empty crop of the **wrong region**; NaN passed every `<= 0` guard. Fixed; 55 table-driven DPI / negative-origin / mixed-scale cases added.

**Capture exclusion (documented OS APIs only)**
- Window audit (13 window/notification kinds): cropper was not protected at creation (fixed); injectable `resolveCaptureExclusionSupport` (macOS 15+ = *unverified*, Windows < 19041 = *degraded*); inventory test fails if a new window is added without classification. `npm run test:capture` is a live check that **skips** (never prompts) without Screen Recording permission.

**Setup / preflight**
- `npm run setup` = Node gate → `npm ci` (no shell) → headless Electron runtime doctor (`scripts/preflight-electron.cjs`: macOS Screen Recording / Microphone / Accessibility / safeStorage, Windows 10-vs-11 build, < 19041 notice, per-display DPI, native-module load) → API-key dry run (`GET /models`, 5 s, never prints a secret, 429/5xx/offline = warning). `.github/workflows/ci.yml`: macOS + Windows + windows-2022 matrix.
- Second wave (reliability): HuggingFace and Ollama downloads get an idle (stall) timeout instead of a wall-clock cap; GoogleSTT lazy reconnect backs off and ends in one terminal error; STT failover probe is bounded; embedding retry has jitter; PhoneMirror status timer cannot raise an unhandled rejection; release-notes fetch is parallel under one 6 s deadline.
- `tar` override scoped (`node-gyp → ^7.5.4`) so a clean install works.

## 3. Results (after)

| Item | After | Kind |
|---|---|---|
| `npm test` (last full run) | 18,240 tests · 18,039 pass · **95 fail** · 0 cancelled · 105 skipped (baseline: 17,922 · 17,608 · 184 · 24 · 105). 236 baseline failure entries fixed; 1 failure that run was a flaky idle-timeout test whose cause (a destroyed stream's lazy open recreating a deleted partial file) is fixed in the app code and passes 10/10 under CPU load. **Every remaining failure traces to the empty private `premium/` submodule** (56 files name `premium/` themselves; 3 more reach it through `ipcHandlers.ts` requiring `premium/…/LicenseManager` / `licenseVerifyPolicy`; one is a deliberate `todo`). | measured |
| `typecheck:electron` (TS7 and TS5), root `typecheck:ts7` | only the same 2 premium errors / clean | measured |
| `npm audit --omit=dev` | **0** | measured |
| `npm audit` (all) | 8: electron-builder chain (moderate; the offered fix is a *downgrade* to 25.1.0, not applied) + **1 high `tar` reachable only through dev-time `node-gyp`** (node-gyp 13.1.0 still needs tar 7) | measured |
| Secret scan (gitleaks, history) | no real secret; 1 policy finding: `AntigravityService.ts` embeds a vendor `GOCSPX-…` OAuth client secret | measured |
| Disk writes on capture→dedupe→optimize→vision→preview→cleanup | **0** (every write primitive traced, incl. `sharp.toFile`) | measured (`NoDiskScreenPipeline.test.mjs`) |
| Network on the screen path | only the configured endpoint (TCP/DNS/UDP/fetch traced; canary proves the tracer sees strays); no remote host named in the screen modules; no third-party telemetry reference anywhere in `electron/` | measured (`NetworkAllowlistScreenPath.test.mjs`) |
| Fresh `npm run setup`, clean `HOME`, fresh clone | exit 0 in **93 s**, ends "OK with warnings" (macOS only) | measured |
| Idle footprint of the whole app, after | summed process RSS ≈ 1.90–1.93 GB, CPU median 9.3–12.7 %, no screenshot directories created. Method: Vite dev renderer, `--use-mock-keychain`, fresh userData, 60 s unattended, 3 runs per tree; sum of per-process RSS counts shared pages repeatedly, so read it as an upper bound. Per-process breakdown (4 runs): GPU process ≈ 7–8 % in both trees; main process 0.7–1.2 % at baseline vs 1.9–2.3 % after. The diff adds no periodic timer and the after-tree log is no chattier, so I read the ≈ 1 pt as noise — **not proven**. Outbound sockets at idle (lsof every 4 s): none in either tree. A dev renderer is heavier than a production one; this is a before/after comparison, not a production number. | measured |
| Duplicate screenshots in one request | attachment image tokens **−80 %** (5 identical), −66.7 % (3), −60 % (1 distinct of 5); whole turn **−35 % / −21 % / −26 %**; no real change ever dropped in 8 scenarios | estimate over measured replay |
| Local stages, 1080p / 2880×1800 | collapse of a 5-frame tray p50 50–165 ms, max 344 ms; per-capture decode→hash→encode p95 ≤ 235 ms | measured (synthetic, loaded machine) |

Real product bugs found while repairing the old tests: the exam-answer toast called the raw `setVisibleOnAllWorkspaces(true)`, which flips the macOS activation policy (a Dock tile could appear in undetectable/exam mode) — now `setVisibleOnAllWorkspacesKeepingDock`; the Parakeet/Nemotron partial-file race above; the vision-capability probe left a temp file. The toast fix is source-pinned only and needs a physical macOS check.

## 4. Not met / not done — read this before trusting the rest

1. **">= 70 % token reduction on duplicate/static screens" is met for attachment image tokens (−80 %), not for a whole turn (−35 %).** The replay benchmark's 98 % comes from a *cross-turn* gate that skips an entire answer when the screen is unchanged. It is **not enabled**: a one-glyph edit is invisible to dHash + block grids, the repo pins that the screen record never takes a perceptual match, and I cannot run live quality evaluations here. It lives in the benchmark (`strategy=proposed`) as the documented upper bound.
2. **No local OCR-before-vision, no automatic ROI crop, no response-schema/compact-JSON output, no new prompt-cache keys.** OCR was deliberately retired in the repo (2026-05-17), `tesseract.js` would download `eng.traineddata` from a third-party CDN on first use (no language data is bundled), and the benchmark shows gating, not cropping, is the lever (ROI ≈ 1 pt). Prompt-cache gaps (no `prompt_cache_key` on the LiteLLM / 9Router / NIM / OpenRouter requests; Fluxion / AgentRouter send the system prompt as a plain string by design) are unchanged: whether those gateways accept the field cannot be verified offline.
3. **Active (mid-capture) CPU/RAM of the whole app was NOT measured** (needs Screen Recording permission); idle was, with the caveats in §3. The unpackaged production build cannot load its `file://` renderer, so the idle numbers use the Vite dev renderer.
4. **Capture exclusion is unverified end to end.** The live check skipped (Screen Recording `denied` for the runner). macOS 15+ ScreenCaptureKit may ignore `NSWindowSharingNone`; Windows < 19041 shows a black box instead of excluding. No UI string claims invisibility (pinned by a test).
5. **Windows 10 / 11: nothing executed.** All Windows branches (build classification, DPAPI, `taskkill`, mixed DPI, global shortcuts, cropper shield order) have injected-platform unit tests only. `ci.yml` has never run on GitHub.
6. **95 pre-existing test failures remain, all behind the private `premium/` submodule** (absent; needs credentials). The ~60 other failing files were repaired: stale source pins and fixtures (the meeting DB is `app.db`, renamed from `natively.db`; frames are in memory; `main.ts` handlers gained parameters), plus three real product bugs the repairs surfaced (below). "100 % pass" is therefore not achievable without that submodule.
7. **EDR / antivirus risk is reported, not reduced.** Process masquerading (`audiodg.exe` / `corespeechd`, `appId` `com.apple.corespeechd`), `powershell -EncodedCommand` + `Add-Type` in `BrowserPageCrop.ts` (also the assessment-refusal retry), global low-level keyboard/mouse hooks, window-title enumeration, no Windows code signing. I did not extend or harden any of these; the recommendation is removal, not polish.
8. Still open (found, not fixed): `AntigravityService.ts` embeds a vendor OAuth client secret (a build-time bake-in like the calendar secret is possible but needs a release gate); `EmbeddingProviderResolver` has its own loopback list; `docs/releases/v3.2.1.md` still says Electron 43.7.7; the auto-start Hindsight server cannot run from a Windows source checkout (it now fails with a typed error instead of `ENOENT`); a user-saved `http://<remote>` custom embedding endpoint is now refused (by design).

## 5. Re-running the checks

```
npm run setup                  # one command: node gate -> npm ci -> doctor
npm run preflight              # doctor only (--json for machines)
npm test                       # full suite (3-5 min)
npm run bench:token-replay     # replay benchmark (baseline / shipped / proposed)
npm run test:capture           # live capture-exclusion check (needs Screen Recording; skips otherwise)
# disk and network traces run inside `npm test`:
#   electron/services/__tests__/NoDiskScreenPipeline.test.mjs, NetworkAllowlistScreenPath.test.mjs
```
