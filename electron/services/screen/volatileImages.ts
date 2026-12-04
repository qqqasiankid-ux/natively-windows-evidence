// electron/services/screen/volatileImages.ts
//
// Captured frames live ONLY in process memory.
//
// The screenshot pipeline is path-based (queue entries, IPC payloads, provider
// adapters and tests all pass a string around). Rather than rewrite every
// consumer, a "path" handed out by this store is a plain string that LOOKS like
// <userData>/screenshots/<uuid>.png but names no file: the bytes are held here,
// every reader goes through readImageBytes()/statImage()/imageExists(), and
// secureWipe*() zeroes and drops the entry. Paths that are not in the store
// (a file the user dropped in, a test fixture) fall through to the real
// filesystem, read-only, so nothing outside the capture path changes.
//
// Both desktop platforms share this: no OS API, no native code, no temp file.
// Residual risk this cannot remove: the OS may page process memory to swap /
// pagefile / hibernation. Mitigation is OS disk encryption (FileVault, BitLocker).

import fs from 'node:fs';
import path from 'node:path';

/** Hard ceilings so a leak elsewhere cannot grow the heap without bound. */
export const VOLATILE_MAX_ENTRIES = 64;
export const VOLATILE_MAX_BYTES = 384 * 1024 * 1024;

interface Entry { data: Buffer; mtimeMs: number; derived: boolean }

// scripts/build-electron.js bundles every entry point on its own, so this module can be
// inlined into several output files (main.js, a worker, a test importing one file). The
// state therefore hangs off globalThis: every copy in the process sees ONE store, and a
// frame captured by one bundle is readable and wipeable by all of them.
interface State { store: Map<string, Entry>; totalBytes: number }
const STATE_KEY = Symbol.for('natively.volatileImages.v1');
const g = globalThis as unknown as Record<symbol, State | undefined>;
const state: State = (g[STATE_KEY] ??= { store: new Map(), totalBytes: 0 });
// Map iteration order is insertion order, so the first key is always the oldest.
const store = state.store;

const keyOf = (p: string): string => path.resolve(p);

function dropEntry(key: string): boolean {
  const entry = store.get(key);
  if (!entry) return false;
  try { entry.data.fill(0); } catch { /* never throw from wipe */ }
  state.totalBytes -= entry.data.length;
  store.delete(key);
  return true;
}

/**
 * Over a cap, drop the oldest DERIVED entry first (an optimizer output or a crop: it can be
 * made again from its source), and a primary capture only when no derived entry is left.
 * Plain oldest-first would let a long session of optimizer outputs push the user's own
 * attached screenshots out of memory.
 */
function enforceCaps(keep: string): void {
  while (store.size > VOLATILE_MAX_ENTRIES || state.totalBytes > VOLATILE_MAX_BYTES) {
    let victim: string | undefined;
    for (const [k, e] of store) { if (k !== keep && e.derived) { victim = k; break; } }
    if (victim === undefined) for (const k of store.keys()) { if (k !== keep) { victim = k; break; } }
    if (victim === undefined) break;
    dropEntry(victim);
  }
}

/**
 * Register `data` under `imagePath`. With `adopt` the store takes ownership of
 * the buffer (the caller must not zero or reuse it); otherwise it keeps its own
 * copy. `derived` marks something that can be regenerated from another frame (evicted first).
 * Replacing an existing entry zeroes the old bytes.
 */
export function putVolatileImage(imagePath: string, data: Buffer | Uint8Array, opts: { adopt?: boolean; derived?: boolean } = {}): void {
  const key = keyOf(imagePath);
  dropEntry(key);
  const owned = opts.adopt && Buffer.isBuffer(data) ? data : Buffer.from(data);
  store.set(key, { data: owned, mtimeMs: Date.now(), derived: opts.derived === true });
  state.totalBytes += owned.length;
  enforceCaps(key);
}

export function isVolatileImage(imagePath: string): boolean {
  return typeof imagePath === 'string' && store.has(keyOf(imagePath));
}

/** A private COPY of the stored bytes (callers zero what they read), or null. */
export function readVolatileImage(imagePath: string): Buffer | null {
  const entry = typeof imagePath === 'string' ? store.get(keyOf(imagePath)) : undefined;
  return entry ? Buffer.from(entry.data) : null;
}

/** Zero and forget one entry. True when an entry existed. Never throws. */
export function wipeVolatileImage(imagePath: string): boolean {
  try { return typeof imagePath === 'string' && dropEntry(keyOf(imagePath)); } catch { return false; }
}

/** Zero and forget every entry (quit / meeting end). Returns how many. */
export function wipeAllVolatileImages(): number {
  let n = 0;
  for (const key of [...store.keys()]) if (dropEntry(key)) n++;
  return n;
}

export function volatileImageStats(): { entries: number; bytes: number } {
  return { entries: store.size, bytes: state.totalBytes };
}

// ── store-first replacements for the fs calls the screenshot path used ─────────

export interface ImageStat { size: number; mtimeMs: number; isFile(): boolean }

/** Bytes of a stored or on-disk image. Stored entries return a private copy. */
export async function readImageBytes(imagePath: string): Promise<Buffer> {
  const mem = readVolatileImage(imagePath);
  if (mem) return mem;
  return fs.promises.readFile(imagePath);
}

export function readImageBytesSync(imagePath: string): Buffer {
  const mem = readVolatileImage(imagePath);
  if (mem) return mem;
  return fs.readFileSync(imagePath);
}

export function imageExists(imagePath: string): boolean {
  return isVolatileImage(imagePath) || fs.existsSync(imagePath);
}

export function statImageSync(imagePath: string): ImageStat {
  const entry = typeof imagePath === 'string' ? store.get(keyOf(imagePath)) : undefined;
  if (entry) return { size: entry.data.length, mtimeMs: entry.mtimeMs, isFile: () => true };
  return fs.statSync(imagePath);
}

export async function statImage(imagePath: string): Promise<ImageStat> {
  const entry = typeof imagePath === 'string' ? store.get(keyOf(imagePath)) : undefined;
  if (entry) return { size: entry.data.length, mtimeMs: entry.mtimeMs, isFile: () => true };
  return fs.promises.stat(imagePath);
}

/** Async first `length` bytes (magic-number sniffing) without copying the whole frame. */
export async function readImageHeader(imagePath: string, length = 12): Promise<Buffer> {
  const entry = typeof imagePath === 'string' ? store.get(keyOf(imagePath)) : undefined;
  if (entry) return Buffer.from(entry.data.subarray(0, length));
  const fh = await fs.promises.open(imagePath, 'r');
  try {
    const header = Buffer.alloc(length);
    const { bytesRead } = await fh.read(header, 0, length, 0);
    return header.subarray(0, bytesRead);
  } finally {
    await fh.close(); // Windows: an open handle blocks later deletes
  }
}

/** First `length` bytes (magic-number sniffing) without copying the whole frame. */
export function readImageHeaderSync(imagePath: string, length = 12): Buffer {
  const entry = typeof imagePath === 'string' ? store.get(keyOf(imagePath)) : undefined;
  if (entry) return Buffer.from(entry.data.subarray(0, length));
  const fd = fs.openSync(imagePath, 'r');
  try {
    const header = Buffer.alloc(length);
    const n = fs.readSync(fd, header, 0, length, 0);
    return header.subarray(0, n);
  } finally {
    try { fs.closeSync(fd); } catch { /* best effort */ }
  }
}
