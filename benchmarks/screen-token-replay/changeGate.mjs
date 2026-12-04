// PROPOSED cross-turn change gate + ROI crop: the documented UPPER BOUND, NOT shipped. Pure helpers.
//
// The shipped, within-request tray collapse is electron/services/screen/FrameChangeGate.ts (same
// thresholds plus a mean-luma guard; a test pins them together). This file stays next to the
// benchmark as the cross-turn comparison. It only uses the dHash primitives that already exist
// (electron/services/screen/PerceptualHash.ts) plus a coarse 64x36 luma block grid:
//
//   dHash (64 bit) answers "did the WHOLE screen change?" (window switch, scroll, new page);
//   it is blind to a new paragraph or a dialog (a 9x8 thumbnail averages them away).
//   The block grid answers "did enough of the screen change?": a clock tick touches 3-4
//   of the 2304 cells, a new text line 10-25, a dialog 150+. The gate says SEND when
//   either signal fires. It always compares against the last frame it SENT, never the
//   previous capture, so slow drift cannot accumulate past the threshold unnoticed.
//
// shortcut: block means are blind to a change that keeps every cell's mean (a one-letter
// edit). Upgrade: add a per-cell edge-energy or 2-pass hash only if that miss shows up
// in the benchmark's `missedReal` column on real captures.

export const GRID_W = 64;
export const GRID_H = 36;

export const DEFAULT_GATE = Object.freeze({
  dhashThreshold: 6, // hamming bits; existing code uses 10 (FrameDeduper) / 0 (batch dedupe)
  blockEps: 10, // luma levels a cell's mean must move to count as changed
  minChangedBlocks: 8, // ~0.35% of the screen: above clock/caret noise, below one new text line
  roi: true,
  roiMaxAreaFraction: 0.3, // crop only when the changed bbox is at most this share of the frame
  roiPadPx: 32,
  roiMinW: 384,
  roiMinH: 256,
  roiMinSavings: 0.2, // crop only if it costs >= 20% fewer image tokens than the full frame (checked per provider rule)
  fullEvery: 5, // every Nth SENT frame is a full frame so the model's context is refreshed
});

/** Count cells whose mean moved by more than blockEps, and their bounding box in grid cells. */
export function diffGrids(prev, next, blockEps) {
  let count = 0, x0 = GRID_W, y0 = GRID_H, x1 = -1, y1 = -1;
  for (let y = 0; y < GRID_H; y++) {
    for (let x = 0; x < GRID_W; x++) {
      const i = y * GRID_W + x;
      if (Math.abs(prev[i] - next[i]) > blockEps) {
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return { count, bbox: count ? { x0, y0, x1, y1 } : null };
}

/**
 * Decide whether to send `sig` ({hash, grid}) given the last SENT signature.
 * `hamming` is PerceptualHash.hammingDistance, injected so this file stays dependency-free.
 */
export function decideGate(lastSent, sig, hamming, params = DEFAULT_GATE) {
  if (!lastSent) return { send: true, reason: 'first', dhashDistance: 0, changedBlocks: 0, bbox: null };
  const dhashDistance = hamming(lastSent.hash, sig.hash);
  const { count, bbox } = diffGrids(lastSent.grid, sig.grid, params.blockEps);
  if (dhashDistance > params.dhashThreshold) return { send: true, reason: 'dhash', dhashDistance, changedBlocks: count, bbox };
  if (count >= params.minChangedBlocks) return { send: true, reason: 'blocks', dhashDistance, changedBlocks: count, bbox };
  return { send: false, reason: 'unchanged', dhashDistance, changedBlocks: count, bbox };
}

/**
 * Pixel crop rect for a changed bbox (grid cells) on a width x height frame, padded and
 * grown to the minimum size, or null when the region is too large to be worth cropping.
 */
export function roiRect(bbox, width, height, params = DEFAULT_GATE) {
  if (!bbox) return null;
  const cw = width / GRID_W, ch = height / GRID_H;
  let left = bbox.x0 * cw - params.roiPadPx, top = bbox.y0 * ch - params.roiPadPx;
  let right = (bbox.x1 + 1) * cw + params.roiPadPx, bottom = (bbox.y1 + 1) * ch + params.roiPadPx;
  const grow = (lo, hi, min, max) => {
    if (hi - lo < min) { const mid = (lo + hi) / 2; lo = mid - min / 2; hi = mid + min / 2; }
    if (lo < 0) { hi -= lo; lo = 0; }
    if (hi > max) { lo -= hi - max; hi = max; }
    return [Math.max(0, lo), Math.min(max, hi)];
  };
  [left, right] = grow(left, right, Math.min(params.roiMinW, width), width);
  [top, bottom] = grow(top, bottom, Math.min(params.roiMinH, height), height);
  const rect = { left: Math.floor(left), top: Math.floor(top), width: Math.ceil(right - left), height: Math.ceil(bottom - top) };
  rect.width = Math.min(rect.width, width - rect.left);
  rect.height = Math.min(rect.height, height - rect.top);
  const areaFraction = (rect.width * rect.height) / (width * height);
  return areaFraction <= params.roiMaxAreaFraction ? { ...rect, areaFraction } : null;
}
