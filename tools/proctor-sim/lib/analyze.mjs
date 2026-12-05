// Pixel evidence for proctor-sim: show-vs-hide difference inside the overlay
// rectangle, in capture pixels. No app-reported numbers.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);

/** Extract one frame from OBS program output (the recording, not OBS's window). */
export function extractFrame(video, out, atSeconds = 0) {
  let ffmpeg = 'ffmpeg';
  try {
    const bundled = require('ffmpeg-static');
    if (bundled && fs.existsSync(bundled)) ffmpeg = bundled;
  } catch { /* system ffmpeg */ }
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(atSeconds), '-i', video, '-frames:v', '1', '-y', out], {
    stdio: 'pipe',
    timeout: 60_000,
  });
  if (!fs.existsSync(out) || fs.statSync(out).size === 0) throw new Error(`no frame at ${atSeconds}s in ${video}`);
  return out;
}

export async function loadRgb(file, crop) {
  let pipeline = sharp(file).removeAlpha();
  if (crop) pipeline = pipeline.extract({ left: crop.left ?? crop.x, top: crop.top ?? crop.y, width: crop.width, height: crop.height });
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** Scale a screen-point rect into a capture's pixel space (per image, never assumed). */
export function toPixels(rectPoints, imageWidth, displayWidthPoints) {
  const s = imageWidth / displayWidthPoints;
  return {
    x: Math.round(rectPoints.x * s),
    y: Math.round(rectPoints.y * s),
    width: Math.round(rectPoints.width * s),
    height: Math.round(rectPoints.height * s),
  };
}

/** Fraction of `rect` whose pixels changed by more than `threshold` on any channel. */
export function diffFraction(a, b, rect, threshold = 8) {
  if (a.width !== b.width || a.height !== b.height) {
    return { fraction: 0, changed: 0, area: 0, outsideChanged: 0, sizeMismatch: true };
  }
  const x0 = Math.max(0, Math.min(rect.x, a.width));
  const y0 = Math.max(0, Math.min(rect.y, a.height));
  const x1 = Math.max(x0, Math.min(rect.x + rect.width, a.width));
  const y1 = Math.max(y0, Math.min(rect.y + rect.height, a.height));
  const area = Math.max(1, (x1 - x0) * (y1 - y0));
  let changed = 0;
  let outsideChanged = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * a.channels;
      const d = Math.max(
        Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]),
        Math.abs(a.data[i + 2] - b.data[i + 2]),
      );
      if (d <= threshold) continue;
      if (x >= x0 && x < x1 && y >= y0 && y < y1) changed++;
      else outsideChanged++;
    }
  }
  return { fraction: changed / area, changed, area, outsideChanged, sizeMismatch: false };
}

export function stats(values) {
  const v = values.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const sum = v.reduce((s, n) => s + n, 0);
  const mean = sum / v.length;
  const variance = v.reduce((s, n) => s + (n - mean) ** 2, 0) / v.length;
  const at = (p) => v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
  return {
    n: v.length,
    mean,
    median: at(50),
    stdev: Math.sqrt(variance),
    min: v[0],
    max: v[v.length - 1],
    p95: at(95),
  };
}
