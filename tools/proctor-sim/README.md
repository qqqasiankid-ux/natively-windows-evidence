# proctor-sim

An **external** stealth observer for the Vexl overlay. It never asks the app
what it thinks: it launches the real app, shows the real overlay through a
dev-only file actuator, and records what every capture stack and a proctor-side
window/process scan can see. Raw JSON + PNGs; no app counters.

## macOS (measured here)

```
npm run proctor:sim -- --runs=30
# artifacts: docs/audit/artifacts/proctor-sim-<date>/{summary.json,summary.md,images,app.log}
```

What it does per run:

1. Shows the real overlay (`NATIVELY_PROCTOR_SIM_CTL`, a file actuator compiled
   into dev builds only; packaged builds never import it).
2. Paints it solid magenta with a fixed DOM node through the same actuator, so
   "is this capture seeing the window?" is a color count, not a show/hide diff
   polluted by whatever is behind the transparent window.
3. Captures the primary display with every stack present on the host:
   `screencapture` (WindowServer), ScreenCaptureKit still, ScreenCaptureKit
   stream (the OBS Display Capture path), AVFoundation via ffmpeg,
   `desktopCapturer`, `getDisplayMedia`.
4. Captures again with the overlay hidden; both fractions are recorded.
5. Dumps `CGWindowList` + `SCShareableContent` windows, the process tree,
   executable path, signature and loaded modules.
6. A small visible magenta probe window is the "capture is not blind" control.

Why `--use-mock-keychain`: without it, a locked login keychain makes Electron's
`safeStorage` show a SecurityAgent dialog and the app never reaches `whenReady`.

## Windows

`tools/proctor-sim/win` is a C# tool (compiled here with
`dotnet build`; **not run**, because this host is macOS):

```
dotnet build tools/proctor-sim/win
tools/proctor-sim/win/bin/Debug/net8.0-windows10.0.19041.0/ProctorSim.exe dump  out.json
tools/proctor-sim/win/bin/Debug/net8.0-windows10.0.19041.0/ProctorSim.exe all   outdir [hwnd]
```

`npm run proctor:sim:win -- --runs=30` is the Windows orchestrator
(`tools/proctor-sim/run-win.mjs`), source-complete but **not run** here.

`dump` covers every HWND (top-level + children), title, class, ex-styles, rect,
`GetWindowDisplayAffinity`, DWM cloaked/extended-frame attributes, the process
tree with command lines, Authenticode status, and loaded modules.
`all` captures `bitblt`, `dxgi` (Desktop Duplication), `wgc`
(Windows.Graphics.Capture) and `printwindow` (given an HWND, or the largest
tool-window candidate). See `win/README.md`.

## Honesty rules

- A stack that did not run is `UNVERIFIED`, never "hidden".
- "Hidden from capture" is per stack. AVFoundation capturing the overlay is a
  FAIL for that stack even when five other stacks hide it.
- "Hidden from process/window scan" is separate: WDA/sharingType are capture
  flags; `tasklist`, `ps`, `EnumWindows` and EDR still see the process.
