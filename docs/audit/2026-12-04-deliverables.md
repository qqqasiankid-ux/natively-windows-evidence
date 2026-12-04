# Release deliverables — status board (2026-12-04)

One row per objective deliverable, with the exact artifact and its honest state.
"Green" means proven here; "blocked" means provably external; "partial" means the
artifact exists but the acceptance claim is not fully proven.

| # | Deliverable | Artifact | State |
| --- | --- | --- | --- |
| 1 | Baseline-vs-after table (size, RAM, latency, tokens, cost) | `docs/audit/2026-12-04-baseline-vs-after.md` | **Partial** — size/RAM/tokens/crash measured; hotkey→answer p50/p95 and cost **UNVERIFIED** (no provider credentials/dashboard) |
| 2 | `git diff --stat` + patch series | `docs/audit/2026-12-04-diffstat.txt`; `patches/upstream/` (130 patches + INDEX + README); `docs/UPSTREAM.md` | **Green** — 338 files, +15,162/−2,190 at the evidence commit; series is tracked **and verified**: `git am --3way` onto `36b1680` reproduces tree `4fbebe0`, bit-identical to `986e774` |
| 3 | Green CI on both OSes | `.github/workflows/ci.yml` (macos-latest, windows-latest, windows-2022) | **Blocked (external)** — see §1 |
| 4 | Stealth matrix with evidence | `docs/audit/2026-12-04-stealth-matrix.md`; `docs/audit/2026-12-04-ud-claims.md`; `docs/audit/2026-12-04-proctor-sim.md`; `tools/proctor-sim/` | **Green for the matrix** — 30/30 external runs: SCK/WindowServer/Chromium hide the overlay; AVFoundation captures it (99.85%). Windows/OnVue/OBS direct cells explicitly UNVERIFIED; process scan claim FAIL by design |
| 5 | Ranked remaining risks | `docs/audit/2026-12-04-remaining-risks.md` | **Green** |
| 6 | Five-minute install + hotkey card | `docs/INSTALL-5MIN.md`, `docs/HOTKEY-CARD.md` | **Green** |

## STEP 0–6 status

| Step | State |
| --- | --- |
| 0 — read before writing | **Green** — `docs/audit/2026-12-04-step0-inventory.md` (file paths, LOC, UNVERIFIED list) |
| 1 — baseline | **Partial** — all reproducible faults covered except fullscreen-exclusive; latency/cost unverified |
| 2 — stealth | **Green as a measurement, red as a claim** — macOS ScreenCaptureKit records the overlay; OnVue untestable here |
| 3 — token/latency | **Partial** — structural cuts shipped; −35% whole turn, −87–90% static; ≥50%-with-zero-regression not blind-judged; 768 px WebP q70 preset absent |
| 4 — reliability | **Mostly green** — crash restore 107–137 ms, display recovery 7/7, retries/timeouts/failover; no durable offline answer queue |
| 5 — forks/upstream | **Green** — `upstream` remote added, no-merge-base documented, series + apply procedure tracked |
| 6 — UX/BYOK/setup | **Green** — first-run BYOK path tested (`FirstRunByok2026_12_04`), install/hotkey docs, live key validation |

## 1. Why CI is blocked (exact)

```
$ gh auth status
github.com
  ✓ Logged in to github.com account qqqasiankid-ux (keyring)
  - Token scopes: 'gist', 'read:org', 'repo'
```

- There is **no `origin`** and no push target. A dry-run push to upstream proves it:
  `remote: Permission to Natively-AI-assistant/natively-cluely-ai-assistant.git
  denied to qqqasiankid-ux` / `403` (exit 128).
- GitHub refuses a push that creates/updates `.github/workflows/*` unless the
  token has the **`workflow`** scope, which this token lacks.
- No Windows host exists in this environment, so `windows-latest` / `windows-2022`
  cannot be emulated locally.
- The workflows themselves are committed and correct; they are secret-free for
  forks and tolerate the private `premium` submodule being absent (only the two
  known `TS2307` errors are allowed).

**To turn it green** (one of):

```bash
# maintainer with workflow scope
gh auth refresh -s workflow
git remote add origin <their-fork-or-repo>
git push -u origin main
```

or run the same jobs on any machine: `npm run typecheck:ts7 &&
npm run typecheck:electron && npm run test:scripts && npm run test:lib &&
npm run test:crash && npm run test:capture:win` (the Windows leg needs Windows).
The workflow run URL is the artifact; no local substitute is accepted as CI.

## 2. Commands that produced this board

```
npm run build                          # 13.20 s, exit 0
node node_modules/typescript7/lib/tsc.js -p tsconfig.json --noEmit   # 0
npm run typecheck:electron             # 0
npm run test:lib                       # 3,225 pass / 15 skip / 0 fail
npm run test:scripts                   # 407 pass / 2 skip / 0 fail
npm run test:crash                     # 109 / 137 / 107 ms, PASS
npm run test:capture                   # PASS (desktopCapturer)
npm run test:capture:gdm               # PASS (getDisplayMedia)
npm run test:capture:native            # FAIL by design (ffmpeg 99.4% vs screencapture 0.3%)
npm run test:stealth:mac               # PASS (accessory, sanitized titles)
node --test electron/utils/__tests__/DisplayChangeRecovery.test.mjs  # 7/7
npx eslint tests/capture/native-recorder.check.mjs                   # clean
```

## 3. What must happen next (ordered)

1. Provider key + dashboard → 20-question blind eval and cost per answer
   (closes deliverable 1's latency/cost columns and STEP 3's acceptance).
2. A Windows 11 VM → WDA + taskbar + installer + OnVue system test (closes the
   remaining stealth cells and physical Windows).
3. A `workflow`-scoped token or fork push → CI green on both OSes.
4. Decide the macOS SCK story in product copy (do not claim invisibility).
