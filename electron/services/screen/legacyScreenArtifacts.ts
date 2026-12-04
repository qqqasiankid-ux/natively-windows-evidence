// electron/services/screen/legacyScreenArtifacts.ts
//
// Older builds wrote screenshots to disk: <userData>/screenshots, <userData>/extra_screenshots,
// <tmp>/app-vision-optimized/*, <tmp>/app-ocr-*.png and <tmp>/ocr-*.png. Frames are in-memory
// only now (volatileImages.ts), so anything still there is residue from an older version or a
// crash. Called once at start-up: zero every file we own by name, then remove the directories.
//
// Only paths this app created are touched: two fixed directory names under userData, one fixed
// directory name under the temp dir, and temp files matching our exact prefixes.

import fs from 'node:fs';
import path from 'node:path';
import { secureWipeFile } from '../secureWipe';

const USER_DATA_DIRS = ['screenshots', 'extra_screenshots'] as const;
const TMP_DIR = 'app-vision-optimized';
const TMP_FILE_RES: RegExp[] = [
  /^app-ocr-[0-9a-f-]{36}\.png$/i,
  /^ocr-[0-9a-f-]{36}\.png$/i,
  /^app-vision-test-[0-9a-f-]{36}\.png$/i,
];

async function wipeDir(dir: string): Promise<number> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return 0; // not there: nothing to clean
  }
  let n = 0;
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() || e.isSymbolicLink()) {
      // A symlink is unlinked, never followed: secureWipeFile only zeroes regular files.
      if (await secureWipeFile(p)) n++;
    } else if (e.isDirectory()) {
      n += await wipeDir(p);
      await fs.promises.rmdir(p).catch(() => { /* not empty / in use */ });
    }
  }
  await fs.promises.rmdir(dir).catch(() => { /* not empty / in use */ });
  return n;
}

/** Returns how many residual files were wiped. Never throws. */
export async function purgeLegacyScreenArtifacts(userDataDir: string, tmpDir: string): Promise<number> {
  let n = 0;
  try {
    for (const name of USER_DATA_DIRS) n += await wipeDir(path.join(userDataDir, name));
    n += await wipeDir(path.join(tmpDir, TMP_DIR));
    let names: string[] = [];
    try { names = await fs.promises.readdir(tmpDir); } catch { /* tmp unreadable */ }
    for (const name of names) {
      if (TMP_FILE_RES.some((re) => re.test(name)) && (await secureWipeFile(path.join(tmpDir, name)))) n++;
    }
  } catch { /* best effort */ }
  return n;
}
