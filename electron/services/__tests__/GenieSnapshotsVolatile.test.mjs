import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { saveGenieSnapshot, loadGenieSnapshot, listGenieSnapshots, clearGenieSnapshots } =
  await import(pathToFileURL(path.join(root, 'dist-electron/electron/genieSnapshots.js')).href);

test('genie snapshots are volatile memory copies and are wiped on clear', async () => {
  const key = 'test:volatile';
  const source = Buffer.from('screen pixels');
  await clearGenieSnapshots(key, true);
  assert.equal(await saveGenieSnapshot(key, source), true);

  const loaded = await loadGenieSnapshot(key);
  assert.ok(loaded);
  assert.notEqual(loaded, source);
  assert.deepEqual(loaded, source);
  source.fill(0);
  assert.equal((await loadGenieSnapshot(key))?.toString(), 'screen pixels');
  assert.deepEqual(await listGenieSnapshots(), [key]);

  const retained = await loadGenieSnapshot(key);
  await clearGenieSnapshots(key, true);
  assert.equal(await loadGenieSnapshot(key), null);
  assert.deepEqual(await listGenieSnapshots(), []);
  assert.ok(retained?.every((byte) => byte === 0), 'retained buffer is wiped on clear');
});
