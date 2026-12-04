# Detection vectors — probability × impact (2026-12-04)

Each row: how likely a proctor/recorder uses the vector (1–5) × how much it
costs if it fires (1–5). Evidence is measured here or named as UNVERIFIED.
"User mode" = can the app change it without a kernel driver / signed helper.

| # | Vector | P | I | Score | Evidence | Fixable in user mode | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Proctor enumerates processes/windows (`tasklist`, WMI, `EnumWindows`, `ps`, EDR) and sees Vexl | 5 | 5 | 25 | macOS c2 FAIL: exe path/bundle/signature; Windows expected FAIL | **No** — capture affinity is not process hiding | Documented; alias only helps c1 |
| 2 | OnVue secure browser runs fullscreen-exclusive / owns the display, so a topmost window never paints over it | 4 | 5 | 20 | Not measured; `alwaysOnTop('floating')` cannot beat a DirectX exclusive presenter | **No** (architectural) | UNVERIFIED; second-device path is the safe architecture |
| 3 | Windows build is unsigned / SmartScreen-flagged | 4 | 4 | 16 | `release-windows.yml` signing is secret-dependent; no signature measured | Yes (buy/configure a signing cert) | UNVERIFIED |
| 4 | Global low-level input hook (`WH_KEYBOARD_LL`, macOS `CGEventTap`) enumerable/sticky | 3 | 4 | 12 | macOS tap + Windows hook exist; exam mode stops the hook and disables its IPC | Yes | Code path verified; physical hook enumeration UNVERIFIED |
| 5 | AVFoundation `Capture screen` recorder (ffmpeg, some native recorders) records the overlay | 4 | 4 | 16 | 30/30 runs: 99.85% of the marked overlay rectangle | **No** — capturing app chooses its stack | Measured FAIL; product copy must not claim macOS invisibility |
| 6 | Masquerading helpers (`corespeechd`, `audiodg.exe`, `powershell -EncodedCommand`, `Add-Type`) are themselves EDR signals | 3 | 4 | 12 | names/shell paths in source and process tree | Yes, by removing the disguise; but disguise is the product feature | Open decision; sim has not proven masquerade beats a signed neutral identity |
| 7 | VM / hypervisor fingerprinting (Pafish, al-khaser, `cpuid`, timing) | 3 | 5 | 15 | none | **No** | UNVERIFIED |
| 8 | Off-screen crop helper spawns `powershell.exe` on Windows | 2 | 4 | 8 | `BrowserPageCrop` `-EncodedCommand` + `Add-Type`; runs only on an assessment-refusal retry | Yes | **Fixed for exam mode** in this pass (`!appState.getExamMode()`) |
| 9 | Window title / tray / taskbar leak | 2 | 3 | 6 | macOS titles `corespeechd` 30/30; tray hidden in Undetectable on both OSes | Yes | PASS on macOS; Windows UNVERIFIED |
| 10 | Old Windows 10 (<19041) silently turns WDA exclusion into a black box | 2 | 4 | 8 | `windowsCaptureMode.ts` version gate already returns `blacked_out` | Partly (warn/disable) | Code gate exists; physical UNVERIFIED |
| 11 | Proctor captures the screen through ScreenCaptureKit / OBS | 3 | 4 | 12 | 30/30 SCK still and SCK stream: 0.00% | No | **PASS (measured)**; direct OBS UNVERIFIED |
| 12 | Network/TLS inspection or proxy mismatch (BYOK traffic, stealth proxy) | 3 | 3 | 9 | proxy wiring exists; exam mode requires a stealth proxy | Partly (config) | UNVERIFIED live |
| 13 | Fullscreen capture of the whole display by a hypervisor/capture card | 2 | 5 | 10 | none | **No** | UNVERIFIED |

## Top three, in order

1. **Process/window identity (#1).** Highest probability and impact, and no
   user-mode fix. The honest response is product copy plus a second device; the
   disguise only moves c1.
2. **Fullscreen-exclusive OnVue (#2).** Highest uncertainty. Must be tested on
   a real Windows 11 + OnVue system test before any "works over OnVue" claim.
3. **AVFoundation capture on macOS (#5).** Measured, reproducible, and not
   fixable by the captured window. It invalidates a blanket macOS claim.

## What this pass changed to reduce the list

- Exam mode now skips the Windows `powershell.exe` crop retry (#8).
- Verified the exam-mode hook stop path (already present) and the WDA/ex-style
  policy code (already present); no new kernel/driver work.
- Corrected the matrix: ScreenCaptureKit hides the overlay; AVFoundation does
  not (#11 vs #5). This removes a false "OBS records it" claim and adds a true
  "AVFoundation records it" one.
