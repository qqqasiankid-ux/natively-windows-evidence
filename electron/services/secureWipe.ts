// secureWipe.ts — zero sensitive buffers + securely remove temp files.
//
// Objective: captured frames strictly volatile; zero buffers after use; no
// sensitive payloads left on disk. `ScreenshotHelper`/`ImageOptimizer` may
// transiently create files; callers can wipe a returned Buffer in place and
// securely remove any temp path. NOT a guarantee that nothing was ever written
// (that requires the in-memory pipeline); it minimizes residual data.
//
// Platform-independent Node `fs`. On Windows an open handle would block
// unlink; callers must close handles first. Best-effort; never throws.

import fs from 'node:fs';
import { wipeVolatileImage } from './screen/volatileImages';

/** Zero a Buffer in place. Returns the same buffer. */
export function zeroBuffer(buf: Buffer | Uint8Array | null | undefined): void {
  try { buf?.fill(0); } catch { /* never throw from wipe */ }
}

/**
 * Best-effort secure delete of a regular file: overwrite contents with zeros,
 * then unlink. Returns true if the path is gone afterwards. Never throws.
 * Caveat: on journaling/COW filesystems (APFS, NTFS) overwritten bytes may
 * persist in free space; the real fix is not writing sensitive data to disk.
 */
export async function secureWipeFile(filePath: string): Promise<boolean> {
  if (wipeVolatileImage(filePath)) return true; // in-memory frame: zeroed and forgotten, no file ever existed
  try {
    const stat = await fs.promises.stat(filePath);
    if (stat.isFile()) {
      // open r+, zero in chunks, fsync, close
      const fh = await fs.promises.open(filePath, 'r+');
      try {
        const size = stat.size;
        if (size > 0) {
          const chunk = Buffer.alloc(Math.min(1 << 20, size), 0);
          let off = 0;
          while (off < size) {
            const n = Math.min(chunk.length, size - off);
            await fh.write(chunk, 0, n, off);
            off += n;
          }
          await fh.sync().catch(() => { /* best effort */ });
        }
      } finally {
        await fh.close().catch(() => { /* already closed */ });
      }
    }
  } catch { /* already gone / unwritable -> still try unlink */ }
  try { await fs.promises.unlink(filePath); } catch { /* already gone */ }
  try { await fs.promises.access(filePath); return false; } catch { return true; }
}

/** Sync best-effort zero + unlink. Never throws. */
export function secureWipeFileSync(filePath: string): boolean {
  if (wipeVolatileImage(filePath)) return true; // in-memory frame: zeroed and forgotten, no file ever existed
  try {
    const stat = fs.statSync(filePath);
    if (stat.isFile() && stat.size > 0) {
      const fd = fs.openSync(filePath, 'r+');
      try {
        const chunk = Buffer.alloc(Math.min(1 << 20, stat.size), 0);
        let off = 0;
        while (off < stat.size) { const n = Math.min(chunk.length, stat.size - off); fs.writeSync(fd, chunk, 0, n, off); off += n; }
        try { fs.fsyncSync(fd); } catch { /* best effort */ }
      } finally { try { fs.closeSync(fd); } catch { /* already closed */ } }
    }
  } catch { /* try unlink anyway */ }
  try { fs.unlinkSync(filePath); } catch { /* already gone */ }
  return !fs.existsSync(filePath);
}
