# Remaining risks, ranked (2026-12-04)

Ranked by "how likely is this to break the product in a real interview/proctored
session × how little the user can do about it". Each row names the evidence and
whether it is fixable in user mode.

## Rank 1 — macOS AVFoundation capture records the overlay (NOT fixable)

- **What:** `setContentProtection` hides from `desktopCapturer`,
  `getDisplayMedia`, WindowServer `screencapture` and **ScreenCaptureKit**
  (still and stream, 0.00% in 30/30 runs), but **not** from the legacy
  AVFoundation screen input. ffmpeg captured the magenta-marked overlay at
  99.85% in 30/30 runs; the control probe was visible to every stack.
- **Impact:** recorders built on AVFoundation `Capture screen` (ffmpeg, some
  native/QuickTime-class tools) can see the overlay. Any claim of mac-wide
  invisibility is false. OBS Display Capture uses SCK on macOS 15+ and is
  expected to hide it; direct OBS is UNVERIFIED.
- **Fix:** none in Electron. The capturing app chooses the stack; a
  kernel/extension-level trick is out of scope. The honest fix is product copy +
  second-device mode.
- Evidence: `docs/audit/2026-12-04-stealth-matrix.md` §2, §3a;
  `docs/audit/artifacts/proctor-sim-2026-12-04/summary.json`.

## Rank 2 — OnVue / fullscreen-exclusive secure browser (UNVERIFIED, architectural)

- **What:** the overlay is a topmost `'floating'` NSPanel/WS_EX_NOACTIVATE
  window. Nothing proves it paints above a DirectX exclusive OnVue session, and
  WDA does not hide the process from OnVue's enumeration.
- **Impact:** the headline "undetectable interview copilot" use case can fail at
  the only moment it matters.
- **Fix:** second device (`PhoneMirrorService` + browser extension), or windowed
  mode. Do not promise overlay-over-OnVue without a physical Win11 VM run.
- Evidence: matrix §5.

## Rank 3 — Windows is reviewed, never executed (physical verification gap)

- **What:** WDA/toolwindow harness, DPAPI, installer, mixed DPI, global hotkeys
  and the NSIS build have automated branch tests only. No Windows host in this
  environment, and the GitHub token cannot trigger Actions.
- **Impact:** a Windows-only regression ships undetected.
- **Fix:** run the committed `ci.yml` / `release-windows.yml` on a real runner
  (needs a `workflow`-scoped token or a maintainer push).
- Evidence: `docs/release-readiness.md`, `ci.yml`.

## Rank 4 — Token target and cost are not proven (−35% whole turn, not ≥50%)

- **What:** duplicate-capture answers cut whole-turn tokens ~35%; an unchanged
  screen cuts 87–90% only when the cross-turn gate fires. The objective's "≥50%
  with zero quality regression, blind-judged on 20 questions" is **not proven**.
  Per-answer cost is **UNVERIFIED** (no provider dashboard).
- **Impact:** unit economics may be better than baseline but are not contractual.
- **Fix:** run the 20-question set with a key, blind-judge with a second model,
  screenshot the provider dashboard. Instrumentation exists
  (`electron/llm/performance/recorder.ts`, `scripts/bench-token-replay.mjs`).
  A 768 px WebP q70 preset does **not** exist yet; adding it without the eval
  would be a quality gamble.
- Evidence: baseline-vs-after §3–4.

## Rank 5 — No durable offline queue for answers

- **What:** retry with jitter/`Retry-After`, provider failover and bounded
  timeouts exist. The SQLite outbox queues usage/licence events, **not**
  user questions.
- **Impact:** a network drop loses the in-flight question; the user must press
  the hotkey again.
- **Fix:** queue the answer request (question + image reference) and drain on
  reconnect; the outbox is a working pattern to copy.

## Rank 6 — Private `premium` submodule absent (95 tests + Pro paths unverified)

- **What:** the checkout has a 53-line local shim for two licence exports; 95
  failing tests and every Pro/licence path need the private submodule.
- **Impact:** the full suite is green only with the shim; Pro behavior is
  reviewed, not run.
- **Fix:** clone with submodule credentials and run `npm test` unchanged.

## Rank 7 — Process masquerading is itself an EDR signal

- **What:** the app renames helpers (`corespeechd`, `audiodg`), uses
  `powershell -EncodedCommand` + `Add-Type` for browser-page crops, installs
  low-level keyboard/mouse hooks, and enumerates window titles. Windows builds
  may be unsigned.
- **Impact:** EDR/DLP products and proctors that enumerate processes (WDA does
  not hide them) can flag it; SmartScreen warns on install.
- **Fix:** sign the Windows build; remove the PowerShell path; decide whether
  masquerading is worth the signal. Not changed here.

## Rank 8 — Full macOS packaging needs Xcode 26; signed artifacts not built here

- **What:** the Parakeet Neural Engine helper needs Xcode 26 / Swift 6.2. Only an
  unsigned Intel DMG (677 MB) was identity-verified here.
- **Impact:** the arm64 signed/notarized DMG is a CI task, not a local one.
- **Fix:** run `release-macos.yml` on `macos-26` with signing secrets.

## Rank 9 — No field crash-free/telemetry signal

- **What:** telemetry is local JSONL only (by design). Crash-free sessions and
  real p50/p95 latency are **UNVERIFIED**; the crash harness (109/137/107 ms)
  is the only evidence.
- **Impact:** regressions are found by users, not dashboards.
- **Fix:** opt-in aggregate metrics, or accept the privacy trade-off explicitly.

## Rank 10 — Prompt caching on gateways is unverified

- **What:** `prompt_cache_key` is not sent on LiteLLM/9Router/NIM/OpenRouter;
  Fluxion/AgentRouter send the system prompt as a plain string by design.
- **Impact:** cached-input savings are smaller than they could be; no dashboard
  confirms cache hits anyway.
- **Fix:** only after a provider confirms the field is honored.

## Not a risk (verified this round)

- Renderer crash → answer restored in 107–137 ms with content protection intact.
- Display-metrics change → bounds + stealth recovered (7/7 tests).
- Keys at rest: safeStorage/DPAPI + encrypted fallback; no plaintext keys.
- Capture retry on empty frames; invalid key rejected on save.
- Build/typecheck/tests at HEAD: build 13.2 s, 0 type errors, lib 3,225 pass,
  scripts 407 pass.
