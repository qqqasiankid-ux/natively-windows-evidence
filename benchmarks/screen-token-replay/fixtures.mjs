// Deterministic synthetic screen sessions, generated IN MEMORY (never committed).
//
// Everything is derived from one seeded PRNG, so a (scenario, size, frames, seed) tuple
// always yields byte-identical PNGs. Frames look like screens to the change gate (flat
// UI, text-like bars, a photo-like noisy panel so PNG decode cost is realistic) but are
// not real screens. The caller writes them to disk ONLY under /tmp/audit.
//
// Each frame carries ground truth: `real` = a viewer would say the screen's content
// changed since the previous frame (a duplicate is clock/caret/codec noise only), and
// `version` = how many real changes happened so far (staleness accounting).

import sharp from 'sharp';

/** mulberry32: tiny seeded PRNG, 32-bit state, returns floats in [0,1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const THEMES = [
  { bg: [244, 244, 246], bar: [232, 232, 236], side: [225, 227, 232], ink: [40, 44, 52], box: [255, 255, 255] },
  { bg: [30, 31, 36], bar: [24, 25, 29], side: [37, 39, 46], ink: [200, 205, 215], box: [48, 50, 58] },
  { bg: [250, 246, 238], bar: [236, 230, 218], side: [240, 232, 218], ink: [70, 52, 38], box: [255, 252, 246] },
];

class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.buf = Buffer.alloc(w * h * 3);
  }

  rect(x, y, w, h, color) {
    const x0 = Math.max(0, Math.round(x)), x1 = Math.min(this.w, Math.round(x + w));
    const y0 = Math.max(0, Math.round(y)), y1 = Math.min(this.h, Math.round(y + h));
    if (x1 <= x0) return;
    const c = Buffer.from(color);
    for (let yy = y0; yy < y1; yy++) this.buf.fill(c, (yy * this.w + x0) * 3, (yy * this.w + x1) * 3);
  }
}

/** One scene: chrome + sidebar + editor of text-like bars + a static photo-like panel. */
function makeScene(w, h, variant, rng) {
  const u = h / 1080;
  const th = THEMES[variant % THEMES.length];
  const c = new Canvas(w, h);
  c.rect(0, 0, w, h, th.bg);
  c.rect(0, 0, w, 24 * u, th.bar);
  c.rect(0, 24 * u, 220 * u, h, th.side);
  // The editor stops at 64% of the width so the photo-like panel on the right is never wiped by a line redraw.
  const ed = { x: 240 * u, y: 48 * u, w: w * 0.64 - 240 * u, h: h - 72 * u, lineH: Math.max(4, Math.round(22 * u)) };
  ed.lines = Math.floor(ed.h / ed.lineH);
  // Static photo-like panel (wallpaper / video thumbnail): smooth gradient + seeded noise.
  const px = Math.round(w * 0.66), py = Math.round(h * 0.12), pw = Math.round(w * 0.32), ph = Math.round(h * 0.7);
  for (let y = py; y < py + ph; y++) {
    for (let x = px; x < px + pw; x++) {
      const o = (y * w + x) * 3;
      const g = 90 + ((x - px) / pw) * 90 + ((y - py) / ph) * 40;
      c.buf[o] = clamp8(g + (rng() - 0.5) * 60);
      c.buf[o + 1] = clamp8(g * 0.9 + (rng() - 0.5) * 60);
      c.buf[o + 2] = clamp8(g * 0.8 + (rng() - 0.5) * 60);
    }
  }
  const scene = { c, th, u, ed, nextLine: 0, w, h, variant, rev: 0 };
  for (let i = 0; i < ed.lines; i++) drawLine(scene, i, rng, 0.7);
  scene.nextLine = ed.lines;
  return scene;
}

const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

/** A text-like line: indent + words as bars. `maxFrac` = longest the line may be (0..1 of the editor width). */
function drawLine(scene, lineIdx, rng, maxFrac) {
  const { c, th, u, ed } = scene;
  const y = ed.y + lineIdx * ed.lineH;
  c.rect(ed.x, y, ed.w, ed.lineH, th.bg); // clear the row first
  let x = ed.x + Math.floor(rng() * 4) * 28 * u;
  const limit = ed.x + ed.w * maxFrac;
  while (x < limit) {
    const bw = (24 + rng() * 90) * u;
    if (x + bw > limit) break;
    c.rect(x, y + 4 * u, bw, Math.max(2, 12 * u), th.ink);
    x += bw + 10 * u;
  }
}

/** Menubar clock + caret + sparse +/-2 level codec noise: pixel-different, visually identical. */
function noiseFrame(scene, rng, i) {
  const { c, th, u, w, h, ed } = scene;
  const cx = w - 96 * u, cy = 4 * u;
  c.rect(cx, cy, 80 * u, 16 * u, th.bar);
  for (let d = 0; d < 4; d++) for (let b = 0; b < 3; b++) if (rng() < 0.6) c.rect(cx + d * 20 * u, cy + b * 5 * u, 12 * u, 3 * u, th.ink);
  const caretLine = Math.min(ed.lines - 1, 3);
  c.rect(ed.x - 6 * u, ed.y + caretLine * ed.lineH + 3 * u, 2 * u, 14 * u, i % 2 ? th.ink : th.bg);
  const n = Math.floor((w * h) / 2000);
  for (let k = 0; k < n; k++) {
    const o = Math.floor(rng() * w * h) * 3 + Math.floor(rng() * 3);
    c.buf[o] = clamp8(c.buf[o] + (rng() < 0.5 ? -2 : 2));
  }
}

function scrollUp(scene, lines, rng) {
  const { c, ed } = scene;
  const dy = lines * ed.lineH, rowBytes = Math.round(ed.w) * 3, x0 = Math.round(ed.x) * 3;
  for (let y = Math.round(ed.y); y + dy < Math.round(ed.y + ed.h); y++) {
    c.buf.copy(c.buf, y * c.w * 3 + x0, (y + dy) * c.w * 3 + x0, (y + dy) * c.w * 3 + x0 + rowBytes);
  }
  for (let i = 0; i < lines; i++) drawLine(scene, ed.lines - 1 - i, rng, 0.7);
}

function openDialog(scene, rng) {
  const { c, th, u, w, h } = scene;
  const dw = w * 0.36, dh = h * 0.24, dx = (w - dw) / 2, dy = (h - dh) / 2;
  // Save the region the dialog AND its 2u border cover, so closing restores the screen exactly.
  const pad = Math.ceil(2 * u) + 1;
  const rx = Math.max(0, Math.round(dx) - pad), ry = Math.max(0, Math.round(dy) - pad);
  const rw = Math.min(w - rx, Math.round(dw) + 2 * pad), rh = Math.min(h - ry, Math.round(dh) + 2 * pad);
  const saved = Buffer.alloc(rw * rh * 3);
  for (let y = 0; y < rh; y++) c.buf.copy(saved, y * rw * 3, ((ry + y) * w + rx) * 3, ((ry + y) * w + rx + rw) * 3);
  c.rect(dx - 2 * u, dy - 2 * u, dw + 4 * u, dh + 4 * u, th.ink);
  c.rect(dx, dy, dw, dh, th.box);
  for (let i = 0; i < 4; i++) c.rect(dx + 16 * u, dy + (16 + i * 30) * u, (80 + rng() * (dw / u - 140)) * u, 12 * u, th.ink);
  c.rect(dx + dw - 110 * u, dy + dh - 40 * u, 90 * u, 24 * u, th.ink);
  return { rx, ry, rw, rh, saved };
}

function closeDialog(scene, d) {
  const { c, w } = scene;
  for (let y = 0; y < d.rh; y++) d.saved.copy(c.buf, ((d.ry + y) * w + d.rx) * 3, y * d.rw * 3, (y + 1) * d.rw * 3);
}

export const SCENARIOS = ['static', 'static_noise', 'periodic_change', 'typing', 'scroll', 'window_switch', 'dialog_burst', 'mixed'];
/**
 * Tray scenarios: `frames` counts REQUESTS, each carrying a tray of K captures (the attachment
 * tray, chronological). tray_duplicates: K captures of one screen (odd requests byte-identical,
 * even requests noisy); the screen really changes every 10 requests. tray_mixed: K=5 where one
 * capture per request shows a dialog (a distinct screen). The tray itself is what
 * collapseNearDuplicateFrames sees.
 */
export const TRAY_SCENARIOS = ['tray_duplicates', 'tray_duplicates_k3', 'tray_mixed'];
export const trayK = (name) => (name === 'tray_duplicates_k3' ? 3 : 5);

/** Which ops happen at frame i: [{op, ...}]. Pure data so the plan is inspectable. */
function planFor(name, frames) {
  const plan = Array.from({ length: frames }, () => []);
  const at = (i, op) => { if (i < frames) plan[i].push(op); };
  switch (name) {
    case 'static': for (let i = 1; i < frames; i++) at(i, { op: 'repeat' }); break;
    case 'tray_duplicates': case 'tray_duplicates_k3': case 'tray_mixed': {
      const K = trayK(name);
      for (let c = 0; c < frames; c++) {
        const r = Math.floor(c / K), k = c % K;
        if (k === 0 && r > 0 && r % 10 === 0) at(c, { op: 'switch', variant: [0, 1, 0, 2][(r / 10) % 4] });
        if (name !== 'tray_mixed' && r % 2 === 1 && k > 0) at(c, { op: 'repeat' }); // byte-identical captures
        else at(c, { op: 'noise' });
        if (name === 'tray_mixed' && k === (r * 3 + 1) % K) { // this capture shows a dialog; the next one does not
          at(c, { op: 'dialog' });
          at(c + 1, { op: 'undialog' });
        }
      }
      break;
    }
    case 'static_noise': for (let i = 0; i < frames; i++) at(i, { op: 'noise' }); break;
    case 'periodic_change':
      for (let i = 0; i < frames; i++) { at(i, { op: 'noise' }); if (i > 0 && i % 10 === 0) at(i, { op: 'lines', n: 3, frac: 0.7 }); }
      break;
    case 'typing':
      for (let i = 0; i < frames; i++) { at(i, { op: 'noise' }); if (i > 0 && i % 4 === 0) at(i, { op: 'lines', n: 1, frac: 0.3 }); }
      break;
    case 'scroll':
      for (let i = 0; i < frames; i++) { at(i, { op: 'noise' }); if (i > 0) at(i, { op: 'scroll', n: 3 }); }
      break;
    case 'window_switch':
      for (let i = 0; i < frames; i++) { at(i, { op: 'noise' }); if (i > 0 && i % 6 === 0) at(i, { op: 'switch', variant: [0, 1, 0, 2][(i / 6) % 4] }); }
      break;
    case 'dialog_burst':
      for (let i = 0; i < frames; i++) at(i, { op: 'noise' });
      for (let k = 8; k + 5 < frames; k += 16) { at(k, { op: 'dialog' }); at(k + 5, { op: 'undialog' }); }
      break;
    case 'mixed': {
      for (let i = 0; i < frames; i++) at(i, { op: 'noise' });
      const f = (x) => Math.floor((x * frames) / 60); // positions scale with the frame count
      at(f(20), { op: 'lines', n: 2, frac: 0.7 });
      at(f(28), { op: 'dialog' });
      at(f(33), { op: 'undialog' });
      for (let i = f(34); i < f(40); i++) at(i, { op: 'scroll', n: 3 });
      at(f(40), { op: 'switch', variant: 1 });
      at(f(51), { op: 'switch', variant: 0 });
      break;
    }
    default: throw new Error(`unknown scenario: ${name}`);
  }
  return plan;
}

const REAL_OPS = new Set(['lines', 'scroll', 'switch', 'dialog', 'undialog']);
const isTray = (name) => TRAY_SCENARIOS.includes(name);

/**
 * Generate a scenario. Returns { name, width, height, frames: [{ png, real, version, ops }] }.
 * `png` is an encoded PNG Buffer (what captureWithDesktopCapturer writes).
 */
export async function generateScenario(name, { width = 1920, height = 1080, frames: framesOrRequests = 60, seed = 1337 } = {}) {
  const rng = mulberry32(seed);
  const K = isTray(name) ? trayK(name) : 1;
  const frames = framesOrRequests * K; // tray scenarios: the argument counts requests
  const plan = planFor(name, frames);
  const scenes = new Map();
  const sceneFor = (v) => {
    if (!scenes.has(v)) scenes.set(v, makeScene(width, height, v, mulberry32(seed + 1000 + v)));
    return scenes.get(v);
  };
  let scene = sceneFor(0);
  let dialog = null;
  let dialogSeq = 0;
  let version = 0;
  const out = [];
  const pending = [];
  const encode = (buf) => sharp(buf, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 1 }).toBuffer();
  let lastEncode = null;
  for (let i = 0; i < frames; i++) {
    let real = i === 0;
    for (const step of plan[i]) {
      if (REAL_OPS.has(step.op)) real = true;
      if (step.op === 'noise') noiseFrame(scene, rng, i);
      else if (step.op === 'lines') { for (let k = 0; k < step.n; k++) { drawLine(scene, scene.nextLine++ % scene.ed.lines, rng, step.frac); } scene.rev++; }
      else if (step.op === 'scroll') { scrollUp(scene, step.n, rng); scene.rev++; }
      else if (step.op === 'switch') { scene = sceneFor(step.variant); }
      else if (step.op === 'dialog') { dialog = openDialog(scene, rng); dialogSeq++; }
      else if (step.op === 'undialog' && dialog) { closeDialog(scene, dialog); dialog = null; }
    }
    if (real) version++;
    // `state` names the screen a viewer sees: two frames with the same state are the same screen
    // (a revisited window, a closed dialog), whatever happened in between. Ground truth for "did
    // collapsing drop a real change".
    const state = `${scene.variant}:${scene.rev}${dialog ? `:d${dialogSeq}` : ''}`;
    const frame = { png: null, real, version, state, ops: plan[i].map((s) => s.op) };
    out.push(frame);
    if (plan[i].some((s) => s.op === 'repeat') && lastEncode) {
      // Pixel-identical capture: shares the previous encode (same bytes => same sha256, like a real static screen).
      pending.push(lastEncode.then((p) => { frame.png = p; }));
    } else {
      lastEncode = encode(Buffer.from(scene.c.buf));
      pending.push(lastEncode.then((p) => { frame.png = p; }));
    }
    if (pending.length >= 8) await Promise.all(pending.splice(0));
  }
  await Promise.all(pending);
  const result = { name, width, height, frames: out };
  if (K > 1) {
    result.K = K;
    result.requests = Array.from({ length: framesOrRequests }, (_, r) => Array.from({ length: K }, (_, k) => r * K + k));
  }
  return result;
}
