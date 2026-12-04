# R33 — ReDoS hardening in diagram source policy (Round 2)

Builds on R32. Objective stays active; this round = one concrete, verified,
minimal security + zero-errors patch.

## Reproduce → Isolate

`npm run test:lib` baseline (round 1) had pre-existing failures; two were in
`src/lib/diagram/__tests__/visualBlocks.test.mjs`:

- `no pattern here is worse than linear on a run of one character, at the size cap`
  (asserts <400ms on macOS / <3000ms Win32; observed ~1000–1400ms, quadratic)
- parent `source policy: ordinary diagrams are drawn as written`

Failing input family: `flowchart LR\n    a -->|` + one repeated char (space, `(`,
`[`, `{`, `|`, `"`, `-`, `<`, `x`, `;`, `%`) × ~7960 + `b`. `checkDiagramSource`
is applied to **untrusted diagram source** (model output rendered in the
overlay), so superlinear backtracking = ReDoS / UI freeze.

### Root causes found (in `src/lib/diagram/diagramPolicy.mjs`)

1. `text.replace(/\s+$/, '')` (in `checkDiagramSource`) — `\s+$` backtracks
   O(n²) over a long whitespace run; observed ~750ms on ~8k input even with no
   trailing whitespace match.
2. `isPlaceholderDiagram` flowchart branch:
   `withoutEdges.matchAll(/[\[({]+"([^"]+)"[\])}]+|[\[({]+([^"\[\](){}|]+)[\])}]+/g)`
   — unbounded `[\[({]+` / `[\])}]+` backtrack quadratically on a run of
   brackets before a non-closing char (observed ~990ms). Note the adjacent
   `\|[^|]*\|` edge regexes were already hardened in source; these node-label
   ones were not.

## Patch (additive-safe, minimal, no dependency, platform-independent JS)

- `text.replace(/\s+$/, '')` → `text.trimEnd()`. `trimEnd` is linear and trims
  the same JS-whitespace set; semantically equivalent.
- Bound the bracket runs: `[\[({]+` → `[\[({]{1,32}`, `[\])}]+` → `[\])}]{1,32}`
  on the node-label regexes only. Real shape nesting is shallow; caps
  backtracking to O(32·n). No change to accepted diagrams for non-pathological
  input. (`\|[^|]*\|` left as-is; already safe.)

## Verify (commands actually run)

- `node --experimental-strip-types --test src/lib/diagram/__tests__/visualBlocks.test.mjs`
  → **51/51** (was 50/51).
- `node --experimental-strip-types --test src/lib/diagram/__tests__/resolverPrecision.test.mjs src/lib/diagram/__tests__/diagramRequestI18n.test.mjs`
  → **393/393**.
- `npm run test:lib` → diagram failures **removed**; no NEW failures introduced.
  Remaining `test:lib` failures are **pre-existing & unrelated**, and timing
  tests are **flaky under full parallel load** (different names across runs,
  pass standalone). Persistent real ones: `banner: no meeting line under 90%
  used`; `the scan finds the strings it should` (`scan missed Welcome to
  Natively`); `every string the onboarding shows has a translation in all four
  languages`. Not touched this round.

## Cross-platform

Pure JS regex change; no `process.platform` branch; `\s`/`trimEnd` semantics
match on Windows + macOS. Win32 perf allowance (3000ms) unaffected. Reviewed
both branches; not physically executed. `Reviewed but not executed on macOS`;
`Reviewed but not executed on Windows`. No native dependency.

## Remaining risks

- Other regexes in `diagramPolicy.mjs` not exhaustively fuzzed for linearity;
  fix targeted the reproduced O(n²) sites only.
- Pre-existing i18n `test:lib` failures + timing flakiness remain (not this
  objective's screenshot/AI slice); not claimed as zero-errors.
- R32's larger gaps stand: screenshot disk persistence, dHash→live wiring,
  strict `max_tokens`, OCR-unblock, unified preflight doctor, cross-OS CI.
