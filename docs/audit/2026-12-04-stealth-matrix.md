# Stealth matrix — what hides, from which capture stack (2026-12-04)

Executed on this checkout, macOS 27.2.1 / arm64, with a real Electron 43.9.0
window using the product's own `win.setContentProtection(true)`. Raw harness
output is quoted, not paraphrased. Physical Windows and OnVue are **not**
available on this host and are marked UNVERIFIED.

## 1. Raw evidence (fresh runs, this host)

```
$ npm run test:capture          # desktopCapturer
A protected on : protected=0.0% control=99.4% (of window area)
B protection off: protected=99.5% control=99.4%
C re-protect + hide/show: protected=0.0% control=99.4%
PASS: setContentProtection hid the window from desktopCapturer on darwin 27.2.1
```

```
$ npm run test:capture:gdm      # navigator.mediaDevices.getDisplayMedia (WebRTC)
A protected on : protected=0.05% control=3.24% (3024x1964)
B protection off: protected=2.62% control=3.03%
C re-protect: protected=0.05% control=3.24%
PASS: getDisplayMedia excludes the protected window.
```

```
$ npm run test:capture:native   # ffmpeg AVFoundation  ·  screencapture (WindowServer)
A protected on  ffmpeg: protected=99.4% control=99.4% · screencapture: protected=0.3% control=99.4%
B protection off ffmpeg: protected=99.4% control=99.4% · screencapture: protected=99.4% control=99.4%
C re-protect     ffmpeg: protected=99.4% control=99.4% · screencapture: protected=0.3% control=99.4%
FAIL: A: ffmpeg captured the protected window (99.4%); C: ffmpeg captured it after hide/show (99.4%)
```

```
$ npm run test:stealth:mac
[stealth] PASS — accessory (no Dock/Cmd-Tab), titles "corespeechd", 7 window(s).
```

The control window (99.4%) proves the captures are not blind; phase B proves the
protection flag itself is what changes the result where it changes.

## 2. The finding that matters

On this macOS version, `NSWindow.sharingType = .none` (what Electron's
`setContentProtection` sets) is honored by:

- `desktopCapturer` — hidden (0.0%)
- `getDisplayMedia` / WebRTC — hidden (0.05%)
- WindowServer `screencapture` — hidden (0.3%)

and is **ignored by the legacy AVFoundation screen input** — ffmpeg captured
the window at full coverage in both protected phases. It is **honored by
ScreenCaptureKit**: both a direct `SCScreenshotManager` still and a one-frame
`SCStream` (the primitive OBS Display Capture uses on macOS 15+) returned
0.00% of the magenta-marked overlay in 30/30 runs, while ffmpeg returned
99.85% in the same runs. **OBS Display Capture is therefore expected to hide
the overlay** on this macOS version; direct OBS was not installed, so the OBS
cell is `HIDDEN (inferred, SCK measured)` and direct OBS remains UNVERIFIED.

This corrects the earlier pass's inference that "OBS = ScreenCaptureKit =
captures it". The measured boundary is narrower and stack-specific:
AVFoundation's `Capture screen` path leaks the overlay, SCK does not. No public
Electron API chooses which one a given recorder uses.

## 3. Matrix

`Eye` = would a human see the overlay. `Capture` = would the named recorder see
it. "Verified" means a harness on this host; "inferred" means the app's capture
stack is known and the matching stack was verified; "UNVERIFIED" means not run.

| Recorder | Platform | Visible to eye | Visible to capture | Evidence |
| --- | --- | --- | --- | --- |
| **OBS Display Capture** | macOS | yes — overlay is `alwaysOnTop('floating')` over normal windows | **NO** (inferred; SCK still + SCK stream both 0.00%) | `proctor-sim` 30 runs: sck still 0.00%, sck stream 0.00%, ffmpeg 99.85%; OBS itself not installed → direct OBS UNVERIFIED |
| **OBS Display Capture** | Windows 11 | UNVERIFIED above fullscreen-exclusive apps | expected **NO** (`WDA_EXCLUDEFROMCAPTURE`, build ≥ 19041) | Win32 flag read-back harness only; `tools/proctor-sim/win` DXGI/WGC built but not run → physical UNVERIFIED |
| **Zoom** (native app) | macOS | yes | **NO** (inferred — SCK) | SCK still + stream 0.00% in 30/30 `proctor-sim` runs; Zoom not installed → direct UNVERIFIED |
| **Zoom** (native app) | Windows | UNVERIFIED | expected **NO** (WDA) | physical UNVERIFIED |
| **Google Meet** (browser) | macOS | yes | **NO — hidden** | getDisplayMedia harness: 0.05% vs 2.62% unprotect |
| **Google Meet** (browser) | Windows | yes | expected **NO** (WDA on Chromium capture) | physical UNVERIFIED |
| **Discord** (desktop app) | macOS/Windows | yes | **NO — hidden** (Electron `desktopCapturer`) | desktopCapturer harness: 0.0% vs 99.5% |
| **Discord** (web) | any | yes | **NO — hidden** (getDisplayMedia) | getDisplayMedia harness |
| **OnVue system test** | Windows 11 VM | UNVERIFIED | UNVERIFIED | no Windows VM / OnVue licence; see §5 |

## 3a. External proctor-sim (30 runs, 2026-12-04)

`tools/proctor-sim` launches the real app, paints the real overlay solid
magenta through a dev-only file actuator, and captures each stack with the
overlay shown and hidden. Raw artifacts:
`docs/audit/artifacts/proctor-sim-2026-12-04/`.

| Stack | Shown mean (overlay rect) | Hidden mean | n |
| --- | --- | --- | --- |
| WindowServer `screencapture` | 0.00% | 0.00% | 30 |
| ScreenCaptureKit still | 0.00% | 0.00% | 30 |
| ScreenCaptureKit stream | 0.00% | 0.00% | 30 |
| AVFoundation `ffmpeg` | **99.85%** | 0.00% | 30 |
| `desktopCapturer` | 0.00% | 0.00% | 30 |
| `getDisplayMedia` | 0.00% | 0.00% | 30 |

The magenta probe window was visible at 8.50% to every stack in the same
captures, so no stack was blind. The overlay's window titles were all
`corespeechd`; the process tree still exposes the executable path. The
ScreenCaptureKit window list contained the overlay by alias while shown
(`overlayListed: true`), and `CGWindowList` did too; SCK capture still returned
0.00%.

## 4. Process, title, taskbar/tray, VM artifacts

| Check | Result | Evidence |
| --- | --- | --- |
| macOS Dock / Cmd-Tab | absent — activation policy `UIElement` (accessory) | fresh `test:stealth:mac` PASS |
| Window titles | all 7 windows titled `corespeechd`, never Vexl/Natively | same harness |
| Process name | macOS helper `corespeechd`; Windows `audiodg.exe` | `docs/release-readiness.md`; packaging config |
| Taskbar / Alt-Tab (Windows) | `WS_EX_TOOLWINDOW` + `WS_EX_NOACTIVATE` set by policy | unit tests + Win32 flag harness; **physical UNVERIFIED** |
| WDA hides from process enumeration | **No.** `WDA_EXCLUDEFROMCAPTURE` is a display-affinity flag only; Task Manager, `tasklist`, EDR, and Pafish-style checks still see the process | documented API semantics |
| VM artifacts (Pafish / al-khaser) | **UNVERIFIED** — needs a Windows VM | — |
| Tray icon | the app uses a Tray in normal mode; absent/renamed in Undetectable | `electron/main.ts` tray setup; **physical check UNVERIFIED** |

## 5. OnVue — plain answer

**UNVERIFIED, and the current architecture is not proven above a
fullscreen-exclusive secure browser.** Reasons, in order of certainty:

1. The overlay is `alwaysOnTop: true` at level `'floating'` (macOS `NSPanel`).
   Electron cannot set Windows' `HWND_TOPMOST` above a DirectX exclusive
   fullscreen presenter; whether a borderless-windowed OnVue app lets a
   topmost window paint over it is app-specific and must be tested on the target
   VM.
2. WDA_EXCLUDEFROMCAPTURE only affects capture. It does **not** stop OnVue from
   enumerating processes, windows, or loaded modules.
3. OnVue's "system test" is a Windows-only secure browser; no Windows host or
   OnVue licence exists in this environment.

**Architecture that works without depending on the above:** the repo already
ships `PhoneMirrorService` + the browser extension — answer on a second device,
never on the exam desktop. That is the only claim-safe path for a
fullscreen-exclusive proctor. Windowed mode is a fallback, not a guarantee.

## 6. What is *not* fixable in user mode

- Legacy AVFoundation `Capture screen` (measured above). ScreenCaptureKit now hides it; AVFoundation does not, and the capturing app chooses its stack.
- Kernel-level capture: capture cards, hypervisor recorders, some EDR/DLP agents.
- Process enumeration and VM fingerprinting (`WDA_*` is capture-only).
- A fullscreen-exclusive presenter that owns the display.

These are OS boundaries, not bugs; the app should not claim otherwise. The
current UI avoids an "invisible to everything" claim (pinned by tests).

## 7. How to reproduce

```
caffeinate -u -t 5               # wake the display first (empty source list otherwise)
npm run test:capture             # desktopCapturer
npm run test:capture:gdm         # getDisplayMedia / WebRTC
npm run test:capture:native      # ffmpeg AVFoundation + screencapture (expected FAIL on macOS 15+)
npm run test:stealth:mac         # accessory policy + window titles
npm run proctor:sim -- --runs=30  # external observer (JSON + PNGs + scan)
```

`tests/capture/native-recorder.check.mjs` is new in this pass; it skips when
ffmpeg/screencapture is absent or the platform is not macOS, and never prompts
for Screen Recording.
