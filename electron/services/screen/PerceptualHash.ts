// electron/services/screen/PerceptualHash.ts
//
// dHash (difference hash) perceptual fingerprinting + frame deduplication.
//
// WHY
// Sending a screenshot to a vision LLM costs prompt tokens for the encoded
// image. A user re-capturing an unchanged screen, or a capture loop sampling a
// static display, pays that cost every time. dHash produces a 64-bit perceptual
// fingerprint that is stable across re-encoding, tiny recompression noise and
// ±1 px shifts, so an unchanged frame can be dropped BEFORE any LLM call.
//
// SCOPE / SAFETY
// dHash is a NEAR-duplicate signal, not a content proof. Two visually similar
// but semantically different screens can collide. Use it ONLY to skip work when
// nothing perceptibly changed (dedup unchanged frames), never as a cache key
// for transcriptions of *what* is on screen. ScreenshotDescriptionStore
// deliberately keys transcription caches on sha256 of exact bytes for that
// reason; this module is for the orthogonal "did anything change?" question.
//
// PLATFORM
// Pure computation; the only I/O is reading a file for dHashFromFile. sharp is
// already a hard dependency. No native code, no OS APIs -> identical on
// Windows 10/11 and macOS. No pixels are written to disk here.
//
// VOLATILE MEMORY
// Inputs are Buffers held in memory; nothing is persisted.

import sharp from 'sharp';
import { readImageBytes } from './volatileImages';
import { zeroBuffer } from '../secureWipe';

/** Width/height of the grayscale thumbnail dHash is computed over (w=9,h=8 -> 8x8=64 bits). */
export const DHASH_WIDTH = 9;
export const DHASH_HEIGHT = 8;

/** 64-bit fingerprint as 16 lowercase hex chars. */
export type DHash = string;

/**
 * Hamming distance below which two frames are considered UNCHANGED.
 * 0 = pixel-identical thumbnail. Small values absorb re-encoding noise.
 * Conservative default: bias toward sending a frame rather than dropping a
 * real change. Tune per call site; never set high enough to merge distinct UI.
 */
export const DEFAULT_UNCHANGED_THRESHOLD = 10;

/**
 * Pure dHash over a row-major grayscale thumbnail of exactly DHASH_WIDTH x
 * DHASH_HEIGHT pixels. Exported for tests and for callers that already have
 * raw pixels. Returns 16 hex chars.
 */
export function dHashFromGrayscale9x8(pixels: ArrayLike<number>): DHash {
  const w = DHASH_WIDTH;
  const h = DHASH_HEIGHT;
  if (pixels.length < w * h) {
    throw new Error(`dHash needs ${w * h} grayscale pixels, got ${pixels.length}`);
  }
  let bits = 0n;
  let bit = 0n;
  // Compare each pixel to its right neighbor within the same row: 8 rows x 8 cols = 64 bits.
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w - 1; x++) {
      const left = pixels[row + x];
      const right = pixels[row + x + 1];
      if (left > right) bits |= 1n << bit;
      bit++;
    }
  }
  return bits.toString(16).padStart(16, '0');
}

/**
 * dHash of an in-memory image (PNG/JPEG/WebP/raw-RGBA/...). Resizes to
 * 9x8 grayscale, drops EXIF, then packs the 64-bit fingerprint. Buffer stays
 * in volatile memory; nothing touches disk.
 */
export async function dHash(image: Buffer): Promise<DHash> {
  const { data } = await sharp(image, { failOn: 'none' })
    .resize(DHASH_WIDTH, DHASH_HEIGHT, { fit: 'fill' })
    .grayscale()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return dHashFromGrayscale9x8(data);
}

/** dHash of an image file or in-memory frame. Reads bytes into memory; does not write anything. */
export async function dHashFromFile(imagePath: string): Promise<DHash> {
  const bytes = await readImageBytes(imagePath);
  try {
    return await dHash(bytes);
  } finally {
    zeroBuffer(bytes);
  }
}

/** Popcount of a 64-bit BigInt. */
function popcount64(n: bigint): number {
  let count = 0;
  let v = n & 0xffffffffffffffffn;
  while (v !== 0n) {
    v &= v - 1n;
    count++;
  }
  return count;
}

/** Hamming distance between two dHash fingerprints (0..64). */
export function hammingDistance(a: DHash, b: DHash): number {
  let x = BigInt('0x' + a);
  let y = BigInt('0x' + b);
  return popcount64(x ^ y);
}

/** True when two frames are perceptually unchanged within `threshold`. */
export function isUnchanged(a: DHash, b: DHash, threshold: number = DEFAULT_UNCHANGED_THRESHOLD): boolean {
  return hammingDistance(a, b) <= threshold;
}

/**
 * Tracks recent frame fingerprints and decides whether a new frame should be
 * forwarded (true) or dropped as unchanged (false). Bounded memory; never
 * retains pixels, only 16-char hashes.
 *
 * Compares against the last FORWARDED frame (not the last seen), so a slow
 * drift can't accumulate silently past the threshold one tiny step at a time.
 */
export class FrameDeduper {
  private lastForwarded: DHash | null = null;
  private forwardedCount = 0;
  private droppedCount = 0;
  constructor(private readonly threshold: number = DEFAULT_UNCHANGED_THRESHOLD) {}

  /** Decision from a precomputed fingerprint. */
  acceptHash(hash: DHash): boolean {
    if (this.lastForwarded !== null && isUnchanged(this.lastForwarded, hash, this.threshold)) {
      this.droppedCount++;
      return false;
    }
    this.lastForwarded = hash;
    this.forwardedCount++;
    return true;
  }

  /** Decision for an in-memory image. */
  async accept(image: Buffer): Promise<boolean> {
    return this.acceptHash(await dHash(image));
  }

  /** Decision for an image file. */
  async acceptFile(imagePath: string): Promise<boolean> {
    return this.acceptHash(await dHashFromFile(imagePath));
  }

  reset(): void {
    this.lastForwarded = null;
    this.forwardedCount = 0;
    this.droppedCount = 0;
  }

  stats(): { forwarded: number; dropped: number; total: number; dropRate: number } {
    const total = this.forwardedCount + this.droppedCount;
    return {
      forwarded: this.forwardedCount,
      dropped: this.droppedCount,
      total,
      dropRate: total === 0 ? 0 : this.droppedCount / total,
    };
  }
}

/**
 * Conservative dedup of a list of image files for a SINGLE request: drop a
 * frame only if it is perceptually identical (hamming <= threshold, default 0)
 * to the previous KEPT frame. Order is preserved; the first occurrence is kept.
 * On ANY hashing error the frame is KEPT — never drop input on uncertainty.
 * Reduces vision token burn from accidental duplicate screenshots; does not
 * change meaning. Reads bytes in memory; writes nothing.
 */
export async function dedupeUnchangedFrames(
  imagePaths: string[],
  opts: { threshold?: number; brightnessEps?: number } = {},
): Promise<string[]> {
  const threshold = opts.threshold ?? 0;
  // dHash maps EVERY uniform/gradient-free frame to all-zero regardless of
  // color (uniform black vs uniform white collide). To never drop a real
  // change, also require mean luminance to match within eps. Conservative:
  // uncertainty => keep.
  const brightnessEps = opts.brightnessEps ?? 2;
  const out: string[] = [];
  let lastKept: { hash: DHash; mean: number } | null = null;
  for (const p of imagePaths) {
    let sig: { hash: DHash; mean: number };
    try {
      sig = await frameSignature(p);
    } catch {
      out.push(p); // unreadable / undecodable -> keep
      continue;
    }
    if (
      lastKept !== null
      && isUnchanged(lastKept.hash, sig.hash, threshold)
      && Math.abs(lastKept.mean - sig.mean) <= brightnessEps
    ) continue; // perceptually identical AND same brightness -> drop duplicate
    out.push(p);
    lastKept = sig;
  }
  return out;
}

/** dHash + mean luminance (0..255) in one sharp pass. */
async function frameSignature(imagePath: string): Promise<{ hash: DHash; mean: number }> {
  const bytes = await readImageBytes(imagePath);
  try {
    const img = sharp(bytes, { failOn: 'none' });
    const [{ data }, stats] = await Promise.all([
      img.clone().resize(DHASH_WIDTH, DHASH_HEIGHT, { fit: 'fill' }).grayscale().removeAlpha().raw().toBuffer({ resolveWithObject: true }),
      img.clone().grayscale().stats(),
    ]);
    const mean = stats.channels.length ? stats.channels.reduce((a, c) => a + c.mean, 0) / stats.channels.length : 0;
    return { hash: dHashFromGrayscale9x8(data), mean };
  } finally {
    zeroBuffer(bytes);
  }
}

/**
 * Replay a sequence of frames through a FrameDeduper and report token-ish
 * reduction: frames forwarded to the LLM vs total frames. Provided as a pure
 * helper so benchmarks can assert a >=70% reduction on duplicate/static screens
 * without a live model. `totalUnits` lets callers weight by per-frame token
 * cost; defaults to 1 unit per frame.
 */
export function replayReduction(
  hashes: DHash[],
  opts: { threshold?: number; unitsPerFrame?: (h: DHash, i: number) => number } = {},
): { sent: number; total: number; reduction: number; forwarded: number; dropped: number } {
  const d = new FrameDeduper(opts.threshold ?? DEFAULT_UNCHANGED_THRESHOLD);
  let sent = 0;
  let total = 0;
  let i = 0;
  for (const h of hashes) {
    const w = opts.unitsPerFrame ? Math.max(0, opts.unitsPerFrame(h, i)) : 1;
    total += w;
    if (d.acceptHash(h)) sent += w;
    i++;
  }
  return {
    sent,
    total,
    reduction: total === 0 ? 0 : 1 - sent / total,
    forwarded: d.stats().forwarded,
    dropped: d.stats().dropped,
  };
}
