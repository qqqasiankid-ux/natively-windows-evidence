# Hardening patch series

Generated with `git format-patch --no-signature 36b1680..HEAD`, in application
order (`0001` → the last file). `INDEX.txt` is the one-line subject for each
patch.

- **Baseline:** `36b1680` (2026-12-03 10:43 −0500)
- **Series HEAD at generation:** `cda5341` (2026-12-04) plus the evidence commit
  `Harden release evidence…`
- **Size:** 130 patches, 338 files, +15,162 / −2,190 (see
  `../../docs/audit/2026-12-04-diffstat.txt`)
- The series documents the tree *before* this directory was committed; the
  patch files themselves are not part of the series.

## Verified

Applied all 130 patches to a clean `36b1680` worktree with
`git am --3way`: exit 0, and the resulting tree hash
(`4fbebe0501cedd94ee400c9dbadc3f13b9283547`) is **bit-identical** to commit
`986e774` (the evidence commit). The series is not just generated; it applies.

## Apply

```bash
git switch -c hardening <clean baseline>
git am --3way patches/upstream/*.patch
```

Use `--3way` (the patches carry blob ids). On conflict, resolve only the current
patch, `git add` it, then `git am --continue`. `git am --abort` returns to the
pre-apply state.

## What is in it (phases, not exact boundaries)

1. `0001–00xx` — privacy: telemetry sinks removed, retries/timeouts, Electron
   bump, frame data held in memory, secret scrubbing.
2. `00xx–00xx` — token/latency: frame-change gate, output ceilings, image
   profiles, static-screen gate, prompt-cache fixes.
3. `00xx–00xx` — capture/stealth: content-protection inventory, Win32
   affinity/toolwindow harness, macOS accessory policy, window-title
   sanitization, display-change recovery.
4. `00xx–00xx` — reliability/CI: crash answer restore, screenshot retries,
   CI matrix, preflight, packaging identity, release gates.
5. `012x–0130` — release evidence: brand build check, verify:release, the
   STEP 0 inventory, measured stealth matrix, native-recorder harness, install
   and hotkey docs.

## After applying

```bash
npm ci
npm run verify:release
```

`verify:release` includes the live macOS capture/stealth checks; they skip when
the runner has no Screen Recording permission, so CI stays green. The
`test:capture:native` check is intentionally **not** in `verify:release` — on
macOS 15+ it fails by design (ScreenCaptureKit sees the protected window).

## Caveats

- The local snapshot does not track every upstream file (`CLAUDE.md`,
  `benchmarks/*`, the `premium` submodule pointer). Applying this series to
  upstream leaves those files in place; it does not delete them.
- Brand-sensitive patches (`vite.config.mts`, README, dialogs) are the most
  likely conflicts against a newer upstream.
- Squashed convenience patch (not committed, ~4.5 MB):

  ```bash
  git diff 36b1680..HEAD > /tmp/hardening-squashed.patch
  git apply --3way /tmp/hardening-squashed.patch
  ```
