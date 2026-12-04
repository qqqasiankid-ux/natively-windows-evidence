# STEP 1 — baseline vs after (measured, with gaps named)

**Baseline tree:** commit `36b1680` (2026-12-03 10:43 −0500), the tree before
the hardening pass. **After tree:** HEAD `cda5341` + this round's evidence
changes. Both on the same host (macOS 27.2.1 / arm64, 3024×1964 single built-in
display). Nothing here was run on Windows.

Kinds: **measured** = command run here · **documented** = run earlier in this
checkout and recorded in `docs/audit/2026-12-03-hardening.md` / `gates-round1.md`
with the same tree · **estimate** = chars÷4 or published formula · **UNVERIFIED**
= not obtainable in this environment.

## 1. The table

| Metric | Baseline | After | Kind / source |
| --- | ---: | ---: | --- |
| Build (renderer) | n/a | **13.20 s**, exit 0 | measured fresh; `npm run build` |
| Electron typecheck | 2 errors (missing private `premium/`) | **0 errors** | measured fresh; `typecheck:electron` |
| Renderer typecheck (TS7) | n/a | **0 errors** | measured fresh |
| Test suite (main) | 17,922 total · 17,608 pass · **184 fail** · 3m53s | 18,240 · 18,039 pass · **95 fail** | documented (all remaining failures behind the absent private submodule) |
| `test:lib` | n/a | **3,225 pass / 0 fail / 15 skip** | measured fresh |
| `test:scripts` | n/a | **407 pass / 0 fail / 2 skip** | measured fresh |
| `npm audit --omit=dev` | 0 | **0** | documented |
| `npm audit` (all) | 8 incl. 1 high (`electron 43.7.7`) | 8, high removed by Electron 43.9.0 | documented |
| Installer size | UNVERIFIED (not built at baseline) | **677 MB** Intel x64 DMG (identity-verified) | documented; arm64/signed build needs Xcode 26 |
| Idle RAM (whole app, summed RSS, upper bound) | 1.89–1.94 GB | 1.90–1.93 GB | documented; **no material change** |
| Idle CPU (median) | 8.1 % | 9.3–12.7 % | documented; the diff adds no timer — read as noise, **not proven** |
| Hotkey → answer, p50/p95 | **UNVERIFIED** | **UNVERIFIED** | no provider credentials/dashboard on this host |
| Local capture→preprocess p95 (1080p synthetic) | 29–381 ms | ≤ 235 ms | documented (local stages only, excludes network/LLM) |
| Tokens per screenshot turn | ≈ 11.5 k (image 23 %, prompt 64 %, output 12 %) | duplicate-in-request image tokens **−80 %**, whole turn **−35 %**; unchanged screen 20 captures → 1 send (**−87 %** whole turn), static+noise **−90 %** | estimate over measured replay (`scripts/bench-token-replay.mjs`) |
| Output ceiling | 65,536 tokens (Ollama unlimited) | **16,384** (Ollama 8,192) | source + documented |
| Cached-token count per call | UNVERIFIED | UNVERIFIED — adapters parse `cached_tokens`/`cache_read_input_tokens` where the provider sends them, but no dashboard ground truth | source |
| Cost per answer | **UNVERIFIED** | **UNVERIFIED** | needs provider usage dashboard; see §3 |
| Crash-free sessions (field) | UNVERIFIED | UNVERIFIED — no field telemetry; local harness is the only evidence | — |
| Renderer crash → answer restored | n/a | **109 / 137 / 107 ms** (3 cycles, budget 500 ms), content protection intact | measured fresh |
| Display change mid-session | n/a | 7/7 recovery tests pass; `display-metrics-changed` debounced 250 ms | measured fresh + documented |
| Fresh `npm ci` on a clean machine | **broken** (`tar` override) | fixed and exercised | documented |

## 2. STEP 1 reproduction matrix

| Fault | Result | Evidence |
| --- | --- | --- |
| Screen refresh / resolution change mid-answer | **PASS** — debounced 250 ms, bounds clamped to a surviving display, content protection + stealth re-asserted; the finalized answer is cached in main and re-rendered after a reload | `DisplayChangeRecovery` 7/7 fresh; `recoverAfterDisplayChange` at `electron/main.ts:10543`, wiring `:12298` |
| Renderer crash while an answer is on screen | **PASS** — 109/137/107 ms restore, window and content protection alive | fresh `npm run test:crash` |
| Black / empty frame | **PASS** — typed `EMPTY_FRAME` (`ScreenshotHelper.ts:275,696`), 3 bounded retries only for "OS has no frame yet" | source + `CaptureRetryFaultInjection` tests |
| Multi-monitor | **logic PASS, physical UNVERIFIED** — setting `overlay/cursor/display:<id>`, disconnected display falls back; crop math table-tested for mixed scale/negative origin | `electron/screenshotDisplay.ts`, `computeThumbnailCrop` tests; host has one display |
| Fullscreen-exclusive app | **UNVERIFIED** — no Windows host / OnVue licence; macOS fullscreen normal apps are covered by the floating panel, exclusive presenters are not | see `docs/audit/2026-12-04-stealth-matrix.md` §5 |
| Network drop | **partial PASS** — retry with jitter + `Retry-After`, provider failover, bounded timeouts; **no durable offline queue for answers** (the SQLite outbox queues usage/licence events, not questions) | `electron/utils/retry.ts`, `UsageOutbox.ts`; objective's "offline queue" is **not met** |
| Invalid key | **PASS** — save validates live and refuses; onboarding can defer; preflight has an optional dry run | `CredentialsManager`, `FirstRunByok2026_12_04` tests, `scripts/preflight-doctor.mjs` |

## 3. Cost — why it is UNVERIFIED

Ground truth is the provider usage dashboard. This host has no provider keys and
no dashboard access, and the app's own counter is explicitly not accepted. The
honest statement is:

- Tokens per answer were **estimated** from a replay benchmark, not billed.
- Cached-token counts depend on the provider (Gemini implicit cache, Anthropic
  `cache_read_input_tokens`, OpenAI `cached_tokens`); the adapters parse them
  when present but no dashboard corroborates the numbers.
- **Cost per answer = tokens × the provider's current price**, and the default
  model ids (`gemini-3.8-flash`, `gpt-5.4`, `claude-sonnet-4-6`,
  `deepseek-flash`) are priced by the provider, not by this repo. Any number
  printed here would be an invented one.

To close this: run 20 fixed questions with a key, screenshot the provider
dashboard before/after, and record input/output/cached tokens per call. The
instrumentation seam exists (`electron/llm/performance/recorder.ts`).

## 4. Quality guard for the token work

The objective asks for ≥50 % token cut with zero quality regression on a fixed
20-question set judged blind by a second model. Current evidence:

- Cut achieved: **−35 % whole turn** on duplicate captures, **−87–90 %** on an
  unchanged screen when the cross-turn gate fires; target ≥50 % is met only for
  the unchanged-screen case, **not** for every answer.
- Blind second-model judging on a fixed 20-question set: **UNVERIFIED** (no
  provider credentials; the judge harness exists but was not run here).

So STEP 3 is **partially met**: structural cuts are in and measured; the
≥50 %-with-no-regression acceptance claim is not yet proven.

## 5. Method

Fresh commands in this round: `npm run build`, `typecheck:ts7`,
`typecheck:electron`, `test:lib`, `test:scripts`, `test:crash`,
`test:capture`, `test:capture:gdm`, `test:capture:native`,
`test:stealth:mac`, `node --test DisplayChangeRecovery`. Documented numbers come
from the two audit files named above, which were produced on this same checkout
before this round. No provider call was made.
