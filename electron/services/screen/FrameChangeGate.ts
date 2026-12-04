// electron/services/screen/FrameChangeGate.ts
//
// Collapse near-identical screenshots WITHIN ONE REQUEST (the attachment tray).
//
// WHY
// A tray of up to 5 captures is uploaded to the vision model as 5 images. Captures of a
// screen that did not change (a clock tick, a blinking caret, codec noise) add nothing the
// newest capture does not already show, and each costs 0.7-2.4k image tokens. This module
// keeps the NEWEST of every near-identical group and drops the older ones.
//
// WHAT IT IS NOT
// It is not a cross-turn "skip the answer" gate. It never decides that a turn needs no
// image; it only removes older copies of a screen another attachment already shows. The
// record's perceptual-match ban (screenTranscription.ts / ScreenshotDescriptionStore) is
// unaffected: nothing here is a cache key.
//
// SIGNAL
//   - dHash (PerceptualHash.ts, 64 bit): did the WHOLE screen change?
//   - 64x36 luma block grid: did enough of the screen change? A clock tick moves 3-4 of the
//     2,304 cells, a new text line 10-25, a dialog 150+.
//   - mean luma: guards the all-black vs all-white collision dHash has (cf. dedupeUnchangedFrames).
//   A frame is "unchanged" only when ALL three agree (dHash <= 6 bits AND < 8 changed blocks
//   AND mean luma within 2): strict, so a dropped frame is visually the same screen.
//
// SAFETY
//   - Never throws; a path that is not an image / unreadable / undecodable is ALWAYS kept.
//   - Reads frames through readImageBytes (volatileImages.ts: store first, private copy) and
//     zeroes every buffer it holds when done. Nothing is written anywhere.
//   - Work is capped (MAX_COLLAPSE_PATHS); more paths than that are returned untouched.
//
// shortcut: block means are blind to a change that keeps every cell's mean (a one-glyph
// edit) — only OLDER copies are dropped, so the newest frame still shows the current text.
// Upgrade: add a per-cell edge-energy term if older-frame detail ever has to survive.
//
// Platform: pure sharp + node:crypto; identical on Windows and macOS.

import crypto from 'node:crypto';
import sharp from 'sharp';
import { DHASH_WIDTH, DHASH_HEIGHT, dHashFromGrayscale9x8, hammingDistance, type DHash } from './PerceptualHash';
import { readImageBytes } from './volatileImages';
import { zeroBuffer } from '../secureWipe';

export const GRID_W = 64;
export const GRID_H = 36;
/** The tray holds at most 5 captures (ScreenshotHelper.MAX_SCREENSHOTS, DIRECT_ASSIST_MAX_DISPATCH_IMAGES); more is not ours to judge. */
export const MAX_COLLAPSE_PATHS = 5;

export interface FrameSignature {
  /** 64-bit dHash, 16 hex chars. */
  hash: DHash;
  /** 64x36 grayscale block means, row-major (2,304 bytes). Never holds pixels of the frame itself. */
  grid: Uint8Array;
  /** Mean of `grid`, 0..255. */
  meanLuma: number;
}

export const DEFAULT_GATE = Object.freeze({
  /** Hamming bits the dHash may move and still be "the same screen". */
  dhashThreshold: 6,
  /** Luma levels a cell's mean must move to count as changed. */
  blockEps: 10,
  /** Changed cells that make a frame "different" (about 0.35% of the screen). */
  minChangedBlocks: 8,
  /** Mean-luma difference that makes a frame "different". */
  lumaEps: 2,
});

export type GateParams = { -readonly [K in keyof typeof DEFAULT_GATE]: number };

/** `DEFAULT_GATE` overridden by `partial`, but only with finite numbers: an undefined/NaN override must never loosen the gate into "everything is a duplicate". */
function resolveGate(partial: Partial<typeof DEFAULT_GATE> | null | undefined): GateParams {
  const out: GateParams = { ...DEFAULT_GATE };
  for (const key of Object.keys(DEFAULT_GATE) as Array<keyof GateParams>) {
    const v = partial?.[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}

export interface GridDiff {
  count: number;
  bbox: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface GateDecision {
  send: boolean;
  reason: 'first' | 'dhash' | 'blocks' | 'luma' | 'unchanged';
  dhashDistance: number;
  changedBlocks: number;
  lumaDelta: number;
  bbox: GridDiff['bbox'];
}

/**
 * ONE sharp decode (grayscale, full resolution), then the dHash thumbnail and the block grid
 * are resized from that buffer. Uses PerceptualHash's own primitive (`dHashFromGrayscale9x8`),
 * so the hash is the app's dHash without decoding the file a second time. Throws when `bytes`
 * is not a decodable image (callers keep such frames).
 */
export async function computeFrameSignature(bytes: Buffer): Promise<FrameSignature> {
  const { data, info } = await sharp(bytes, { failOn: 'none' })
    .removeAlpha()
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let g9: Buffer | undefined;
  let g64: Buffer | undefined;
  try {
    if (info.channels !== 1 || data.length !== info.width * info.height) throw new Error('unexpected decode shape');
    const raw = { raw: { width: info.width, height: info.height, channels: 1 as const } };
    // toColourspace: sharp tags a resized 1-channel raw input as sRGB and would hand back 3 channels.
    const thumb = (w: number, h: number) => sharp(data, raw).resize(w, h, { fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
    [g9, g64] = await Promise.all([thumb(DHASH_WIDTH, DHASH_HEIGHT), thumb(GRID_W, GRID_H)]);
    if (g64.length !== GRID_W * GRID_H) throw new Error('unexpected grid shape');
    const grid = Uint8Array.from(g64); // own copy; g64 is zeroed below
    let sum = 0;
    for (let i = 0; i < grid.length; i++) sum += grid[i];
    return { hash: dHashFromGrayscale9x8(g9), grid, meanLuma: sum / grid.length };
  } finally {
    zeroBuffer(data);
    zeroBuffer(g9);
    zeroBuffer(g64);
  }
}

/** Cells whose mean moved by more than `blockEps`, and their bounding box in grid cells. */
export function diffGrids(prev: Uint8Array, next: Uint8Array, blockEps: number): GridDiff {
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
 * Is `sig` a different screen from `reference`? `send: false` means "the same screen". With no
 * reference the answer is always `send: true` ('first').
 */
export function decideGate(
  reference: FrameSignature | null,
  sig: FrameSignature,
  params: GateParams = DEFAULT_GATE,
): GateDecision {
  if (!reference) return { send: true, reason: 'first', dhashDistance: 0, changedBlocks: 0, lumaDelta: 0, bbox: null };
  const dhashDistance = hammingDistance(reference.hash, sig.hash);
  const { count, bbox } = diffGrids(reference.grid, sig.grid, params.blockEps);
  const lumaDelta = Math.abs(reference.meanLuma - sig.meanLuma);
  const base = { dhashDistance, changedBlocks: count, lumaDelta, bbox };
  if (dhashDistance > params.dhashThreshold) return { send: true, reason: 'dhash', ...base };
  if (count >= params.minChangedBlocks) return { send: true, reason: 'blocks', ...base };
  if (lumaDelta > params.lumaEps) return { send: true, reason: 'luma', ...base };
  return { send: false, reason: 'unchanged', ...base };
}

export interface DroppedFrame {
  path: string;
  /** The kept (newer) frame this one is a copy of. */
  duplicateOf: string;
  /** `identical`: same bytes (sha256). `near`: same screen within the strict gate. */
  reason: 'identical' | 'near';
}

export interface CollapseResult {
  /** Surviving paths in their ORIGINAL (chronological) order. */
  kept: string[];
  /** Dropped frames in their original order. */
  dropped: DroppedFrame[];
}

interface KeptFrame { path: string; sha: string; sig: FrameSignature }

/**
 * Collapse near-identical attachments. `paths` is chronological (oldest -> newest). Walks
 * newest -> oldest: the newest is always kept, and an older frame is dropped iff it is the
 * same screen as ANY frame already kept (so non-adjacent duplicates, A B A, collapse to B A).
 * Anything that is not a decodable image is kept, and so is everything when there are fewer
 * than 2 or more than MAX_COLLAPSE_PATHS paths. Never throws.
 */
export async function collapseNearDuplicateFrames(
  paths: string[],
  opts: { gate?: Partial<typeof DEFAULT_GATE> } = {},
): Promise<CollapseResult> {
  const everything = (): CollapseResult => ({ kept: Array.isArray(paths) ? [...paths] : [], dropped: [] });
  try {
    if (!Array.isArray(paths) || paths.length < 2 || paths.length > MAX_COLLAPSE_PATHS) return everything();
    const gate = resolveGate(opts?.gate);
    const keptFrames: KeptFrame[] = [];
    const droppedAt = new Map<number, DroppedFrame>();

    for (let i = paths.length - 1; i >= 0; i--) {
      const imagePath = paths[i];
      let bytes: Buffer | null = null;
      try {
        if (typeof imagePath !== 'string' || !imagePath) continue;
        bytes = await readImageBytes(imagePath);
        const sha = crypto.createHash('sha256').update(bytes).digest('hex');
        // Same bytes as an already-kept DECODED frame: no decode needed. (A kept frame without a
        // signature never gets here, so two identical garbage files are both kept.)
        const same = keptFrames.find((k) => k.sha === sha);
        if (same) {
          droppedAt.set(i, { path: imagePath, duplicateOf: same.path, reason: 'identical' });
          continue;
        }
        const sig = await computeFrameSignature(bytes);
        const near = keptFrames.find((k) => !decideGate(k.sig, sig, gate).send);
        if (near) {
          droppedAt.set(i, { path: imagePath, duplicateOf: near.path, reason: 'near' });
          sig.grid.fill(0); // a 64x36 thumbnail of a screen: not kept past its use
          continue;
        }
        keptFrames.push({ path: imagePath, sha, sig });
      } catch {
        // unreadable / not an image / undecodable: never drop on uncertainty
      } finally {
        zeroBuffer(bytes); // readImageBytes hands out a private copy
      }
    }

    for (const k of keptFrames) k.sig.grid.fill(0);
    const kept: string[] = [];
    const dropped: DroppedFrame[] = [];
    paths.forEach((p, i) => {
      const d = droppedAt.get(i);
      if (d) dropped.push(d); else kept.push(p);
    });
    return { kept, dropped };
  } catch {
    return everything();
  }
}

/**
 * Cross-turn gate: is this capture the SAME screen the last one we sent for
 * this scope showed? The tray collapse above can only drop duplicates WITHIN a
 * request; a user (or a hotkey script) who presses capture every few seconds on
 * a static screen still pays a vision call each time. This keeps one reference
 * signature per scope (the answer, the code hint, ...) and says "send" only
 * when that scope's screen really changed.
 *
 * SAFETY — never drops on doubt: an unreadable/undecodable frame, a first
 * frame, or any error returns true. The reference is replaced only by a frame
 * that was actually sent, so a dropped frame cannot move the baseline.
 */
export class CrossTurnFrameGate {
  private readonly lastByScope = new Map<string, FrameSignature>();

  constructor(private readonly maxScopes = 8) {}

  /** True when this frame must reach the vision model. False = same screen as last send. */
  async shouldSend(scope: string, imagePath: string, gate?: Partial<typeof DEFAULT_GATE>): Promise<boolean> {
    let bytes: Buffer | null = null;
    let fresh: FrameSignature | null = null;
    try {
      bytes = await readImageBytes(imagePath);
      fresh = await computeFrameSignature(bytes);
      const previous = this.lastByScope.get(scope) ?? null;
      const decision = decideGate(previous, fresh, resolveGate(gate));
      if (!decision.send) {
        fresh.grid.fill(0);
        return false;
      }
      if (previous) previous.grid.fill(0);
      this.lastByScope.set(scope, fresh);
      this.trim();
      return true;
    } catch {
      fresh?.grid.fill(0);
      return true;
    } finally {
      zeroBuffer(bytes);
    }
  }

  clear(): void {
    for (const sig of this.lastByScope.values()) sig.grid.fill(0);
    this.lastByScope.clear();
  }

  private trim(): void {
    while (this.lastByScope.size > this.maxScopes) {
      const oldest = this.lastByScope.keys().next().value as string | undefined;
      if (oldest === undefined) return;
      this.lastByScope.get(oldest)?.grid.fill(0);
      this.lastByScope.delete(oldest);
    }
  }
}
