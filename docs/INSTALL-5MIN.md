# Five-minute install (Vexl 3.2.1)

For end users. Build-from-source is in `README.md`; this page is only the
shortest verified path to a working hotkey → screenshot → answer loop.

## 1. Install (2 min)

**macOS** (Apple Silicon or Intel)
1. Download the `.dmg` from the latest release.
2. Open it and drag **Vexl** to *Applications*.
3. If macOS says "unidentified developer": right-click the app → **Open** → **Open**.
4. If it says "app is damaged": `xattr -cr /Applications/Vexl.app` in Terminal, then open it.
5. Homebrew alternative: `brew install --cask Natively-AI-assistant/tap/natively`.

**Windows 10/11**
1. Download the `Setup.exe` from the latest release.
2. Run it. If SmartScreen appears: **More info** → **Run anyway** (the build may be unsigned).
3. The portable `.exe` works without installing.

The on-disk process name is intentionally `corespeechd` (macOS) / `audiodg`
(Windows) and the bundle id is `ai.vexl.assistant`. That is the stealth
identity, not a corrupted install.

## 2. First run: pick AI (2 min)

You have two paths; either one finishes onboarding.

- **No keys:** a 30-minute free trial starts on its own (managed AI + transcription). Nothing to paste.
- **Bring your own key:** on the welcome screen choose **Use my own API keys**, or open **Settings → AI Providers**, pick a provider, paste the key, and press **Save**. Saving validates the key with a live check and shows the result — a bad key is refused there, not on your first answer. A local model (Ollama / LM Studio) needs no key.

Optional: **Settings → Plans & Billing** to paste a Vexl plan key.

## 3. Permissions (30 sec)

macOS, first capture:
- **Screen Recording** — required for every screenshot. System Settings → Privacy & Security → Screen Recording → enable Vexl, then relaunch.
- **Microphone** — only if you use live transcription/meetings.
- **Accessibility** — only for stealth typing (typing into the overlay while the call keeps focus).

Windows: allow microphone access when asked. Screen capture needs no prompt.

The app also runs `npm run preflight`-equivalent checks at install time and
shows the exact OS remediation if something is missing.

## 4. Prove it works (30 sec)

1. Put any app with text on screen (a browser page or an editor).
2. Press **Ctrl/⌘ + H** — the screen should be captured and the overlay should show the image.
3. Press **Ctrl/⌘ + Shift + Enter** — the one-motion "capture and ask" path; an answer should stream into the overlay.
4. Press **Ctrl/⌘ + B** — hide/show the overlay.

If the answer is blank, see §6.

## 5. Go stealth (optional, 30 sec)

1. Open **Settings → General** and turn on **Undetectable**.
2. The Dock/taskbar tile and the window title become `corespeechd` / `audiodg`; the overlay stays click-through-able.
3. Hotkeys still work while another app has focus.

Do not assume this hides the window from *every* recorder. On macOS 15+,
ScreenCaptureKit/OBS-class recorders can still capture it. See
`docs/audit/2026-12-04-stealth-matrix.md`.

## 6. If something is wrong

| Symptom | Fix |
| --- | --- |
| Black / empty screenshot | Wake the display, then re-grant Screen Recording and relaunch. |
| "API key invalid" on save | The key is checked live; re-copy it (no trailing space), or use the free trial. |
| No answer, no error | Check network, then Settings → AI Providers → provider status; a failing provider fails over. |
| Hotkey does nothing | Another app owns it. Settings → Keybinds → re-record the shortcut. |
| Overlay invisible in OBS/Zoom share (macOS) | Expected on ScreenCaptureKit recorders; use a second device. |

## 7. Uninstall

macOS: quit, drag **Vexl** to Trash; remove `~/Library/Application Support/Natively`
(settings + local data) and the Keychain item `natively` if you want keys gone.
Windows: Settings → Apps → Uninstall; local data lives in `%APPDATA%\Natively`.
