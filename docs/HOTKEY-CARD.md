# Hotkey card (defaults)

All shortcuts are rebindable in **Settings → Keybinds**. `Ctrl` below means
**⌘ on macOS**. Defaults are read from `electron/services/KeybindManager.ts`
(`DEFAULT_KEYBINDS`), not from marketing copy.

## The four you actually need

| Action | macOS | Windows/Linux | What it does |
| --- | --- | --- | --- |
| Capture screen & ask AI | **⌘ + Shift + Enter** | **Ctrl + Shift + Enter** | One press: screenshot → answer in the overlay |
| Take screenshot | **⌘ + H** | **Ctrl + H** | Capture and attach; ask later |
| Process screenshots | **⌘ + Enter** | **Ctrl + Enter** | Send the attached capture(s) for an answer |
| Hide / show overlay | **⌘ + B** | **Ctrl + B** | Panic-hide without losing the answer |

## Capture

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| Selective screenshot (drag a region) | ⌘ + Shift + H | Ctrl + Shift + H |
| Capture page / screen (browser) | ⌘ + Y | Ctrl + Y |
| Toggle mouse passthrough | ⌘ + Shift + B | Ctrl + Shift + B |
| Reset / cancel | ⌘ + R (in-app) | Ctrl + R (in-app) |

## Answers and chat

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| What to answer | ⌘ + 1 | Ctrl + 1 |
| Clarify | ⌘ + 2 | Ctrl + 2 |
| Recap / brainstorm | ⌘ + 3 | Ctrl + 3 |
| Follow up | ⌘ + 4 | Ctrl + 4 |
| Speak | ⌘ + 5 | Ctrl + 5 |
| Get code hint | ⌘ + 6 | Ctrl + 6 |
| Brainstorm approaches | ⌘ + 7 | Ctrl + 7 |
| Use suggestion | ⌘ + 8 | Ctrl + 8 |
| Toggle stealth typing | ⌘ + Shift + Space | Ctrl + Shift + Space |

## Move and scroll (no focus needed)

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| Move overlay up/down/left/right | ⌘ + Shift + ↑/↓/←/→ | Ctrl + Shift + ↑/↓/←/→ |
| Scroll up / down | ⌘ + ↑ / ⌘ + ↓ | Ctrl + ↑ / Ctrl + ↓ |
| Scroll code block left / right | ⌘ + Alt + ← / → | Ctrl + Alt + ← / → |

## Optional

| Action | macOS | Windows/Linux |
| --- | --- | --- |
| Dictate to clipboard (when enabled) | ⌘ + Shift + D | Ctrl + Shift + D |

Notes:
- `⌘ + Space` is deliberately not used (Spotlight); `⌘ + Shift + Space` is.
- A shortcut that collides with the OS or another app is reported in
  Settings → Keybinds and can be re-recorded.
- Every shortcut above is a *global* shortcut except Reset/Cancel, so it works
  while Zoom/Meet/a browser has focus.
