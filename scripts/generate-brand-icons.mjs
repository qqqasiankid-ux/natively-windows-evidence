#!/usr/bin/env node
// Regenerate every shipped icon from the brand mark ("V" on the app's navy
// gradient). Source of truth: this file. The generated binaries are committed
// because electron-builder needs them at package time.
//
// macOS: .icns needs `iconutil`, which only exists on macOS. Windows .ico and
// the PNG set are written with sharp + a tiny ICO container on every platform;
// run this on macOS to refresh .icns, on either OS for the rest.
//
// Usage: node scripts/generate-brand-icons.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(ROOT, 'assets');

// Same automatic gradient as assets/app.icon/icon.json (extended-srgb values).
const GRADIENT_FROM = '#0c1c40';
const GRADIENT_TO = '#1b3b78';

/** The V mark, centred in a 1024 box. Shared by every output. */
const MARK_PATH = 'M 250 268 L 424 268 L 512 620 L 600 268 L 774 268 L 610 780 L 414 780 Z';

const markSvg = (size, fill = '#ffffff') => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">` +
    `<path d="${MARK_PATH}" fill="${fill}" stroke="${fill}" stroke-width="20" stroke-linejoin="round"/>` +
  '</svg>',
);

// Full-bleed art: the renderer's onboarding illustration and Windows tiles.
const iconSvg = (size) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">` +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      `<stop offset="0" stop-color="${GRADIENT_FROM}"/><stop offset="1" stop-color="${GRADIENT_TO}"/>` +
    '</linearGradient></defs>' +
    '<rect width="1024" height="1024" rx="224" fill="url(#g)"/>' +
    `<path d="${MARK_PATH}" fill="#ffffff" stroke="#ffffff" stroke-width="20" stroke-linejoin="round"/>` +
  '</svg>',
);

// Apple's icon grid: the opaque body is ~80.5% of the canvas with a transparent
// margin; setIcon() bitmaps carry +1% so the running Dock tile matches its
// neighbours (electron/utils/__tests__/macDockIconGrid2026_09_25.test.mjs).
const gridSvg = (size, bodyFraction = 0.805) => {
  // Geometry is in the 1024 viewBox; `size` only picks the raster resolution.
  const body = Math.round(1024 * bodyFraction);
  const inset = Math.round((1024 - body) / 2);
  const rx = Math.round(body * 0.2237);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">` +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
        `<stop offset="0" stop-color="${GRADIENT_FROM}"/><stop offset="1" stop-color="${GRADIENT_TO}"/>` +
      '</linearGradient></defs>' +
      `<rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="${rx}" fill="url(#g)"/>` +
      `<g transform="translate(${inset} ${inset}) scale(${body / 1024})">` +
        `<path d="${MARK_PATH}" fill="#ffffff" stroke="#ffffff" stroke-width="20" stroke-linejoin="round"/>` +
      '</g>' +
    '</svg>',
  );
};

const png = (svg) => sharp(svg).png({ compressionLevel: 9 }).toBuffer();

async function write(file, buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
  console.log(`[icons] ${path.relative(ROOT, file)}`);
}

/** ICO container with PNG payloads (Windows Vista+ reads these directly). */
async function writeIco(file, sizes) {
  const images = await Promise.all(sizes.map(async (size) => ({ size, data: await png(iconSvg(size)) })));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const entries = Buffer.alloc(16 * images.length);
  let offset = 6 + entries.length;
  images.forEach(({ size, data }, i) => {
    const e = i * 16;
    entries[e] = size >= 256 ? 0 : size; // 0 means 256
    entries[e + 1] = size >= 256 ? 0 : size;
    entries[e + 2] = 0; // palette
    entries[e + 3] = 0; // reserved
    entries.writeUInt16LE(1, e + 4); // planes
    entries.writeUInt16LE(32, e + 6); // bpp
    entries.writeUInt32LE(data.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  await write(file, Buffer.concat([header, entries, ...images.map((i) => i.data)]));
}

async function writeIcns(file) {
  if (process.platform !== 'darwin') {
    console.log('[icons] iconutil unavailable (not macOS) — skipped .icns');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vexl-iconset-'));
  const iconset = path.join(tmp, 'icon.iconset');
  fs.mkdirSync(iconset);
  const variants = [
    ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
  ];
  for (const [name, size] of variants) fs.writeFileSync(path.join(iconset, name), await png(gridSvg(size, 0.805)));
  try {
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', file], { stdio: 'pipe' });
    console.log(`[icons] ${path.relative(ROOT, file)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const sizes = [16, 32, 64, 128, 256, 512, 1024];
for (const size of sizes) await write(path.join(ASSETS, 'icons', 'png', `icon_${size}x${size}.png`), await png(iconSvg(size)));
await write(path.join(ASSETS, 'icon.png'), await png(iconSvg(1024)));
await write(path.join(ASSETS, 'icon-512.png'), await png(iconSvg(512)));
// The Icon Composer document keeps its gradient fill and shadow; only the mark layer is ours.
await write(path.join(ASSETS, 'app.icon', 'Assets', 'mark.png'), await png(markSvg(1024)));
// The running Dock tile: same art, +1% body so macOS draws it neighbour-sized.
await write(path.join(ASSETS, 'icons', 'mac', 'dock-icon.png'), await png(gridSvg(512, 0.805 * 1.01)));
await writeIco(path.join(ASSETS, 'icons', 'win', 'icon.ico'), [256, 128, 64, 48, 32, 16]);
await writeIcns(path.join(ASSETS, 'icon.icns'));
await writeIcns(path.join(ASSETS, 'natively.icns')); // filename is referenced by the DMG/extraResources
console.log('[icons] done');
