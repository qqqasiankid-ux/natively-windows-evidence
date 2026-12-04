// One-command setup tolerates non-blocking preflight warnings, never hard blockers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const script = path.join(root, 'scripts', 'preflight-doctor.mjs');

test('--warnings-ok exits 0 on warnings but not on hard blockers', () => {
  const r = spawnSync(process.execPath, [script, '--warnings-ok'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /PREFLIGHT: BLOCKED/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-preflight-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
    for (const f of ['preflight-doctor.mjs', 'preflight-lib.mjs']) fs.copyFileSync(path.join(root, 'scripts', f), path.join(tmp, 'scripts', f)); // the doctor imports its lib
    const blocked = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'preflight-doctor.mjs'), '--warnings-ok'], { cwd: tmp, encoding: 'utf8' });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stdout, /PREFLIGHT: BLOCKED/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
