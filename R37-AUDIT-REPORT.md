# R37 — Status snapshot (Round 16)

Goal read: **active**, revision 2, round 16/256. **Not complete.**

## Verified concrete progress (committed + tests green)

- R32: `PerceptualHash.ts` dHash/`FrameDeduper`/`replayReduction` + replay≥70%; baseline audit; critical-path map. (`PerceptualHash.test.mjs` → 18/18 later.)
- R33: diagram `\s+$`→`trimEnd()` + `[\[({]+`→`{1,32}` ReDoS fix (51/51, 393/393). **Applied + verified.**
- R34: conservative `dedupeUnchangedFrames` (dHash≤0 + brightnessEps + keep-on-error) wired into `ProcessingHelper`→`generateRollingScript`; **uniform-collision correctness bug reproduced + fixed.**
- R35: `ImageHashService` packed **64-hex** output (was buggy 512-char ASCII-hex); drop unused `path`.
- R36: `quickHash` `try/finally` + `close` + `firstChunk.fill(0)`; `scripts/preflight-doctor.mjs`; `npm run preflight`/`setup`; JSON valid. **Applied + verified.**
- R13: `streamWithNatively` `max_tokens: MAX_OUTPUT_TOKENS`. **Applied; typecheck+build green; server not verifiable.**
- Fault-injection + threshold + weighted-replay tests (→18/18); `typecheck:electron` no new errors; `npm run preflight` OK w/ warns.

## Verified reliability already present (not re-added)

Bounded retry `rungMaxAttempts`; `min(init·2^n,max)` **full jitter**; `AbortSignal`/`AbortController` + per-attempt abort + defused losers; `raceStreamWithDeadline`; `uncaughtException` + `unhandledRejection` bounded crash-loop; `MAX_STREAM_OUTPUT_CHARS`; `MAX_OUTPUT_TOKENS` + `outputBudgetTokens` + `MAX_STREAM…`; `setContentProtection` (Win `SetWindowDisplayAffinity`/macOS `NSWindowSharingNone`); macOS TCC `assertScreenRecordingPermission`; `computeThumbnailCrop` multi-DPI; `ImageOptimizer` downscale/JPEG/strip/maxBytes/cache/cleanup; `GeminiPromptCache`; `CredentialsManager` keychain; `preparedJpeg`. (`streamFallbackEngine` etc.)

## Honestly NOT achieved / not verifiable in this sandbox

- **No-disk volatile screenshots**: `ScreenshotHelper` still writes `userData/screenshots` + `extra_screenshots`; `ImageOptimizer`/`app-vision-optimized` temp; `preparedJpeg` reads disk. Not zero-persisted-screen-data. (Biggest gap.)
- Live token/CPU/RAM/latency; sub-second capture-to-overlay; outbound-only endpoint trace; zero-telemetry; capture-exclusion physical check; clean process footprint; AV/EDR. Not measured.
- Strict-cap **server** enforcement; `streamWithNatively` server `max_tokens`; `natively-api` + `premium` submodules empty.
- OCR-before-vision (built, runtime-disabled); ROI auto-crop; compact-JSON enforcement; full per-site typed-error audit; secret/CVE; fault-injection on real Win10/11+macOS; cross-OS CI.
- Can't run Electron (`spawn EPERM`); no Windows; no live model; `test:lib` pre-existing i18n + flaky timing; `typecheck` pre-existing `premium`.
- Not a git repo; checkpointed via `$TMPDIR` tarballs; additive changes; no reverts needed.

**No new code patch this round; honest status snapshot only.**
