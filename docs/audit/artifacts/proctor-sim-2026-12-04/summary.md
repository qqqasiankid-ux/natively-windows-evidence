# proctor-sim run — 2026-12-04T20:48:42.375Z

Host: darwin 27.2.0 arm64, Electron 43.9.0.
Target: the real app (pid 91100), overlay shown/hidden 30 times, 1200ms settle.
Method: paint the real overlay solid magenta through a dev-only file actuator, then count magenta pixels inside the overlay's CGWindowList rectangle in each capture. A hidden capture must show the background, not the overlay. No app counters.

## Pixel fraction (overlay rectangle; 0% = hidden from that stack)

| stack | shown mean | shown median | shown max | hidden mean | n |
| --- | --- | --- | --- | --- | --- |
| screencapture | 0.00% | 0.00% | 0.00% | 0.00% | 30 |
| sck | 0.00% | 0.00% | 0.00% | 0.00% | 30 |
| sckStream | 0.00% | 0.00% | 0.00% | 0.00% | 30 |
| ffmpeg | 99.85% | 99.85% | 99.85% | 0.00% | 30 |
| desktopCapturer | 0.00% | 0.00% | 0.00% | 0.00% | 30 |
| getDisplayMedia | 0.00% | 0.00% | 0.00% | 0.00% | 30 |

Probe control (fraction of the magenta probe window visible per stack, run 1): screencapture=8.50%, sck=8.50%, sckStream=8.50%, ffmpeg=8.50%, desktopCapturer=8.50%, getDisplayMedia=8.50%.

## Claims

- Visible to eye: **PASS (instrumented)** — CGWindowList reports the overlay onscreen with alpha 1 at layer >= 3 while it is shown; a camera photograph was not taken, so this is instrumented, not photographed.
- Hidden from capture: **FAIL** — stacks over 2%: ffmpeg
- Hidden from window/process scan: **FAIL** — CGWindowList titles/owners + ps tree + executable path; WDA/sharingType never hide processes

## Scan detail

- Window titles: "corespeechd"
- Window owner names: Electron
- Process executable: `/Users/quanlovesu/Desktop/natively-cluely-ai-assistant-main/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`
- Process tree: 10 process(es); identifiable as Vexl/Natively: true
- ScreenCaptureKit window list: 21 windows; overlay PID listed: true

Raw evidence: `summary.json`, `images/`, `app.log`.
