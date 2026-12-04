# Upstream, forks, and the patch series

This checkout is **not a fork of upstream history** — it is a snapshot whose
history was rewritten by the audit tooling (209 commits, author `Audit Bot`).
That fact drives everything below; pretending otherwise is how a fork gets
stranded.

## 1. What is configured

| Remote | URL | State |
| --- | --- | --- |
| `upstream` | `https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant.git` | added 2026-12-04; `upstream/main` fetched |
| `origin` | — | **none** (this snapshot was not cloned from GitHub) |

Upstream HEAD at the time of writing: `e2da9abe` (2026-12-04 23:52 +0530).
Local HEAD: `cda5341` (2026-12-04 09:06 −0500).

## 2. Why a normal merge is not possible

- `git merge-base HEAD upstream/main` returns **nothing**, even after deepening
  upstream history by 500 commits. The histories are unrelated.
- Comparing trees, upstream → local reports **1,683 files, +26,426 / −414,301
  lines**. Almost all of that is *not* code drift: this snapshot's commit does
  not track files that upstream tracks (e.g. `CLAUDE.md`, `benchmarks/*`, the
  `premium` submodule pointer), while the working tree still contains them
  because they are gitignored here. A naive `git diff upstream/main` would
  "delete" 960 files that are actually present on disk.

Therefore the portable unit is a **patch series against a named local baseline**,
not a branch merge.

## 3. The series

- Baseline: `36b1680` (2026-12-03 10:43 −0500), the tree before the hardening
  pass.
- Series: `patches/upstream/` — `git format-patch --no-signature` output for
  `36b1680..HEAD`, plus its own `README.md` with the index and apply commands.
- Diff summary: `docs/audit/2026-12-04-diffstat.txt` (full `git diff --stat`,
  generated at the evidence commit `986e774`, before the series directory was
  itself committed: 338 files, +15,162/−2,190).

To regenerate after adding commits:

```bash
rm -rf patches/upstream && mkdir -p patches/upstream
git format-patch --no-signature -o patches/upstream 36b1680..HEAD
git diff --stat 36b1680..HEAD > docs/audit/2026-12-04-diffstat.txt
```

## 4. Fork update procedure (the exact steps)

A fork that wants these changes on top of current upstream:

```bash
git remote add upstream https://github.com/Natively-AI-assistant/natively-cluely-ai-assistant.git
git fetch upstream
git switch -c hardening upstream/main

# Apply the series in order. --3way lets git use the blob ids recorded in the
# patches, which is what makes a series survive upstream moving.
git am --3way patches/upstream/*.patch

# If a patch conflicts, resolve only that patch, then:
git am --continue
```

Then:

```bash
npm ci
npm run verify:release
```

Expect conflicts in files upstream also edits frequently: `README.md`,
`electron/main.ts`, `electron/LLMHelper.ts`, `vite.config.mts`, `package.json`.
Resolve by keeping upstream's new code and re-applying the intent of the patch
(brand rewrite, token ceiling, capture gate, etc.). Do **not** copy the local
`docs/` bulk or the ignored benchmark tree — the patches do not add them.

### Rebasing this snapshot's main (maintainers only)

Because there is no merge base, rebase by replaying onto upstream:

```bash
git rebase --onto upstream/main 36b1680 main
```

That replays the 129+ local commits with their original identities. It will
conflict; the patch series in `patches/upstream/` is the conflict-resolution
reference. After it is green, delete the old baseline assumption and record the
new upstream HEAD in this file.

## 5. Fork-safety rules kept by this work

- Every change lands through the secret-free `.github/workflows/ci.yml` matrix
  (`macos-latest`, `windows-latest`, `windows-2022`); no workflow requires the
  private `premium` submodule or any repository secret.
- `premium` stays a submodule pointer; core code compiles without it (`tsc`
  tolerates exactly the two known `TS2307` errors in CI).
- The new capture harness (`tests/capture/native-recorder.check.mjs`) skips on
  non-macOS and when `ffmpeg`/`screencapture` are absent — a fork's CI is not
  broken by it.
- Docs added by this pass are explicitly re-included in `.gitignore`
  (`docs/INSTALL-5MIN.md`, `docs/HOTKEY-CARD.md`, `docs/UPSTREAM.md`,
  `docs/audit/**`) so they survive a fresh clone.

## 6. Known limitation

The series is 130 patches (≈4.4 MB) because the baseline is 129 commits of
audited work. If a fork only wants the current behavior, a single squashed
patch is easier:

```bash
git diff 36b1680..HEAD > patches/upstream-squashed.patch
git apply --3way patches/upstream-squashed.patch
```

The series is the auditable form; a squashed patch is the convenience form
(generate it locally, it is not committed):
`git diff 36b1680..HEAD > /tmp/hardening-squashed.patch`.
