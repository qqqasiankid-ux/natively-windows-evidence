// Display-change recovery: when a monitor is added, removed, rescaled or its
// work area moves, every window the user can see must come back onto a real
// display and keep the app's stealth flags. The bounds part is pure so both
// platform branches are exercised by one test; the stealth re-assert stays in
// main (it needs AppState).

import type { Rectangle } from 'electron';
import { shortcutRestoreBounds } from './shortcutRestore';

/** Overlap test: touching edges do not count (a window parked exactly beside a display is off it). */
export function intersectsArea(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function isWindowOnAnyDisplay(bounds: Rectangle, workAreas: readonly Rectangle[]): boolean {
  return workAreas.some((workArea) => intersectsArea(bounds, workArea));
}

/**
 * The bounds to apply after a display change. A window still on a surviving
 * display is clamped into that display's work area; a window whose display
 * disappeared is centered on the display Electron matched to its old bounds.
 * `options.launcher` keeps the 3:2 lock and minimum size.
 */
export function recoverBoundsForDisplayChange(
  bounds: Rectangle,
  workArea: Rectangle,
  stillOnSomeDisplay: boolean,
  options: { launcher?: boolean } = {},
): Rectangle {
  return shortcutRestoreBounds(bounds, workArea, !stillOnSomeDisplay, options);
}
