// electron/genieSnapshots.ts
//
// Snapshots of popup cards for the renderer's genie.
//
// macOS draws the genie by warping ONE finished picture of the window (the
// window server bends its texture over a mesh). The renderer used to fake that
// with two dozen live DOM copies of the card, each laid out and rasterized on
// its own, which ran the GPU out of tile memory and showed. It now warps a
// single picture of the card, and this module takes and keeps those pictures.
//
// capture: webContents.capturePage(rect): Chromium's own compositor, read back.
// keep: volatile memory only, bounded to MAX_SNAPSHOTS; nothing is written to
// disk. Pictures of Profile Intelligence can contain résumé and JD text.

import { app, type WebContents } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

/** More than this many pictures and the oldest go. */
const MAX_SNAPSHOTS = 48;
/** A capture rect larger than this in either direction is refused. */
const MAX_EDGE = 8192;

const memory = new Map<string, Buffer>();

/** Remove snapshots persisted by older versions. Called once at start-up. */
export async function pruneOldGenieSnapshots(): Promise<void> {
  try {
    await fs.rm(path.join(app.getPath('userData'), 'genie-snapshots'), { recursive: true, force: true });
  } catch { /* nothing stored yet, or app not ready */ }
}

export interface GenieCaptureRect { x: number; y: number; width: number; height: number }

/** The card's pixels as they are on screen now, or null if there is nothing to take. */
export async function captureGenieSnapshot(
  sender: WebContents,
  rect: GenieCaptureRect,
): Promise<{ png: Buffer; width: number; height: number } | null> {
  const ok = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
    && rect.width > 0 && rect.height > 0 && rect.width <= MAX_EDGE && rect.height <= MAX_EDGE;
  if (!ok || sender.isDestroyed()) return null;
  const image = await sender.capturePage({
    x: Math.round(rect.x), y: Math.round(rect.y),
    width: Math.round(rect.width), height: Math.round(rect.height),
  });
  if (image.isEmpty()) return null;
  const size = image.getSize();
  return { png: image.toPNG(), width: size.width, height: size.height };
}

export async function saveGenieSnapshot(key: string, png: Buffer): Promise<boolean> {
  if (typeof key !== 'string' || !key || !Buffer.isBuffer(png) || png.length === 0) return false;
  const old = memory.get(key);
  memory.delete(key);
  memory.set(key, Buffer.from(png)); // own volatile copy; caller may wipe its source
  old?.fill(0);
  while (memory.size > MAX_SNAPSHOTS) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.get(oldest)?.fill(0);
    memory.delete(oldest);
  }
  return true;
}

export async function loadGenieSnapshot(key: string): Promise<Buffer | null> {
  if (typeof key !== 'string') return null;
  return memory.get(key) ?? null;
}

/** Every kept key, oldest first: the renderer warms the newest it can hold. */
export async function listGenieSnapshots(): Promise<string[]> {
  return [...memory.keys()];
}

/** Forget pictures whose key starts with `prefix` (all of them without one). */
export async function clearGenieSnapshots(prefix = '', exact = false): Promise<void> {
  const match = (k: string) => (exact ? k === prefix : k.startsWith(prefix));
  for (const k of [...memory.keys()]) {
    if (!match(k)) continue;
    memory.get(k)?.fill(0);
    memory.delete(k);
  }
}
