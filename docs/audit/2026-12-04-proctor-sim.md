# proctor-sim — external stealth evidence (2026-12-04)

This pass built the external observer the objective asked for and ran it on the
real app. It is a measurement, not a promise: one stack still records the
overlay, and the process is enumerable by design.

## 1. What was built

| Piece | File | State |
| --- | --- | --- |
| External orchestrator (macOS) | `tools/proctor-sim/run.mjs` | Run 30/30, artifacts below |
| Window/SCK observer | `tools/proctor-sim/mac/observer.swift` | Compiled and run (CGWindowList, SCShareableContent, SCScreenshotManager, SCStream) |
| Chromium capture probe | `tools/proctor-sim/probe/electron-probe.mjs` | `desktopCapturer` + `getDisplayMedia`, separate Electron process |
| Windows observer | `tools/proctor-sim/win/ProctorSim.csproj` | `dotnet build` **succeeded** on .NET 8.0.428 (compile only; no Windows host to run) |
| Dev actuator | `electron/utils/proctorSimControl.ts` + `main.ts` hook | File-driven show/hide/mark, gated on `!app.isPackaged` and `NATIVELY_PROCTOR_SIM_CTL` |
| One command | `npm run proctor:sim -- --runs=30` | Writes `summary.json`, `summary.md`, `images/`, `app.log` |

The actuator exists because `--remote-debugging-port` and `--inspect` both hang
this app's startup (the main-process event loop stays alive but `whenReady`
never resolves), and `osascript` keystrokes are blocked by Accessibility. The
sim controls the real app from outside through a file, then measures the real
window.

## 2. Raw result (30 runs, real app, macOS 27.2.0 arm64)

Artifacts: `docs/audit/artifacts/proctor-sim-2026-12-04/`.

```
screencapture   shown 0.00%   hidden 0.00%    (30/30)
sck (still)     shown 0.00%   hidden 0.00%    (30/30)
sckStream       shown 0.00%   hidden 0.00%    (30/30)
ffmpeg          shown 99.85%  hidden 0.00%    (30/30)
desktopCapturer shown 0.00%   hidden 0.00%    (30/30)
getDisplayMedia shown 0.00%   hidden 0.00%    (30/30)
```

- The magenta probe control was visible at **8.50%** to every stack in the same
  captures. No stack was blind; no stack failed to run.
- The overlay was the real `BrowserWindow` of the app (732×314pt at 390,116),
  painted magenta through a fixed DOM node, not a harness look-alike. The app
  was the dev build (Electron 43.9.0, core-smoke bundle), not the packaged DMG;
  capture goes through the same Chromium/Electron stack, while the packaged
  identity (`Vexl.app`, `ai.vexl.assistant`) is stricter for the scan claim.
- Window titles were all `corespeechd`; `CGWindowList` saw the window while
  shown; `SCShareableContent` also listed it by that alias while shown
  (`overlayListed:true`), yet the SCK captures contained 0.00% of it. The
  process tree still exposed the executable path. Scanning with the overlay up
  is the proctor-realistic state; the window is enumerable, its pixels are not.

The older in-process harnesses agree on direction, with the caveat that they
count a tint rather than an exact magenta mark:

```
test:capture         PASS  protected=0.0%  control=99.4%
test:capture:gdm     FAIL  protected=0.20% control=2.65% (threshold 0.1%; tint noise)
test:capture:native  FAIL  ffmpeg=99.4% screencapture=0.0% (the finding)
test:stealth:mac     PASS  accessory, titles "corespeechd"
```

## 3. What the numbers mean

| Claim | Verdict | Why |
| --- | --- | --- |
| Visible to eye | PASS (instrumented) | onscreen layer-3 window, alpha 1, rendered content; no camera photo |
| Hidden from capture | **FAIL** | AVFoundation/ffmpeg records 99.85%; every other measured stack hides it |
| Hidden from window scan (titles/class) | PASS | all titles `corespeechd` |
| Hidden from process scan | **FAIL** | `ps`/`LSApplicationInfo`/`codesign` expose the path, bundle and signer |

This corrects the previous matrix: ScreenCaptureKit (still and stream) hides
the protected window on this macOS version. AVFoundation's legacy
`Capture screen` input does not. OBS Display Capture uses SCK on macOS 15+, so
it is expected to hide it; direct OBS is still UNVERIFIED.

## 4. Windows half

`tools/proctor-sim/win` builds with:

```
dotnet build tools/proctor-sim/win
Build succeeded. 0 Warning(s) 0 Error(s)
```

It dumps HWND tree + title/class/ex-styles/rect, `GetWindowDisplayAffinity`,
DWM cloaked/extended bounds; WMI process tree with command lines; Authenticode
status; loaded modules. Captures: BitBlt, PrintWindow, DXGI Desktop
Duplication, Windows.Graphics.Capture. `tools/proctor-sim/run-win.mjs` (one
command: `npm run proctor:sim:win -- --runs=30`) adds `desktopCapturer`,
`getDisplayMedia`, the magenta mark, hidden captures and 30-run stats, using
the same dev actuator. A real Windows-runner test
(`scripts/__tests__/proctorSimWindows.test.mjs`) creates a protected/control
window pair, asserts WDA/toolwindow/no-activate, and counts BitBlt/DXGI/WGC/
PrintWindow pixels; it is skipped on macOS. Runtime is **UNVERIFIED** for all
of it — this host is macOS, and the upstream draft PR that would run the test
is stuck at GitHub's first-time-contributor `action_required` gate
(`docs/audit/2026-12-04-windows-ci-attempt.md`); `--dry-run` checks paths only. The pass criteria and the
required 30-run protocol are in `docs/audit/2026-12-04-ud-claims.md` and
`tools/proctor-sim/win/README.md`.

## 5. Smallest Windows change in this pass

One product change was justified by the ranked vectors: the Windows
assessment-refusal retry spawned `powershell.exe -EncodedCommand` + `Add-Type`
while the app was in exam mode. Exam mode already stops the input hook; a shell
child is the remaining obvious child-process signal.

```diff
           answer
           && validatedImagePaths?.length
           && process.env.NATIVELY_ASSESSMENT_RETRY !== 'off'
+          // Exam mode: the Windows crop spawns powershell.exe ...
+          && !appState.getExamMode()
         ) {
```

Nothing else was changed: WDA, `WS_EX_TOOLWINDOW`, `WS_EX_NOACTIVATE`, the
title guard and the 500ms protection re-assert were already present and were
verified by reading the code, not re-implemented. No kernel driver, no new
masquerade.

Latency/CPU delta: the crop path only runs after a model refusal, and the
change skips it entirely in exam mode. The sim itself does not run in the app;
the app's steady-state cost is unchanged. A formal p50/p95 delta is
**UNVERIFIED** (the path needs a provider key and a refusal).

## 6. Acceptance checklist

| Objective item | State |
| --- | --- |
| Three claims with pass/fail per OS | `docs/audit/2026-12-04-ud-claims.md` |
| External sim dumps HWND/CGWindow tree, affinity, DWM, process tree, signature, modules | macOS run; Windows source builds, unrun |
| Capture through every listed stack | macOS 6 stacks (5 hide, ffmpeg leaks); Windows 4 APIs + OBS source, unrun |
| 30 runs, pixel-fraction stats, no app counters | 30/30, `summary.json` |
| Rank vectors by probability × impact, mark unfixable | `docs/audit/2026-12-04-detection-vectors.md` |
| Smallest Windows changes | exam-mode PowerShell crop skip |
| Before/after diff, dumps, latency/CPU | diff above; dumps in summary; latency **UNVERIFIED** |
| One command regenerates artifacts | macOS: `npm run proctor:sim -- --runs=30` (run); Windows: `npm run proctor:sim:win -- --runs=30` (source, unrun) |
| OnVue system test video/screenshots | **UNVERIFIED** — no Windows host, no OnVue licence |
| OBS direct capture | **UNVERIFIED** — OBS not installed; SCK stream measured |
| Second engineer replay | **UNVERIFIED** — no second host |

## 7. Commands

```
npm run proctor:sim -- --runs=30
node tools/proctor-sim/run.mjs --runs=3 --out=docs/audit/artifacts/proctor-sim-smoke
dotnet build tools/proctor-sim/win
cat docs/audit/artifacts/proctor-sim-2026-12-04/summary.md
```
