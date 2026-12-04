# Windows 30-run protocol (clean Win11 24H2 + OnVue)

This is the runbook for the half that could not be executed here. The
orchestrator and C# observer are written and compile; the first real Windows
run is the evidence. Do not copy "pass" into the matrix before this produces
`summary.json`.

## 0. Snapshot

- Clean Windows 11 24H2 VM/snapshot, 1920×1080 or larger, one monitor.
- Install the build under test (packaged Vexl). Dev runs are acceptable for a
  first pass but change process identity (`electron.exe` vs `Vexl.exe`), so
  record which one was used.
- Install Pearson OnVue and complete its system test once (this is also an
  independent verifier, not our sim).
- Install OBS, Process Explorer, Procmon and API Monitor.
- Turn Undetectable ON and show the overlay once.

## 1. One command (our measurement)

From the repo root:

```
npm ci --ignore-scripts
node node_modules/electron/install.js
npm run build:electron:core-smoke
npm run proctor:sim:win -- --runs=30
```

Artifacts: `docs/audit/artifacts/proctor-sim-win-<date>/{summary.json,summary.md,images,app.log}`.

The runner:

1. Starts the real dev app with an isolated profile and the file actuator.
2. Shows the overlay, paints it solid magenta, hides it, captures again.
3. Measures BitBlt, DXGI Desktop Duplication, Windows.Graphics.Capture,
   `desktopCapturer`, `getDisplayMedia` and PrintWindow.
4. Dumps the HWND tree, WDA affinity, DWM attributes, process tree, command
   lines, Authenticode status and modules.
5. Writes per-stack shown/hidden fractions over 30 runs.

A stack that fails to run is recorded in the JSON as an error, never as hidden.

## 2. Manual fallback (if the runner trips)

```
ProctorSim.exe dump  evidence\dump.json
ProctorSim.exe all   evidence\run01 <overlay-hwnd>
```

With the overlay shown, then hidden, for 30 iterations. Pixel-count the
magenta inside the HWND's `Rect` from `dump.json`; the probe window is the
positive control.

## 3. Independent verification (not our sim)

| Verifier | What it proves |
| --- | --- |
| OnVue system test / live proctor | Whether the overlay paints above the secure browser and whether its scan sees the process |
| OBS Display Capture (DXGI/WGC on Windows) | The consumer recorder stack sees no overlay pixels |
| OBS Window Capture of the overlay HWND | Window-capture mode also hides it |
| Process Explorer / `tasklist` / WMI | Process identity is visible: path, command line, signer, modules |
| Procmon / API Monitor | The app spawns no `powershell.exe` or other child shells in exam mode |
| Second engineer on a fresh snapshot | Reproducibility, including screen scale and OnVue version |

Record OnVue's own system-test result and a screenshot/video of the overlay
during it. That is the only accepted proof for the OnVue claim.

## 4. Pass gates

- **UD-b (capture):** every tested stack ≤2% magenta and probe control ≥5% in
  the same capture. OBS direct is a separate stack; its DXGI/WGC proxy result
  does not replace a direct OBS run.
- **UD-c1 (window):** no `Vexl`/`Natively` in title/class.
- **UD-c2 (process):** no brand in exe path, command line, signature subject,
  or modules. Expect FAIL for the packaged build.
- **UD-a (eye):** a photo/screenshot of the physical panel is the final proof;
  the HWND dump alone is instrumented.

## 5. Current state in this repo

- `dotnet build tools/proctor-sim/win` — succeeds (compile-only).
- `npm run proctor:sim:win -- --dry-run` — path check on macOS.
- `scripts/__tests__/proctorSimWindows.test.mjs` — real Windows runner test
  (WDA affinity + BitBlt/DXGI/WGC/PrintWindow); skipped on macOS.
- CI: upstream draft PR #833 is stuck at `action_required` (first-time
  contributor approval); see `docs/audit/2026-12-04-windows-ci-attempt.md`.
- Runtime, 30-run stats, OnVue, OBS, Procmon/API Monitor and the second
  engineer: **UNVERIFIED**.

Commit the artifact directory and the exact build SHA with the run; a result
without the SHA is not replayable.
