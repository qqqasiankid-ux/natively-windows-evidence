// Image / prompt token model for the screen-token replay benchmark.
//
// Pure functions, no I/O. Formulas are the vendors' published rules, fetched
// 2026-12-03 (URLs in README.md). They are ESTIMATES of billed input tokens, never
// measurements: no provider was called.

/** chars/4: the same rough estimate the app itself uses (estimateTokens). */
export const approxTokens = (chars) => Math.ceil(Math.max(0, chars) / 4);

/** Fit inside a (maxW x maxH) box keeping aspect ratio; never enlarge. */
export function fitInside(w, h, maxEdge) {
  const s = Math.min(1, maxEdge / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/** OpenAI tile rule (gpt-4o / gpt-4.1: base 85, tile 170; gpt-5.1: 70/140). detail high|auto. */
export function openAiTileTokens(w, h, { base = 85, tile = 170, detail = 'high' } = {}) {
  if (detail === 'low') return base;
  let { w: cw, h: ch } = fitInside(w, h, 2048);
  const short = Math.min(cw, ch);
  if (short > 768) {
    const s = 768 / short;
    cw = Math.floor(cw * s);
    ch = Math.floor(ch * s);
  }
  return base + tile * Math.ceil(cw / 512) * Math.ceil(ch / 512);
}

/**
 * OpenAI 32px-patch rule (gpt-5.2+ family): fit maxDim, shrink to the patch budget,
 * tokens = ceil(patches * multiplier). `auto` == `high` for gpt-5.4 (2048 / 2500),
 * == `original` for gpt-5.5+ (6000px / 10000 patches).
 */
export function openAiPatchTokens(w, h, { maxDim = 2048, patchBudget = 2500, multiplier = 1.2 } = {}) {
  let { w: cw, h: ch } = fitInside(w, h, maxDim);
  const patches = (a, b) => Math.ceil(a / 32) * Math.ceil(b / 32);
  if (patches(cw, ch) > patchBudget) {
    const shrink = Math.sqrt((32 * 32 * patchBudget) / (cw * ch));
    const adj = shrink * Math.min(
      Math.floor((cw * shrink) / 32) / ((cw * shrink) / 32),
      Math.floor((ch * shrink) / 32) / ((ch * shrink) / 32),
    );
    cw = Math.floor(cw * adj);
    ch = Math.floor(ch * adj);
  }
  return Math.ceil(patches(cw, ch) * multiplier);
}

/**
 * Anthropic 28px-patch rule: tokens = ceil(w/28) * ceil(h/28), after downscaling to the
 * largest size within the tier's long-edge and visual-token limits.
 * standard tier: 1568px / 1568 tokens; high-resolution (Claude 4.7+): 2576px / 4784.
 * The exact vendor resize rule lives in their vision-coordinates page; this binary
 * search reproduces the three vendor table rows (asserted in the test).
 */
export function anthropicPatchTokens(w, h, { maxLong = 1568, maxTokens = 1568 } = {}) {
  const tokens = (a, b) => Math.ceil(a / 28) * Math.ceil(b / 28);
  const ok = (a, b) => Math.max(a, b) <= maxLong && tokens(a, b) <= maxTokens;
  if (ok(w, h)) return tokens(w, h);
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (ok(Math.max(1, Math.floor(w * mid)), Math.max(1, Math.floor(h * mid)))) lo = mid; else hi = mid;
  }
  return tokens(Math.max(1, Math.floor(w * lo)), Math.max(1, Math.floor(h * lo)));
}

/** Legacy Anthropic rule quoted in older docs / the task brief: (w*h)/750, long edge <= 1568. */
export function anthropicLegacyTokens(w, h) {
  const { w: cw, h: ch } = fitInside(w, h, 1568);
  return Math.ceil((cw * ch) / 750);
}

/**
 * Gemini rule: 258 tokens when both sides <= 384, else 258 per tile, tile grid from
 * crop unit = floor(min(w,h)/1.5). The 256..768 clamp on the crop unit comes from older
 * docs (UNVERIFIED on the current page, which only gives the formula). Gemini 3's
 * `media_resolution` can set a different per-image budget; its numbers were not on the
 * fetched pages, so they are NOT modelled (UNVERIFIED).
 */
export function geminiTokens(w, h) {
  if (w <= 384 && h <= 384) return 258;
  const crop = Math.min(768, Math.max(256, Math.floor(Math.min(w, h) / 1.5)));
  return 258 * Math.ceil(w / crop) * Math.ceil(h / crop);
}

/** The provider rules the benchmark reports, keyed by short id. */
export const PROVIDER_RULES = {
  openai_gpt54: { label: 'OpenAI gpt-5.4 (auto=high, patch 2048/2500 x1.2)', fn: (w, h) => openAiPatchTokens(w, h) },
  openai_gpt55: { label: 'OpenAI gpt-5.5+ (auto=original, patch 6000/10000 x1.2)', fn: (w, h) => openAiPatchTokens(w, h, { maxDim: 6000, patchBudget: 10000 }) },
  openai_tile: { label: 'OpenAI gpt-4o/4.1 tiles (85 + 170/tile, high)', fn: (w, h) => openAiTileTokens(w, h) },
  openai_low: { label: 'OpenAI tile detail=low (85)', fn: (w, h) => openAiTileTokens(w, h, { detail: 'low' }) },
  claude_std: { label: 'Anthropic standard tier (28px patches, 1568px/1568tok)', fn: (w, h) => anthropicPatchTokens(w, h) },
  claude_hires: { label: 'Anthropic hi-res tier, Claude 4.7+ (2576px/4784tok)', fn: (w, h) => anthropicPatchTokens(w, h, { maxLong: 2576, maxTokens: 4784 }) },
  claude_legacy: { label: 'Anthropic legacy (w*h)/750, long edge<=1568', fn: anthropicLegacyTokens },
  gemini: { label: 'Gemini (258/tile, crop=min/1.5)', fn: geminiTokens },
};

/** The three the benchmark headlines: the app's default OpenAI + Claude vision models and Gemini. */
export const HEADLINE_PROVIDERS = ['openai_gpt54', 'claude_std', 'gemini'];

export const imageTokens = (providerId, w, h) => PROVIDER_RULES[providerId].fn(w, h);

/** Real ImageOptimizer profiles (electron/services/screen/ImageOptimizer.ts:69-74). */
export const OPTIMIZER_PROFILES = {
  fast: { edge: 1024, quality: 78 },
  balanced: { edge: 1280, quality: 85 },
  technical: { edge: 1536, quality: 88 },
  best: { edge: 1920, quality: 90 },
};

/** What the optimizer would output for a source of (w,h): fit inside the profile edge, no enlargement. */
export const profileDims = (profile, w, h) => fitInside(w, h, OPTIMIZER_PROFILES[profile].edge);

/**
 * Per-call image-token CEILING of a profile: the worst case over EVERY shape the optimizer can
 * emit (long edge <= profile edge, any short side). A scan, not a few aspect ratios: Gemini's
 * tile rule makes a thin wide crop (1280x300) cost MORE than the full 1280x720 frame.
 */
export function profileCeiling(providerId, profile) {
  const e = OPTIMIZER_PROFILES[profile].edge;
  let max = 0;
  for (let short = 1; short <= e; short += 4) max = Math.max(max, imageTokens(providerId, e, short));
  return max;
}
