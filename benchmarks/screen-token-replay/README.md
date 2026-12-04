# screen-token-replay

Deterministic replay benchmark for the screen -> vision-LLM path. It answers three questions
without a network, an API key or a GUI:

1. How many tokens does a session cost today (baseline) versus the shipped within-request tray
   collapse (shipped) versus a cross-turn change gate (proposed, an upper bound that is not shipped)?
2. What is the per-call image-token ceiling of each optimizer profile?
3. Do the local stages (decode -> dHash -> crop -> resize/JPEG) fit in one second?

```
NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js      # builds dist-electron (once)
npm run bench:token-replay                                # 11 scenarios x baseline+proposed+shipped, 1080p, 60 frames/requests
node scripts/bench-token-replay.mjs --help                # flags: --frames --size --seed --scenarios
                                                          #   --strategies=baseline,proposed,shipped,batch_dedupe
                                                          #   --profile --no-roi --prepass --min-blocks --dhash
node --test electron/services/__tests__/TokenReplayBenchmark.test.mjs electron/services/__tests__/FrameChangeGate.test.mjs
```

## What is real, what is fake

| Real (built `dist-electron`)                                  | Fake / modelled                                         |
| ------------------------------------------------------------- | ------------------------------------------------------- |
| `ImageOptimizer` (sharp resize + mozjpeg, temp file)          | the provider: counts tokens, returns canned text        |
| `ScreenUnderstandingService` (sha256 cache, prompts, chain)   | token counts: vendors' published formulas (`tokenModel.mjs`) |
| `preparedJpeg` (the answer's upload JPEG, 1536px q80)         | prompt tokens: chars/4, answer system prompt = legacy base prompt length |
| `PerceptualHash` (dHash, `dedupeUnchangedFrames`)             | output tokens: assumed lengths (printed with the results) |
|                                                               | `ScreenshotDescriptionStore` (SQLite): an exact-sha256 `Set` |
|                                                               | frames: synthetic, seeded, generated in memory          |

Everything is an ESTIMATE of billed tokens. Nothing measures a provider's invoice.

## Strategies

* `baseline` - today: every capture is answered (image uploaded) and recorded
  (`transcribeScreenForMemory`), de-duplicated only by exact-bytes sha256 (record store,
  single-entry `ScreenUnderstandingService` cache). On tray scenarios every capture in the
  request's tray is uploaded.
* `shipped` - `electron/services/screen/FrameChangeGate.ts` `collapseNearDuplicateFrames`
  over each request's attachment tray: the NEWEST of every near-identical group is kept, older
  copies are dropped (dHash <= 6 bits AND < 8 changed 64x36 luma blocks AND mean luma within 2,
  against any already-kept frame). Within-request only; the answer and the record still run.
  On sequential scenarios (one capture per request) the collapse is a no-op, so the bench slides a
  5-capture tray over the scenario and reports what would be dropped and whether it was ever a
  different screen (`LOST`, must be 0).
* `proposed` - `changeGate.mjs`: a CROSS-TURN gate (skip the whole answer+record when the screen
  matches the last sent frame). The documented UPPER BOUND; it is NOT shipped (the repo pins that
  the record never takes a perceptual match). On tray scenarios it sees the newest capture only.
* `batch_dedupe` - `dedupeUnchangedFrames` (dHash threshold 0), the only dHash use in the app
  (`ProcessingHelper.processScreenshots`, not on the live answer path).

## Scenarios (ground truth `real` / `version` / `state` in `fixtures.mjs`)

Sequential (one capture per request): `static` (identical bytes), `static_noise` (clock tick +
caret blink + codec noise), `periodic_change`, `typing`, `scroll` (every frame real: the control),
`window_switch`, `dialog_burst`, `mixed`.

Tray (`--frames` counts REQUESTS, each carrying K captures, chronological): `tray_duplicates`
(K=5; odd requests byte-identical, even requests noisy; the screen really changes every 10
requests), `tray_duplicates_k3` (K=3), `tray_mixed` (K=5, one capture per tray shows a dialog).
`state` names the screen a viewer sees: equal states are the same screen even across a revisited
window or a closed dialog.

## What a tray reports (three numbers per provider rule)

* `attach` - image tokens of the images attached to the ANSWER call. A collapse of K identical
  captures is exactly (K-1)/K here.
* `screen` - every image plus the record call (its prompt and output). The record still reads the
  newest capture, so this is smaller than `attach`.
* `whole` - the whole turn (answer prompt + output + record). The answer prompt dominates a turn,
  so a within-request collapse moves this least. Cross-turn gating (`proposed`) is what moves it.

## Reading the output

* `miss` = real frames the strategy did not send. A gate that saves tokens by dropping real
  changes is a regression: watch this column first.
* `crit` latency = what the answer waits for (hash/gate + image prep); `tot` includes the
  record's work. `dRSS` is the strategy's high-water mark above its start (the first run after
  warm-up still absorbs allocator growth, so compare magnitudes, not decimals).
* `verdicts` in the JSON: (a) duplicates >= 70% fewer tokens (the cross-turn upper bound), (b) image
  tokens within the profile ceiling, (c) local p95 < 1 s, (d) the shipped collapse never drops a
  different screen, (e) tray_duplicates attachments shrink by >= (K-1)/K, (f) one collapse call < 1 s,
  (g) shipped images stay under the 1536 px ceiling. (c)/(f) exclude `desktopCapturer` and overlay IPC.

## Sources for the formulas (fetched 2026-12-03)

* OpenAI tiles / 32px patches: https://developers.openai.com/api/docs/guides/images-vision
* Anthropic 28px patches (standard 1568px/1568 tokens, hi-res 2576px/4784): https://platform.claude.com/docs/en/build-with-claude/vision
* Gemini 258/tile: https://ai.google.dev/gemini-api/docs/image-understanding
  (Gemini 3 `media_resolution` budgets and the 256..768 crop-unit clamp are NOT verified.)

## Disk

Frames and optimizer output go only under `/tmp/audit/token-replay` (override with
`NATIVELY_BENCH_DIR`; Windows defaults to `%TEMP%\natively-token-replay`) and are removed on exit.
Nothing screen-like is committed.
