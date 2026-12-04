# R36 — quickHash resource-safety + single-command preflight doctor (Rounds 6–7)

Goal active. Two concrete verified minimal patches. (Round-5 workspace writes
were transiently blocked; re-applied here.)

## Patch A — `electron/services/screen/ImageHashService.ts` `quickHash`

Was `open → stat → read → close` **without `try/finally`**: a read error would
**leak the file handle** (Windows file-locking; on macOS fd exhaustion), and the
8 KB `firstChunk` was never zeroed. Now:
- `try { … hash.update(firstChunk) … return digest } finally { await
  fileHandle.close().catch(()=>{}); firstChunk.fill(0); }`
- hash **before** wiping; always close; zero sensitive buffer; keep MD5 output +
  `quickHash` API + outer `catch` remediation.

## Patch B — `scripts/preflight-doctor.mjs` + `package.json`

New plain-Node preflight (no Electron, no build; **Windows 10/11 + macOS**):
- Node `>=22.13.0` (`engines.node`) → **fail**; platform `darwin`/`win32` → ok,
  unknown → **warn** (not block); Win10 vs Win11 noted (needs Electron); macOS
  remediation (Screen Recording/Accessibility); Windows DPI/graphics note.
- `node_modules`, `package.json`, `package-lock.json` → fail/warn; `premium` +
  `natively-api` submodules → **warn** (not fatal; `NATIVELY_CORE_SMOKE`).
- **API key PRESENCE only** — known key *names*, **value never read/printed**;
  warn-not-block; keychain note; `.env` not read; explicit "not checked here".
- Clear remediation; exit **0** ok / **1** hard blocker / **2** warn.
- `package.json`: `"preflight": "node scripts/preflight-doctor.mjs"`;
  `"setup": "npm ci && npm run preflight"` (single-command setup). JSON valid.

## Verify (actually run)

- `node scripts/preflight-doctor.mjs` → `summary: 0 fail, 3 warn, 6 ok`,
  `PREFLIGHT: OK with warnings`, **exit 2**; `npm run preflight` same.
- `node -e JSON.parse(package.json)` → valid.
- `NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js` → success.
- `node --test ImageHashService.test.mjs` → **2/2**; (with PerceptualHash → 15/15).
- `npm run typecheck:electron` → no new errors (only pre-existing `premium`).

## Honesty / limits

- **Cannot verify** macOS Screen Recording/Accessibility, Windows DPI/graphics,
  or **API key validity** (minimal dry run needs Electron + provider + network).
  Preflight says so. Not reading/printing secrets. `Reviewed but not executed on
  macOS`; `Reviewed but not executed on Windows`.
- `npm run setup` not executed (`npm ci` needs network + spawn; sandbox `spawn
  EPERM`); script defined + `preflight` verified.
- No third-party telemetry/outbound check added (not provable statically).
- `test -w` flakiness observed transiently; re-applied. No regression → no revert.

## Objective status

Satisfies part 4 *partially*: single-command `setup`/`preflight`, remediation,
key-presence (not validity), permission honesty. Still NOT met overall: no-disk
volatile screenshots; strict `max_tokens`; OCR before vision; ROI auto-crop;
compact JSON; live metrics; full error-boundary/backoff/cancel audit;
capture-exclusion verification; zero-telemetry/outbound; secret/CVE; fault
injection Win10/11+macOS; cross-OS CI; pre-existing i18n + missing submodules.
