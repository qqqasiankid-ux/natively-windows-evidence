import crypto from 'node:crypto';
import { readImageBytes, readImageBytesSync } from './volatileImages';
import { zeroBuffer } from '../secureWipe';

/**
 * Cache of screenshot transcriptions, keyed by the exact bytes of the image.
 *
 * Describing a screen costs a vision call with a multi-second budget
 * (SCREEN_UNDERSTANDING_TOTAL_BUDGET_MS), and users re-attach the SAME screen
 * constantly — the same error dialog, the same slide, a fresh capture of an
 * unchanged window. Every one of those paid the full cost again, and the result
 * was thrown away when the in-memory conversation ring died with the session.
 *
 * WHY A CONTENT HASH AND NOT ImageHashService
 * ImageHashService.computeHash is a 16x16 grayscale average hash, built for
 * change detection: it is SUPPOSED to collapse near-identical frames. Used as a
 * cache key it would serve one screen's transcription for a different screen
 * that merely looks similar at that resolution — two terminal windows, two
 * slides from one deck, the same dialog with a different error code. The whole
 * point of this feature is answering "what was the error code", so a
 * near-collision is not a stale cache entry, it is a confident lie about
 * something the user can see with their own eyes.
 *
 * FAILURE POLICY
 * Every method degrades to "no cache" rather than throwing. This is an
 * optimisation over a path that already works without it; a corrupt row or a
 * closed database must never fail a live answer.
 */

/** Entries retained. Bounds the cache without needing a scheduled sweep. */
export const MAX_SCREENSHOT_DESCRIPTIONS = 500;
/** Total characters retained across entries (a transcription of a busy screen is a few KB). */
export const MAX_SCREENSHOT_DESCRIPTION_CHARS = 4_000_000;

interface DescriptionRow {
  description: string;
  provider: string;
  model: string;
}

// IN MEMORY ONLY. A transcription is the text of the user's screen, so it gets the
// same rule as the pixels (volatileImages.ts): it never reaches disk, and it ends
// with the process. It used to be a SQLite table (screenshot_descriptions) that
// outlived the app; migration v35 drops that table and rebuilds the file.
// State hangs off globalThis because every esbuild entry point inlines its own copy
// of this module (see volatileImages.ts).
interface DescState { rows: Map<string, DescriptionRow>; chars: number }
const STATE_KEY = Symbol.for('natively.screenshotDescriptions.v1');
const g = globalThis as unknown as Record<symbol, DescState | undefined>;
const state: DescState = (g[STATE_KEY] ??= { rows: new Map(), chars: 0 });

/** Forget every cached transcription (quit, "clear session"). */
export function clearScreenshotDescriptions(): void {
  state.rows.clear();
  state.chars = 0;
}

/** sha256 of the file's bytes. Null when the file is gone or unreadable — the
 *  expected case once ScreenshotHelper has unlinked it past its 5-deep queue. */
export function hashImageFile(imagePath: string): string | null {
  try {
    const bytes = readImageBytesSync(imagePath);
    try {
      return crypto.createHash('sha256').update(bytes).digest('hex');
    } finally {
      zeroBuffer(bytes);
    }
  } catch {
    return null;
  }
}

/**
 * The key for an attachment SET, which is the unit a description actually
 * describes: one `understand()` call over N images returns ONE result about all
 * of them, so there is no honest way to attribute it to any single image.
 *
 * Keying per-image meant a multi-image turn could never be cached — it could
 * not be WRITTEN without attributing one description to one arbitrary screen,
 * so it was never READ either. Keying by the set removes the attribution
 * question instead of answering it wrongly.
 *
 * Sorted before hashing so the same screenshots in a different order are the
 * same set. Null if ANY member is unreadable: a partial set is a different set,
 * and serving its description would describe screens that are not in the turn.
 */
export function hashImageSet(imagePaths: readonly string[]): string | null {
  if (!imagePaths.length) return null;
  const members: string[] = [];
  for (const imagePath of imagePaths) {
    const hash = hashImageFile(imagePath);
    if (!hash) return null;
    members.push(hash);
  }
  if (members.length === 1) return members[0];
  return crypto.createHash('sha256').update(members.sort().join(':')).digest('hex');
}

/**
 * hashImageFile without blocking the main process on the read (2026-11-06),
 * for the screen service's cache key on every read. Same hash.
 */
export async function hashImageFileAsync(imagePath: string): Promise<string | null> {
  try {
    const bytes = await readImageBytes(imagePath);
    try {
      return crypto.createHash('sha256').update(bytes).digest('hex');
    } finally {
      zeroBuffer(bytes);
    }
  } catch {
    return null;
  }
}

export function getScreenshotDescription(imageSha256: string): DescriptionRow | null {
  if (!imageSha256) return null;
  const row = state.rows.get(imageSha256);
  if (!row?.description) return null;
  // Re-insert so the Map's iteration order is recency order (LRU).
  state.rows.delete(imageSha256);
  state.rows.set(imageSha256, row);
  return row;
}

export function putScreenshotDescription(
  imageSha256: string,
  description: string,
  provider = '',
  model = '',
): void {
  if (!imageSha256 || !description.trim()) return;
  const old = state.rows.get(imageSha256);
  if (old) { state.chars -= old.description.length; state.rows.delete(imageSha256); }
  state.rows.set(imageSha256, { description, provider, model });
  state.chars += description.length;
  // Map order is insertion order, so the first key is the least recently used.
  while (state.rows.size > MAX_SCREENSHOT_DESCRIPTIONS || state.chars > MAX_SCREENSHOT_DESCRIPTION_CHARS) {
    const oldest = state.rows.keys().next().value;
    if (oldest === undefined || oldest === imageSha256) break;
    state.chars -= state.rows.get(oldest)!.description.length;
    state.rows.delete(oldest);
  }
}

/** Convenience for the read side: hash the attachment set and look it up. */
export function getDescriptionForImageSet(imagePaths: readonly string[]): string | null {
  const sha = hashImageSet(imagePaths);
  return sha ? getScreenshotDescription(sha)?.description ?? null : null;
}
