// Replay engine for the screen -> vision-LLM token benchmark.
//
// It drives the REAL built modules (dist-electron) with a fake in-process provider:
//   - ImageOptimizer            (resize + mozjpeg re-encode, writes its temp file)
//   - ScreenUnderstandingService (hash, exact-bytes cache, prompts, fallback chain)
//   - preparedJpeg              (the JPEG the live ANSWER uploads; LLMHelper.processImage)
//   - PerceptualHash            (dHash primitives, dedupeUnchangedFrames)
// No network, no credentials: the provider only counts tokens with tokenModel.mjs.
//
// Disk: frames and optimizer output are written ONLY under `workDir` (default /tmp/audit/...)
// and removed afterwards.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import Module from 'node:module';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { GRID_W, GRID_H, DEFAULT_GATE, decideGate, roiRect } from './changeGate.mjs';
import { PROVIDER_RULES, HEADLINE_PROVIDERS, imageTokens, approxTokens, profileDims } from './tokenModel.mjs';
import { generateScenario, TRAY_SCENARIOS } from './fixtures.mjs';

/** Everything that is an assumption rather than a measurement. Printed with the results. */
export const DEFAULT_ASSUMPTIONS = Object.freeze({
  // Length of the legacy per-provider What-to-Answer base prompt (llm/prompts.ts), measured
  // at load time. The V3-composed prompt actually sent live was NOT measured here.
  answerSystemChars: 22407,
  // Speech window cap (SPEECH_WINDOW_MAX_CHARS 6000) -- history/screen text come on top. ASSUMED.
  answerUserChars: 6000,
  // Live answers p100 = 2530 chars (liveDeadlines.ts); typical ~900. ASSUMED.
  answerOutChars: 900,
  // Screen record is a verbatim JSON transcription, capped ~8000 chars in the ring. ASSUMED.
  recordOutChars: 4800,
});

export const ANSWER_JPEG = Object.freeze({ edge: 1536, quality: 80 }); // SCREEN_CAPTURE_JPEG (preparedJpeg.ts:27)

const percentile = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const stats = (arr) => ({
  n: arr.length,
  p50: round(percentile(arr, 50)),
  p95: round(percentile(arr, 95)),
  max: round(arr.length ? Math.max(...arr) : 0),
  mean: round(arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0),
});
const round = (n, d = 1) => Number(n.toFixed(d));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Load the built modules with `electron` stubbed. Call restore() when finished. */
export async function loadDist({ distRoot, userData }) {
  process.env.NATIVELY_TEST_USER_DATA = userData;
  const original = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { app: { getPath: () => userData, isPackaged: false } };
    return original.call(this, request, parent, isMain);
  };
  const imp = async (rel) => {
    const ns = await import(pathToFileURL(path.join(distRoot, rel)).href);
    return { ...ns.default, ...ns }; // CJS build: named exports and module.exports both resolve
  };
  const [PerceptualHash, ImageOptimizer, ScreenUnderstanding, preparedJpeg] = await Promise.all([
    imp('services/screen/PerceptualHash.js'),
    imp('services/screen/ImageOptimizer.js'),
    imp('services/screen/ScreenUnderstandingService.js'),
    imp('services/screen/preparedJpeg.js'),
  ]);
  // Present only in builds that ship the tray collapse / in-memory frame store.
  const optional = (rel) => imp(rel).catch(() => null);
  const [FrameChangeGate, volatile] = await Promise.all([optional('services/screen/FrameChangeGate.js'), optional('services/screen/volatileImages.js')]);
  let answerSystemChars = DEFAULT_ASSUMPTIONS.answerSystemChars;
  try { answerSystemChars = (await imp('llm/prompts.js')).OPENAI_WHAT_TO_ANSWER_PROMPT.length; } catch { /* keep default */ }
  return { PerceptualHash, ImageOptimizer, ScreenUnderstanding, preparedJpeg, FrameChangeGate, volatile, answerSystemChars, restore: () => { Module._load = original; } };
}

/** Silence the app modules' console.log (one line per understand()) while measuring. */
async function quiet(fn) {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
}

const KINDS = ['answer', 'record', 'prepass'];

function newTally() {
  const perKind = () => Object.fromEntries(Object.keys(PROVIDER_RULES).map((id) => [id, { image: 0, prompt: 0, output: 0 }]));
  return {
    calls: { answer: 0, record: 0, prepass: 0 }, imagesSent: 0, payloadBytes: 0,
    kinds: Object.fromEntries(KINDS.map((k) => [k, perKind()])),
    maxImageTokens: Object.fromEntries(Object.keys(PROVIDER_RULES).map((k) => [k, 0])), maxImagePx: { w: 0, h: 0 },
  };
}

/** One model call. `images` = every image in it ([{w,h,bytes}]); the prompt and output are charged once. */
function addCall(tally, kind, { images, w, h, bytes = 0, sysChars, userChars, outChars }) {
  const imgs = images ?? [{ w, h, bytes }];
  tally.calls[kind]++;
  for (const im of imgs) {
    tally.imagesSent++;
    tally.payloadBytes += im.bytes ?? 0;
    tally.maxImagePx = { w: Math.max(tally.maxImagePx.w, im.w), h: Math.max(tally.maxImagePx.h, im.h) };
  }
  for (const id of Object.keys(PROVIDER_RULES)) {
    const t = tally.kinds[kind][id];
    for (const im of imgs) {
      const img = imageTokens(id, im.w, im.h);
      t.image += img;
      tally.maxImageTokens[id] = Math.max(tally.maxImageTokens[id], img);
    }
    t.prompt += approxTokens(sysChars + userChars);
    t.output += approxTokens(outChars);
  }
}

const sumKinds = (tally, id, field) => KINDS.reduce((a, k) => a + tally.kinds[k][id][field], 0);

export const totalTokens = (tally, id) => sumKinds(tally, id, 'image') + sumKinds(tally, id, 'prompt') + sumKinds(tally, id, 'output');

/**
 * Per provider rule: `total` = the whole turn (answer + record [+ pre-pass]); `screen` = what the
 * screenshot itself costs (every image + the record call's prompt and output + pre-pass);
 * `attachImage` = the images attached to the ANSWER call (what the tray collapse removes).
 */
function tokenSummary(tally) {
  return Object.fromEntries(Object.keys(PROVIDER_RULES).map((id) => [id, {
    image: sumKinds(tally, id, 'image'), prompt: sumKinds(tally, id, 'prompt'), output: sumKinds(tally, id, 'output'),
    total: totalTokens(tally, id),
    screen: tally.kinds.answer[id].image + tally.kinds.record[id].image + tally.kinds.record[id].prompt + tally.kinds.record[id].output
      + tally.kinds.prepass[id].image + tally.kinds.prepass[id].prompt + tally.kinds.prepass[id].output,
    attachImage: tally.kinds.answer[id].image,
  }]));
}

/** Fake provider: records what the real chain handed it, returns a canned reply of the assumed size. */
function makeFakeProvider(calls, recordReply, answerReply) {
  return {
    id: 'fake-vision', displayName: 'fake', modelId: 'fake-1', isLocal: false, isConfigured: true,
    supportsVision: true, scopeAllowsScreenshots: true, hint: 'generic',
    invoke: async ({ optimized, systemPrompt, userPrompt }) => {
      calls.push({ w: optimized.width, h: optimized.height, bytes: optimized.byteSize, sysChars: systemPrompt.length, userChars: userPrompt.length });
      return /Return JSON only/.test(userPrompt) ? recordReply : answerReply;
    },
  };
}

/** Decode once, derive the dHash thumbnail and the 64x36 block grid from the same raw pixels. */
async function signature(png, P) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: 3 } };
  const small = (w, h) => sharp(data, raw).resize(w, h, { fit: 'fill' }).grayscale().removeAlpha().raw().toBuffer();
  const [g9, grid] = await Promise.all([small(P.DHASH_WIDTH, P.DHASH_HEIGHT), small(GRID_W, GRID_H)]);
  return { hash: P.dHashFromGrayscale9x8(g9), grid: new Uint8Array(grid), raw: data, info };
}

/**
 * Replay one scenario under one strategy. strategy = { name: 'baseline' | 'batch_dedupe' | 'proposed',
 * profile, gate, prepass }.
 */
export async function replayScenario(scenario, strategy, ctx) {
  if (!['baseline', 'batch_dedupe', 'proposed', 'cross_turn'].includes(strategy.name)) throw new Error(`replayScenario: unsupported strategy ${strategy.name}`);
  const { dist, workDir, assumptions } = ctx;
  const { PerceptualHash: P, ImageOptimizer, ScreenUnderstanding, preparedJpeg } = dist;
  const run = `${scenario.name}-${strategy.name}`;
  const shots = path.join(workDir, 'userData', 'screenshots');
  const optDir = path.join(workDir, 'optimized', run);
  await fsp.mkdir(shots, { recursive: true });
  const optimizer = new ImageOptimizer.ImageOptimizer(optDir);
  const service = new ScreenUnderstanding.ScreenUnderstandingService(optimizer);
  const calls = [];
  const recordReply = JSON.stringify({ screenType: 'ui', visibleSummary: 'synthetic', extractedText: 'x'.repeat(assumptions.recordOutChars), confidence: 0.9 });
  const answerReply = 'y'.repeat(assumptions.answerOutChars);
  const provider = makeFakeProvider(calls, recordReply, answerReply);
  const gate = { ...DEFAULT_GATE, ...(strategy.gate || {}) };
  const profile = strategy.profile || 'balanced';
  const qualityFor = { fast: { qualityMode: 'fast' }, balanced: { qualityMode: 'balanced' }, best: { qualityMode: 'best' }, technical: { qualityMode: 'balanced', modeTemplateType: 'technical-interview' } }[profile];

  const understand = (action, filePath) => service.understand({
    modeId: 'bench', userAction: action, ...qualityFor, imagePaths: [filePath],
    screenUnderstandingMode: 'vision_first',
    providerPolicy: { allowScreenshots: true, __providersOverride: [provider] },
  });
  // Emulates ScreenshotDescriptionStore (SQLite, unavailable here): same key, exact-bytes sha256.
  const store = new Set();

  const tally = newTally();
  const critical = [], total = [], gateMs = [], encodeMs = [];
  const reasons = {};
  let lastSent = null, sentSinceFull = 0, lastSentVersion = -1, staleRun = 0, maxStaleRun = 0, staleFrames = 0;
  let sentReal = 0, realFrames = 0, framesSent = 0;
  let peakRss = process.memoryUsage().rss;
  const startRss = peakRss, startCpu = process.cpuUsage(), startWall = performance.now();
  const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };

  const answerCall = (w, h, bytes) => addCall(tally, 'answer', { w, h, bytes, sysChars: assumptions.answerSystemChars, userChars: assumptions.answerUserChars, outChars: assumptions.answerOutChars });
  const recordCall = (c) => addCall(tally, 'record', { ...c, outChars: assumptions.recordOutChars });
  const prepassCall = (c) => addCall(tally, 'prepass', { ...c, outChars: assumptions.answerOutChars });

  /** What today's code does for one captured frame that reaches the model. */
  const currentBehaviour = async (filePath, png) => {
    const t0 = performance.now();
    const jpeg = await preparedJpeg.preparedJpeg(filePath, ANSWER_JPEG);
    const meta = await sharp(jpeg).metadata();
    answerCall(meta.width, meta.height, jpeg.length);
    jpeg.fill(0);
    let tCrit = performance.now() - t0;
    if (strategy.prepass) { // NATIVELY_SCREEN_PREPASS=on: single-entry exact-hash cache inside the service
      const n = calls.length;
      await quiet(() => understand('what_to_say', filePath));
      if (calls.length > n) prepassCall(calls[n]);
      tCrit = performance.now() - t0;
    }
    const sha = sha256(png);
    if (!store.has(sha)) {
      const n = calls.length;
      await quiet(() => understand('transcribe', filePath));
      if (calls.length > n) { recordCall(calls[n]); store.add(sha); }
    }
    return { critical: tCrit, total: performance.now() - t0 };
  };

  // Shipped cross-turn gate (gate 5): real product module, one reference per scope.
  const crossTurnGate = strategy.name === 'cross_turn'
    ? (dist.FrameChangeGate?.CrossTurnFrameGate ? new dist.FrameChangeGate.CrossTurnFrameGate() : null)
    : null;
  if (strategy.name === 'cross_turn' && !crossTurnGate) {
    throw new Error('this dist-electron build has no FrameChangeGate.CrossTurnFrameGate: rebuild');
  }

  let frames = scenario.frames;
  if (strategy.name === 'batch_dedupe') {
    // ProcessingHelper.processScreenshots(): dHash(threshold 0) + brightness dedupe over one request's paths.
    const paths = [];
    for (let i = 0; i < frames.length; i++) {
      const p = path.join(shots, `${run}-${i}.png`);
      await fsp.writeFile(p, frames[i].png);
      paths.push(p);
    }
    const t0 = performance.now();
    const kept = new Set(await P.dedupeUnchangedFrames(paths));
    gateMs.push((performance.now() - t0) / frames.length);
    ctx.batchPaths = paths;
    frames = frames.map((f, i) => ({ ...f, _keep: kept.has(paths[i]), _path: paths[i] }));
  }

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const filePath = f._path || path.join(shots, `${run}-${i}.png`);
    if (!f._path) await fsp.writeFile(filePath, f.png);
    if (f.real) realFrames++;
    let sent = true, frameCritical = 0, frameTotal = 0;

    if (strategy.name === 'baseline') {
      ({ critical: frameCritical, total: frameTotal } = await currentBehaviour(filePath, f.png));
    } else if (strategy.name === 'cross_turn') {
      const tg = performance.now();
      sent = await crossTurnGate.shouldSend('answer', filePath);
      const dg = performance.now() - tg;
      gateMs.push(dg);
      reasons[sent ? 'changed' : 'unchanged'] = (reasons[sent ? 'changed' : 'unchanged'] || 0) + 1;
      frameCritical = frameTotal = dg;
      if (sent) ({ critical: frameCritical, total: frameTotal } = await currentBehaviour(filePath, f.png));
    } else if (strategy.name === 'batch_dedupe') {
      sent = f._keep;
      if (sent) ({ critical: frameCritical, total: frameTotal } = await currentBehaviour(filePath, f.png));
    } else {
      const tg = performance.now();
      const sig = await signature(f.png, P);
      const verdict = decideGate(lastSent, sig, P.hammingDistance, gate);
      const dg = performance.now() - tg;
      gateMs.push(dg);
      reasons[verdict.reason] = (reasons[verdict.reason] || 0) + 1;
      sent = verdict.send;
      frameCritical = frameTotal = dg;
      if (sent) {
        const te = performance.now();
        const sha = sha256(f.png);
        const full = sentSinceFull === 0 || sentSinceFull >= gate.fullEvery;
        let rect = gate.roi && !full && verdict.bbox ? roiRect(verdict.bbox, sig.info.width, sig.info.height, gate) : null;
        if (rect) { // token-aware: a thin crop can cost MORE than the whole frame under Gemini's tile rule
          const cost = (d) => HEADLINE_PROVIDERS.reduce((a, p) => a + imageTokens(p, d.w, d.h), 0);
          if (cost(profileDims(profile, rect.width, rect.height)) > (1 - gate.roiMinSavings) * cost(profileDims(profile, sig.info.width, sig.info.height))) rect = null;
        }
        // Full-frame image shared by answer + record (same optimizer options + cache key as the chain).
        const opt = await optimizer.optimize(filePath, { profile, provider: 'generic', cacheKey: sha });
        let answerImg = { w: opt.width, h: opt.height, bytes: opt.byteSize };
        let cropOpt = null, cropPath = null;
        if (rect) {
          cropPath = path.join(shots, `${run}-${i}-roi.png`);
          await sharp(sig.raw, { raw: { width: sig.info.width, height: sig.info.height, channels: 3 } }).extract(rect).png({ compressionLevel: 1 }).toFile(cropPath);
          cropOpt = await optimizer.optimize(cropPath, { profile, provider: 'generic' });
          answerImg = { w: cropOpt.width, h: cropOpt.height, bytes: cropOpt.byteSize };
        }
        const encodeDone = performance.now();
        encodeMs.push(encodeDone - te);
        answerCall(answerImg.w, answerImg.h, answerImg.bytes);
        frameCritical = dg + (encodeDone - te);
        if (strategy.prepass) {
          const n = calls.length;
          await quiet(() => understand('what_to_say', filePath));
          if (calls.length > n) prepassCall(calls[n]);
        }
        if (!store.has(sha)) {
          const n = calls.length;
          await quiet(() => understand('transcribe', filePath)); // optimizer cache hit: no second encode
          if (calls.length > n) { recordCall(calls[n]); store.add(sha); }
        }
        frameTotal = dg + (performance.now() - te);
        await optimizer.cleanup(opt);
        if (cropOpt) await optimizer.cleanup(cropOpt);
        if (cropPath) await fsp.rm(cropPath, { force: true });
        sentSinceFull = rect ? sentSinceFull + 1 : 1;
        lastSent = { hash: sig.hash, grid: sig.grid };
      }
    }

    if (sent) {
      framesSent++;
      if (f.real) sentReal++;
      lastSentVersion = f.version;
    }
    critical.push(frameCritical);
    total.push(frameTotal);
    if (f.version !== lastSentVersion) { staleFrames++; staleRun++; maxStaleRun = Math.max(maxStaleRun, staleRun); } else staleRun = 0;
    if (!f._path) await fsp.rm(filePath, { force: true });
    sample();
  }
  if (ctx.batchPaths) { await Promise.all(ctx.batchPaths.map((p) => fsp.rm(p, { force: true }))); ctx.batchPaths = null; }
  await optimizer.cleanupAll();
  await fsp.rm(optDir, { recursive: true, force: true });

  const cpu = process.cpuUsage(startCpu);
  return {
    scenario: scenario.name, strategy: strategy.name, profile: strategy.name === 'proposed' ? profile : undefined,
    framesIn: frames.length, framesSent: framesSent, realFrames, sentReal, missedReal: realFrames - sentReal,
    staleFrames, maxStaleRun, calls: tally.calls, payloadBytes: tally.payloadBytes, maxImagePx: tally.maxImagePx,
    maxImageTokens: tally.maxImageTokens,
    tokens: tokenSummary(tally),
    gateReasons: reasons,
    latencyMs: { criticalPath: stats(critical), totalLocal: stats(total), gate: stats(gateMs), encode: stats(encodeMs) },
    rssDeltaMb: round((peakRss - startRss) / 1048576), cpuMs: round((cpu.user + cpu.system) / 1000), wallMs: round(performance.now() - startWall),
  };
}


// ── tray scenarios: a request carries K captures (the attachment tray) ───────────────────────

/** Frames live on disk under workDir (the optimizers read paths) AND in the app's in-memory store when the build has one. */
async function registerFrame(dist, dir, name, png) {
  const p = path.join(dir, `${name}.png`);
  await fsp.writeFile(p, png);
  dist.volatile?.putVolatileImage(p, png);
  return p;
}
async function releaseFrame(dist, p) {
  dist.volatile?.wipeVolatileImage(p);
  await fsp.rm(p, { force: true });
}

/** hashImageSet(): the record store's key for a set of attachments. */
const setKey = (shas) => (shas.length === 1 ? shas[0] : sha256([...shas].sort().join(':')));

/**
 * Replay a tray scenario. `baseline`: every capture in the tray is uploaded (each at the
 * answer's 1536/q80 JPEG) and the record reads the newest one. `shipped`: the same, after
 * collapseNearDuplicateFrames(tray). Reports tokens per provider rule split into the images
 * attached to the answer, the screen's whole cost, and the whole turn.
 */
export async function replayTrayScenario(scenario, strategy, ctx) {
  const { dist, workDir, assumptions } = ctx;
  const shipped = strategy.name === 'shipped';
  if (!shipped && strategy.name !== 'baseline') throw new Error(`replayTrayScenario: unsupported strategy ${strategy.name}`);
  if (shipped && !dist.FrameChangeGate) throw new Error('this dist-electron build has no FrameChangeGate.js: rebuild (NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js)');
  const { ImageOptimizer, ScreenUnderstanding, preparedJpeg, FrameChangeGate } = dist;
  const run = `${scenario.name}-${strategy.name}`;
  const shots = path.join(workDir, 'userData', 'screenshots');
  const optDir = path.join(workDir, 'optimized', run);
  await fsp.mkdir(shots, { recursive: true });
  const optimizer = new ImageOptimizer.ImageOptimizer(optDir);
  const service = new ScreenUnderstanding.ScreenUnderstandingService(optimizer);
  const calls = [];
  const provider = makeFakeProvider(calls,
    JSON.stringify({ screenType: 'ui', visibleSummary: 'synthetic', extractedText: 'x'.repeat(assumptions.recordOutChars), confidence: 0.9 }),
    'y'.repeat(assumptions.answerOutChars));
  const understand = (paths) => service.understand({
    modeId: 'bench', userAction: 'transcribe', qualityMode: 'balanced', imagePaths: paths,
    screenUnderstandingMode: 'vision_first', providerPolicy: { allowScreenshots: true, __providersOverride: [provider] },
  });
  const recordStore = new Set(); // emulates ScreenshotDescriptionStore (hashImageSet key)
  const tally = newTally();
  const collapseMs = [], critical = [], total = [];
  const droppedBy = { identical: 0, near: 0 };
  let captures = 0, attached = 0, dropped = 0, lost = 0, needed = 0;
  let peakRss = process.memoryUsage().rss;
  const startRss = peakRss, startCpu = process.cpuUsage(), startWall = performance.now();

  for (let r = 0; r < scenario.requests.length; r++) {
    const idxs = scenario.requests[r];
    const fr = idxs.map((i) => scenario.frames[i]);
    const paths = [], shaOf = new Map(), stateOf = new Map();
    for (let j = 0; j < fr.length; j++) {
      const p = await registerFrame(dist, shots, `${run}-${idxs[j]}`, fr[j].png);
      paths.push(p);
      shaOf.set(p, sha256(fr[j].png));
      stateOf.set(p, fr[j].state);
    }
    needed += new Set(fr.map((f) => f.state)).size;
    captures += paths.length;

    const t0 = performance.now();
    let send = paths;
    if (shipped) {
      const tc = performance.now();
      const res = await FrameChangeGate.collapseNearDuplicateFrames(paths);
      collapseMs.push(performance.now() - tc);
      send = res.kept;
      for (const d of res.dropped) {
        dropped++;
        droppedBy[d.reason]++;
        if (stateOf.get(d.path) !== stateOf.get(d.duplicateOf)) lost++; // collapsed away a DIFFERENT screen
      }
    }
    const images = [];
    for (const p of send) {
      const jpeg = await preparedJpeg.preparedJpeg(p, ANSWER_JPEG);
      const meta = await sharp(jpeg).metadata();
      images.push({ w: meta.width, h: meta.height, bytes: jpeg.length });
      jpeg.fill(0);
    }
    addCall(tally, 'answer', { images, sysChars: assumptions.answerSystemChars, userChars: assumptions.answerUserChars, outChars: assumptions.answerOutChars });
    attached += send.length;
    const tCrit = performance.now() - t0;
    const key = setKey(send.map((p) => shaOf.get(p)));
    if (!recordStore.has(key)) {
      const n = calls.length;
      await quiet(() => understand(send)); // reads the newest of `send`, like the app
      if (calls.length > n) { addCall(tally, 'record', { ...calls[n], outChars: assumptions.recordOutChars }); recordStore.add(key); }
    }
    critical.push(tCrit);
    total.push(performance.now() - t0);
    await Promise.all(paths.map((p) => releaseFrame(dist, p)));
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }
  await optimizer.cleanupAll();
  await fsp.rm(optDir, { recursive: true, force: true });
  const cpu = process.cpuUsage(startCpu);
  return {
    scenario: scenario.name, strategy: strategy.name, tray: scenario.K, requestsIn: scenario.requests.length,
    framesIn: captures, framesSent: attached, realFrames: needed, sentReal: attached - dropped, missedReal: lost,
    imagesAttached: attached, imagesDropped: dropped, droppedByReason: droppedBy, lostStates: lost, neededImages: needed,
    calls: tally.calls, payloadBytes: tally.payloadBytes, maxImagePx: tally.maxImagePx, maxImageTokens: tally.maxImageTokens,
    tokens: tokenSummary(tally), gateReasons: droppedBy,
    latencyMs: { criticalPath: stats(critical), totalLocal: stats(total), collapse: stats(collapseMs), gate: stats([]), encode: stats([]) },
    rssDeltaMb: round((peakRss - startRss) / 1048576), cpuMs: round((cpu.user + cpu.system) / 1000), wallMs: round(performance.now() - startWall),
  };
}

/**
 * `shipped` on a sequential scenario: each request carries ONE capture, so the collapse is a
 * no-op and costs what the baseline costs. What is worth measuring is whether it would ever drop a
 * real change: slide a 5-capture tray over the whole scenario (the worst case: a tray that is never
 * cleared) and check that every dropped frame shows the same screen as its keeper.
 */
export async function collapseSafety(scenario, ctx, K = 5) {
  const { dist, workDir } = ctx;
  if (!dist.FrameChangeGate) throw new Error('this dist-electron build has no FrameChangeGate.js: rebuild (NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js)');
  const shots = path.join(workDir, 'userData', 'screenshots');
  await fsp.mkdir(shots, { recursive: true });
  const paths = [];
  for (let i = 0; i < scenario.frames.length; i++) paths.push(await registerFrame(dist, shots, `${scenario.name}-safety-${i}`, scenario.frames[i].png));
  const stateOf = new Map(paths.map((p, i) => [p, scenario.frames[i].state]));
  const ms = [];
  const droppedBy = { identical: 0, near: 0 };
  let dropped = 0, lost = 0, newestKept = true, windows = 0;
  try {
    for (let end = 2; end <= paths.length; end++) {
      const win = paths.slice(Math.max(0, end - K), end);
      const t = performance.now();
      const res = await dist.FrameChangeGate.collapseNearDuplicateFrames(win);
      ms.push(performance.now() - t);
      windows++;
      if (!res.kept.includes(win[win.length - 1])) newestKept = false;
      for (const d of res.dropped) {
        dropped++;
        droppedBy[d.reason]++;
        if (stateOf.get(d.path) !== stateOf.get(d.duplicateOf)) lost++;
      }
    }
  } finally {
    await Promise.all(paths.map((p) => releaseFrame(dist, p)));
  }
  return {
    scenario: scenario.name, strategy: 'shipped', safety: true, tray: K, framesIn: paths.length, windows,
    imagesDropped: dropped, droppedByReason: droppedBy, lostStates: lost, missedReal: lost, newestAlwaysKept: newestKept,
    latencyMs: { collapse: stats(ms) },
  };
}

/** A tray scenario seen one request at a time through its NEWEST capture (what a cross-turn gate sees). */
function newestPerRequest(scenario) {
  let prev = null, version = 0;
  const frames = scenario.requests.map((r) => {
    const f = scenario.frames[r[r.length - 1]];
    const real = f.state !== prev;
    prev = f.state;
    if (real) version++;
    return { ...f, real, version };
  });
  return { name: scenario.name, width: scenario.width, height: scenario.height, frames };
}

const reduction = (base, prop) => (base === 0 ? 0 : round((1 - prop / base) * 100));

/** Run every (scenario x strategy) and compute the before/after deltas. */
export async function runBenchmark({ dist, workDir, scenarios, strategies, size, frames, seed, assumptions = DEFAULT_ASSUMPTIONS, onProgress = () => {} }) {
  const ctx = { dist, workDir, assumptions: { ...assumptions, answerSystemChars: dist.answerSystemChars ?? assumptions.answerSystemChars } };
  const rows = [];
  { // warm-up (sharp/libvips init, JIT, mozjpeg) so the first measured scenario is not charged for it
    const warm = await generateScenario('static_noise', { width: size.width, height: size.height, frames: 3, seed });
    for (const strategy of strategies) {
      if (strategy.name === 'shipped') await collapseSafety(warm, ctx);
      else await replayScenario(warm, strategy, ctx);
    }
  }
  for (const name of scenarios) {
    const scenario = await generateScenario(name, { width: size.width, height: size.height, frames, seed });
    const byStrategy = {};
    const tray = TRAY_SCENARIOS.includes(name);
    for (const strategy of strategies) {
      onProgress(`${name} / ${strategy.name}`);
      if (global.gc) global.gc();
      if (tray) {
        if (strategy.name === 'baseline' || strategy.name === 'shipped') byStrategy[strategy.name] = await replayTrayScenario(scenario, strategy, ctx);
        else if (strategy.name === 'proposed' || strategy.name === 'cross_turn') byStrategy[strategy.name] = await replayScenario(newestPerRequest(scenario), strategy, ctx); // cross-turn: upper bound / shipped gate
      } else if (strategy.name === 'shipped') byStrategy.shipped = await collapseSafety(scenario, ctx);
      else byStrategy[strategy.name] = await replayScenario(scenario, strategy, ctx);
    }
    const base = byStrategy.baseline;
    const delta = {};
    if (base) {
      for (const [sname, res] of Object.entries(byStrategy)) {
        if (sname === 'baseline' || !res.tokens) continue;
        const per = (field) => Object.fromEntries(Object.keys(PROVIDER_RULES).map((id) => [id, reduction(base.tokens[id][field], res.tokens[id][field])]));
        delta[sname] = {
          imagesSaved: base.calls.answer + base.calls.record - (res.calls.answer + res.calls.record),
          tokenReductionPct: per('total'), // the whole turn
          screenTokenReductionPct: per('screen'), // images + the record call
          attachImageReductionPct: per('attachImage'), // images attached to the answer
          imageTokenReductionPct: per('image'),
        };
      }
    }
    rows.push({ scenario: name, ...byStrategy, delta });
  }
  return { size, frames, seed, assumptions: ctx.assumptions, strategies: strategies.map((s) => ({ name: s.name, profile: s.profile, gate: s.gate })), rows };
}

const pad = (v, n) => String(v).padStart(n);
const padR = (v, n) => String(v).padEnd(n);

/** Plain-text tables for the CLI / report. */
export function formatTables(result, providers = HEADLINE_PROVIDERS) {
  const out = [];
  const strategies = result.strategies.map((s) => s.name);
  const cell = (row, s) => row[s];
  out.push(`size ${result.size.width}x${result.size.height}, ${result.frames} frames (tray scenarios: requests) per scenario, seed ${result.seed}`);
  out.push('');
  out.push('WHOLE-TURN TOKENS  (answer + record: input image+prompt + assumed output; ESTIMATES from published formulas, no provider was called)');
  out.push('  in = captures, sent = images attached to the answer (tray scenarios) or answered captures, real = distinct screens that had to be sent, miss = real changes NOT sent');
  out.push(padR('scenario', 20) + padR('strategy', 13) + pad('in', 5) + pad('sent', 5) + pad('real', 5) + pad('miss', 5) + providers.map((p) => pad(p, 14)).join('') + providers.map((p) => pad('red% ' + p.slice(0, 6), 14)).join(''));
  for (const row of result.rows) {
    for (const s of strategies) {
      const r = cell(row, s);
      if (!r || !r.tokens) continue;
      const d = row.delta[s];
      out.push(padR(row.scenario, 20) + padR(s, 13) + pad(r.framesIn, 5) + pad(r.framesSent, 5) + pad(r.realFrames, 5) + pad(r.missedReal, 5)
        + providers.map((p) => pad(r.tokens[p].total, 14)).join('')
        + providers.map((p) => pad(d ? d.tokenReductionPct[p] + '%' : '-', 14)).join(''));
    }
  }
  const trayRows = result.rows.filter((row) => strategies.some((s) => cell(row, s)?.tray && cell(row, s).tokens));
  if (trayRows.length) {
    out.push('');
    out.push('TRAY SCENARIOS: reduction vs baseline by what is counted  (attach = images attached to the answer; screen = every image + the record call; whole = the whole turn)');
    out.push(padR('scenario', 20) + padR('strategy', 11) + pad('K', 3) + pad('attached', 9) + providers.map((p) => pad(`${p.slice(0, 6)} attach/screen/whole %`, 30)).join(''));
    for (const row of trayRows) {
      for (const s of strategies) {
        const r = cell(row, s), d = row.delta[s];
        if (!r || !r.tokens || !d) continue;
        out.push(padR(row.scenario, 20) + padR(s, 11) + pad(r.tray ?? '-', 3) + pad(r.imagesAttached ?? r.framesSent, 9)
          + providers.map((p) => pad(`${d.attachImageReductionPct[p]} / ${d.screenTokenReductionPct[p]} / ${d.tokenReductionPct[p]}`, 30)).join(''));
      }
    }
  }
  out.push('');
  out.push('LOCAL LATENCY ms per capture/request (decode -> hash/grid -> [crop] -> resize/JPEG encode), RSS delta, CPU');
  out.push(padR('scenario', 20) + padR('strategy', 13) + pad('crit p50', 9) + pad('crit p95', 9) + pad('tot p50', 8) + pad('tot p95', 8) + pad('tot max', 8) + pad('dRSS MB', 8) + pad('cpu ms', 8) + pad('payloadKB', 10) + pad('maxImgPx', 11));
  for (const row of result.rows) {
    for (const s of strategies) {
      const r = cell(row, s);
      if (!r || !r.tokens) continue;
      out.push(padR(row.scenario, 20) + padR(s, 13) + pad(r.latencyMs.criticalPath.p50, 9) + pad(r.latencyMs.criticalPath.p95, 9) + pad(r.latencyMs.totalLocal.p50, 8) + pad(r.latencyMs.totalLocal.p95, 8) + pad(r.latencyMs.totalLocal.max, 8) + pad(r.rssDeltaMb, 8) + pad(r.cpuMs, 8) + pad(Math.round(r.payloadBytes / 1024), 10) + pad(`${r.maxImagePx.w}x${r.maxImagePx.h}`, 11));
    }
  }
  const shippedRows = result.rows.filter((row) => cell(row, 'shipped'));
  if (shippedRows.length) {
    out.push('');
    out.push('SHIPPED tray collapse (collapseNearDuplicateFrames): latency of ONE collapse call and what it dropped');
    out.push('  tray scenarios: the real per-request tray; sequential scenarios: a 5-capture tray slid over the whole scenario (never cleared = worst case)');
    out.push(padR('scenario', 20) + pad('K', 3) + pad('calls', 7) + pad('dropped', 8) + pad('identical', 10) + pad('near', 6) + pad('LOST', 6) + pad('p50 ms', 8) + pad('p95 ms', 8) + pad('max ms', 8));
    for (const row of shippedRows) {
      const r = row.shipped;
      out.push(padR(row.scenario, 20) + pad(r.tray ?? '-', 3) + pad(r.windows ?? r.requestsIn, 7) + pad(r.imagesDropped, 8) + pad(r.droppedByReason.identical, 10) + pad(r.droppedByReason.near, 6) + pad(r.lostStates, 6) + pad(r.latencyMs.collapse.p50, 8) + pad(r.latencyMs.collapse.p95, 8) + pad(r.latencyMs.collapse.max, 8));
    }
    out.push('  LOST = a dropped frame that showed a DIFFERENT screen than the frame that replaced it (ground truth from the fixture); must be 0');
  }
  return out.join('\n');
}
