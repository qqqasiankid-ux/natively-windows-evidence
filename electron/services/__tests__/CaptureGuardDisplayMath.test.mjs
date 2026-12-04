// DPI / multi-monitor coordinate transforms, table-driven. Pure: no Electron
// `screen`, so both platforms' layouts (macOS points / Windows DIPs) run on any
// host. Coordinates are Electron screen coordinates (DIPs); a thumbnail is a
// desktopCapturer image whose size may be 1x (logical) or native (scale x).
//
//  - ScreenshotHelper.computeThumbnailCrop   (imported from dist-electron)
//  - screenshotDisplay.ts                    (display preference / ordering)
//  - CropperWindowHelper pure helpers + the confirm path's validateBounds
//
// The "overhang" / "NaN" groups pin defects found in computeThumbnailCrop
// (left/top overhang kept the full width/height, off-screen-left returned a
// crop of the display's corner, NaN fields slipped past the caller's `<= 0`
// guard). They were fixed by the ScreenshotHelper owner and run RED against the
// pre-fix build.
//
// Run: npm run build:electron && node --test electron/services/__tests__/CaptureGuardDisplayMath.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron', p)).href;

// ---- fake electron for the Cropper helper ----------------------------------
let displays = [];
let cursor = { x: 0, y: 0 };
const ipc = new Map();
const fakeElectron = {
  app: { isPackaged: false, getAppPath: () => '/tmp', on: () => {}, once: () => {}, removeListener: () => {} },
  ipcMain: { on: (ch, fn) => ipc.set(ch, fn), removeListener: () => {} },
  globalShortcut: {},
  screen: {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: (p) => displays.reduce((a, b) => (dist2(p, b.bounds) < dist2(p, a.bounds) ? b : a)),
  },
  BrowserWindow: function () { throw new Error('not constructed'); },
};
const dist2 = (p, b) => {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width - 1));
  const dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height - 1));
  return dx * dx + dy * dy;
};
// ScreenshotHelper pulls in sharp (a real native binding), so it is loaded BEFORE
// the loader patch below, which stubs every `.node` file for the Cropper import.
const { computeThumbnailCrop } = await import(dist('ScreenshotHelper.js'));
const sd = await import(dist('screenshotDisplay.js'));
const origLoad = Module._load;
Module._load = function patched(request) {
  if (request === 'electron') return fakeElectron;
  if (request.endsWith('.node') || request.includes('native-module')) return {};
  return origLoad.apply(this, arguments);
};
const cropper = await import(dist('CropperWindowHelper.js'));
Module._load = origLoad;

const isEmpty = (c) => !(c.width > 0 && c.height > 0);
const D = (id, x, y, width, height, scaleFactor) => ({ id, bounds: { x, y, width, height }, scaleFactor });
// What desktopCapturer hands back for display d at density `r` (px per DIP).
const thumb = (d, r) => ({ width: Math.round(d.bounds.width * r), height: Math.round(d.bounds.height * r) });

// ---------------------------------------------------------------------------
describe('computeThumbnailCrop: scale factor x thumbnail density', () => {
  const display = D(1, 0, 0, 1280, 720, 1);
  const area = { x: 200, y: 100, width: 400, height: 300 };
  for (const scale of [1, 1.25, 1.5, 2, 3]) {
    for (const [label, r] of [['native', scale], ['1x logical', 1]]) {
      test(`scale ${scale}, ${label} thumbnail (ratio ${r})`, () => {
        assert.deepEqual(computeThumbnailCrop(thumb(display, r), display.bounds, area), {
          x: 200 * r, y: 100 * r, width: 400 * r, height: 300 * r,
        });
      });
    }
  }
  test('the same logical selection maps to the same content at every density', () => {
    const at = (r) => computeThumbnailCrop(thumb(display, r), display.bounds, area);
    for (const r of [1, 1.25, 1.5, 2, 3]) {
      const c = at(r);
      assert.equal(c.width / r, 400);
      assert.equal(c.height / r, 300);
    }
  });
  test('right/bottom edge selection stays inside the image (the old entire-screen bug)', () => {
    for (const r of [1, 2, 3]) {
      const t = thumb(display, r);
      const c = computeThumbnailCrop(t, display.bounds, { x: 1240, y: 680, width: 40, height: 40 });
      assert.ok(c.width > 0 && c.height > 0 && c.x + c.width <= t.width && c.y + c.height <= t.height);
    }
  });
});

// ---------------------------------------------------------------------------
describe('computeThumbnailCrop: multi-monitor layouts', () => {
  const PRIMARY = D(1, 0, 0, 1920, 1080, 1);
  const LEFT = D(2, -1920, 0, 1920, 1080, 1); // negative x origin
  const LEFT_HIDPI = D(3, -1280, 0, 1280, 720, 2);
  const ABOVE = D(4, 0, -1080, 1920, 1080, 1); // negative y origin
  const BELOW = D(5, 0, 1080, 1920, 1080, 1); // vertical stack
  const RIGHT_HIDPI = D(6, 1920, 0, 1280, 720, 2); // 1.0 + 2.0 mixed pair
  const OFFSET = D(7, 1920, 360, 1280, 720, 1);

  const CASES = [
    ['secondary left of primary (x<0), 1x', LEFT, 1, { x: -1000, y: 100, width: 400, height: 300 }, { x: 920, y: 100, width: 400, height: 300 }],
    ['secondary left of primary, 2x native', LEFT_HIDPI, 2, { x: -1200, y: 10, width: 100, height: 50 }, { x: 160, y: 20, width: 200, height: 100 }],
    ['secondary left of primary, 2x display returned as 1x', LEFT_HIDPI, 1, { x: -1200, y: 10, width: 100, height: 50 }, { x: 80, y: 10, width: 100, height: 50 }],
    ['secondary above primary (y<0)', ABOVE, 1, { x: 50, y: -200, width: 100, height: 100 }, { x: 50, y: 880, width: 100, height: 100 }],
    ['vertical stack, lower display', BELOW, 1, { x: 10, y: 1100, width: 20, height: 20 }, { x: 10, y: 20, width: 20, height: 20 }],
    ['mixed 1.0 + 2.0: selection on the 2.0 display', RIGHT_HIDPI, 2, { x: 2000, y: 100, width: 200, height: 100 }, { x: 160, y: 200, width: 400, height: 200 }],
    ['mixed 1.0 + 2.0: selection on the 1.0 display is unaffected by the neighbour', PRIMARY, 1, { x: 100, y: 100, width: 200, height: 100 }, { x: 100, y: 100, width: 200, height: 100 }],
    ['selection hugging a negative-origin display top-left corner', LEFT, 1, { x: -1920, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }],
  ];
  for (const [name, d, r, area, expected] of CASES) {
    test(name, () => assert.deepEqual(computeThumbnailCrop(thumb(d, r), d.bounds, area), expected));
  }

  test('a selection that only belongs to the OTHER display is empty here (vertical stack)', () => {
    const c = computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: 10, y: 1100, width: 20, height: 20 });
    assert.ok(isEmpty(c), JSON.stringify(c));
  });
  test('selection entirely right of / below the display is empty', () => {
    assert.ok(isEmpty(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: 5000, y: 0, width: 100, height: 100 })));
    assert.ok(isEmpty(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: 0, y: 5000, width: 100, height: 100 })));
  });

  describe('selection spanning two displays (each display gets the intersection, as getDisplaysIntersectingSelection passes it)', () => {
    const intersect = (a, b) => {
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
    };
    const area = { x: 1800, y: 100, width: 400, height: 100 };
    test('1.0 | 2.0 pair: pixel counts add up to the selection at each display density', () => {
      const a = computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, intersect(area, PRIMARY.bounds));
      const b = computeThumbnailCrop(thumb(RIGHT_HIDPI, 2), RIGHT_HIDPI.bounds, intersect(area, RIGHT_HIDPI.bounds));
      assert.deepEqual(a, { x: 1800, y: 100, width: 120, height: 100 });
      assert.deepEqual(b, { x: 0, y: 200, width: 560, height: 200 });
      assert.equal(a.width / 1 + b.width / 2, area.width);
    });
    test('raw selection against the display it overhangs on the RIGHT is clipped correctly', () => {
      assert.deepEqual(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, area), { x: 1800, y: 100, width: 120, height: 100 });
    });
  });

  describe('selection overhanging the LEFT/TOP edge of the display it is cropped against (was: origin clamped, width/height not shrunk)', () => {
    test('1.0 | 2.0 pair, selection crossing into the 2.0 display from the left (raw area, single-display path)', () => {
      const c = computeThumbnailCrop(thumb(RIGHT_HIDPI, 2), RIGHT_HIDPI.bounds, { x: 1800, y: 100, width: 400, height: 100 });
      assert.deepEqual(c, { x: 0, y: 200, width: 560, height: 200 });
    });
    test('offset display, selection crossing its TOP edge (cropper allows selecting into dead space)', () => {
      const c = computeThumbnailCrop(thumb(OFFSET, 1), OFFSET.bounds, { x: 2000, y: 300, width: 200, height: 200 });
      assert.deepEqual(c, { x: 80, y: 0, width: 200, height: 140 });
    });
    test('negative-origin display, selection overhanging its left edge', () => {
      const c = computeThumbnailCrop(thumb(LEFT, 1), LEFT.bounds, { x: -2020, y: 0, width: 300, height: 100 });
      assert.deepEqual(c, { x: 0, y: 0, width: 200, height: 100 });
    });
    test('selection entirely LEFT of / ABOVE the display must be empty, not a crop of its top-left corner', () => {
      assert.ok(isEmpty(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: -5000, y: 0, width: 100, height: 100 })));
      assert.ok(isEmpty(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: 0, y: -500, width: 100, height: 100 })));
      assert.ok(isEmpty(computeThumbnailCrop(thumb(PRIMARY, 1), PRIMARY.bounds, { x: -Infinity, y: 0, width: 100, height: 100 })));
    });
  });
});

// ---------------------------------------------------------------------------
describe('computeThumbnailCrop: degenerate input', () => {
  const B = { x: 0, y: 0, width: 1920, height: 1080 };
  const T = { width: 1920, height: 1080 };
  const inBounds = (c, t = T) => c.x >= 0 && c.y >= 0 && c.x + c.width <= t.width && c.y + c.height <= t.height;

  test('zero-size selection is empty (never the full screen)', () => {
    assert.ok(isEmpty(computeThumbnailCrop(T, B, { x: 10, y: 10, width: 0, height: 50 })));
    assert.ok(isEmpty(computeThumbnailCrop(T, B, { x: 10, y: 10, width: 50, height: 0 })));
    assert.ok(isEmpty(computeThumbnailCrop(T, B, { x: 10, y: 10, width: 0, height: 0 })));
  });
  test('zero-size thumbnail is empty', () => {
    assert.ok(isEmpty(computeThumbnailCrop({ width: 0, height: 0 }, B, { x: 10, y: 10, width: 50, height: 50 })));
  });
  test('negative-size selection is empty', () => {
    assert.ok(isEmpty(computeThumbnailCrop(T, B, { x: 100, y: 100, width: -50, height: 50 })));
  });
  test('Infinity width is clipped to the image, never beyond it', () => {
    const c = computeThumbnailCrop(T, B, { x: 10, y: 0, width: Infinity, height: 100 });
    assert.ok(inBounds(c), JSON.stringify(c));
  });
  test('Infinity origin is empty', () => {
    assert.ok(isEmpty(computeThumbnailCrop(T, B, { x: Infinity, y: 0, width: 10, height: 10 })));
  });
  test('absurd thumbnail/bounds ratio is clamped (x10), result stays inside the image', () => {
    const t = { width: 100000, height: 100000 };
    assert.ok(inBounds(computeThumbnailCrop(t, B, { x: 0, y: 0, width: 5000, height: 5000 }), t));
  });
  test('zero-size display bounds do not throw', () => {
    assert.doesNotThrow(() => computeThumbnailCrop(T, { x: 0, y: 0, width: 0, height: 0 }, { x: 1, y: 1, width: 5, height: 5 }));
  });
  test('NaN in the selection comes back EMPTY and finite (NaN <= 0 is false, so a NaN crop would slip past the caller\'s guard)', () => {
    for (const area of [{ x: NaN, y: 0, width: 10, height: 10 }, { x: 0, y: NaN, width: 10, height: 10 }, { x: 0, y: 0, width: NaN, height: 10 }, { x: 0, y: 0, width: 10, height: NaN }]) {
      const c = computeThumbnailCrop(T, B, area);
      assert.ok(isEmpty(c) || Object.values(c).every(Number.isFinite), `NaN leaked: ${JSON.stringify(c)}`);
      assert.ok(Object.values(c).every((v) => !Number.isNaN(v)), `NaN leaked: ${JSON.stringify(c)}`);
    }
  });
  test('property: any FINITE input yields a finite crop inside the image', () => {
    let seed = 1234567;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    for (let i = 0; i < 2000; i++) {
      const t = { width: Math.floor(rnd() * 8000), height: Math.floor(rnd() * 5000) };
      const b = { x: Math.floor(rnd() * 8000) - 4000, y: Math.floor(rnd() * 5000) - 2500, width: Math.floor(rnd() * 4000), height: Math.floor(rnd() * 2500) };
      const a = { x: rnd() * 12000 - 6000, y: rnd() * 8000 - 4000, width: rnd() * 6000 - 500, height: rnd() * 4000 - 500 };
      const c = computeThumbnailCrop(t, b, a);
      assert.ok(Object.values(c).every(Number.isFinite), JSON.stringify({ t, b, a, c }));
      assert.ok(c.width >= 0 && c.height >= 0 && inBounds(c, t), JSON.stringify({ t, b, a, c }));
    }
  });
});

// ---------------------------------------------------------------------------
describe('screenshotDisplay: preference, ordering, listing', () => {
  test('parseScreenshotDisplayPreference accepts only the three documented shapes', () => {
    const P = sd.parseScreenshotDisplayPreference;
    assert.equal(P('overlay'), 'overlay');
    assert.equal(P('cursor'), 'cursor');
    assert.equal(P('display:12'), 'display:12');
    assert.equal(P('display:-5'), 'display:-5');
    for (const bad of ['', 'display:', 'display:1.5', 'display:1e3', 'display: 5', 'DISPLAY:1', 'display:99999999999999999999', 'display:NaN', null, undefined, 7, {}, [], true]) {
      assert.equal(P(bad), 'overlay', `${String(bad)} must fall back to the default`);
    }
  });
  test('reading order: negative origin first, then vertical stack top to bottom, id breaks ties', () => {
    const left = D(5, -1920, 0, 1920, 1080, 1);
    const primary = D(1, 0, 0, 1920, 1080, 1);
    const below = D(9, 0, 1080, 1920, 1080, 1);
    const above = D(8, 0, -1080, 1920, 1080, 1);
    assert.deepEqual(sd.orderDisplays([below, primary, left, above]).map((d) => d.id), [5, 8, 1, 9]);
    assert.deepEqual(sd.orderDisplays([D(3, 0, 0, 10, 10, 1), D(2, 0, 0, 10, 10, 1)]).map((d) => d.id), [2, 3]);
  });
  test('listScreenshotDisplays: physical px per display, primary flagged, mixed DPI', () => {
    const list = sd.listScreenshotDisplays(
      [D(1, 0, 0, 1536, 864, 1.25), D(2, -1280, 0, 1280, 720, 2), D(3, 1536, 0, 1920, 1080, 1)],
      1,
    );
    assert.deepEqual(list.map((o) => [o.id, o.number, o.width, o.height, o.primary]), [
      [2, 1, 2560, 1440, false],
      [1, 2, 1920, 1080, true],
      [3, 3, 1920, 1080, false],
    ]);
  });
  test('fractional Windows scale: physical size is within 1px of the monitor\'s real resolution', () => {
    // 2560x1600 @150% reports 1707x1067 DIPs; 1707*1.5 = 2560.5 (cosmetic +-1px in the Settings label).
    const [o] = sd.listScreenshotDisplays([D(1, 0, 0, 1707, 1067, 1.5)], 1);
    assert.ok(Math.abs(o.width - 2560) <= 1 && Math.abs(o.height - 1600) <= 1, `${o.width}x${o.height}`);
  });
  test('resolveScreenshotDisplay: overlay/cursor/fixed, and an unplugged fixed screen falls back', () => {
    const a = D(1, 0, 0, 10, 10, 1), b = D(2, 10, 0, 10, 10, 1), c = D(3, -10, 0, 10, 10, 1);
    const R = sd.resolveScreenshotDisplay;
    assert.equal(R('overlay', [a, b, c], a, b), a);
    assert.equal(R('cursor', [a, b, c], a, b), b);
    assert.equal(R('display:3', [a, b, c], a, b), c);
    assert.equal(R('display:99', [a, b, c], a, b), a, 'unplugged monitor must not break the shortcut');
    assert.equal(R('display:3', [a, b], a, b), a);
  });
});

// ---------------------------------------------------------------------------
describe('CropperWindowHelper pure helpers', () => {
  const L = D(1, -1920, 0, 1920, 1080, 1);
  const P = D(2, 0, 0, 1920, 1080, 1);
  const HI = D(3, 1920, 0, 1280, 720, 2);

  test('planCropperCoverage: uniform scale spans every screen on both platforms (negative origin kept)', () => {
    for (const platform of ['darwin', 'win32']) {
      assert.deepEqual(cropper.planCropperCoverage([L, P], { x: 5, y: 5 }, platform), { bounds: { x: -1920, y: 0, width: 3840, height: 1080 }, displayId: null });
    }
  });
  test('planCropperCoverage: mixed scale -> win32 covers only the cursor screen; darwin still spans', () => {
    assert.deepEqual(cropper.planCropperCoverage([P, HI], { x: 2500, y: 100 }, 'win32'), { bounds: { ...HI.bounds }, displayId: 3 });
    assert.deepEqual(cropper.planCropperCoverage([P, HI], { x: 100, y: 100 }, 'win32'), { bounds: { ...P.bounds }, displayId: 2 });
    assert.equal(cropper.planCropperCoverage([P, HI], { x: 100, y: 100 }, 'darwin').displayId, null);
    assert.equal(cropper.planCropperCoverage([P, HI], { x: 100, y: 100 }, 'linux').displayId, null);
  });
  test('planCropperCoverage: cursor in a gap / NaN cursor still picks a screen; a lone display spans itself', () => {
    const FAR = D(4, 5000, 0, 1280, 720, 2);
    assert.equal(cropper.planCropperCoverage([P, FAR], { x: 4000, y: 100 }, 'win32').displayId, 4, 'nearest screen to a gap');
    assert.equal(cropper.planCropperCoverage([P, HI], { x: NaN, y: NaN }, 'win32').displayId, 2, 'NaN falls back to the first screen');
    assert.deepEqual(cropper.planCropperCoverage([HI], { x: 0, y: 0 }, 'win32'), { bounds: { ...HI.bounds }, displayId: null });
  });
  test('hasMixedScaleFactors / displayAtPoint', () => {
    assert.equal(cropper.hasMixedScaleFactors([]), false);
    assert.equal(cropper.hasMixedScaleFactors([P, L]), false);
    assert.equal(cropper.hasMixedScaleFactors([P, HI]), true);
    assert.equal(cropper.displayAtPoint([P, L], { x: -1, y: 0 }), L, 'x=-1 is on the left screen (right edge is exclusive)');
    assert.equal(cropper.displayAtPoint([P, L], { x: 0, y: 0 }), P);
  });
  test('intersectRect: overlap, containment, touching edges, zero size', () => {
    const r = cropper.intersectRect;
    assert.deepEqual(r({ x: -50, y: 0, width: 100, height: 10 }, { x: 0, y: 0, width: 1920, height: 1080 }), { x: 0, y: 0, width: 50, height: 10 });
    assert.deepEqual(r({ x: 5, y: 5, width: 10, height: 10 }, { x: 0, y: 0, width: 100, height: 100 }), { x: 5, y: 5, width: 10, height: 10 });
    assert.equal(r({ x: 100, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 100, height: 100 }), null);
    assert.equal(r({ x: 5, y: 5, width: 0, height: 10 }, { x: 0, y: 0, width: 100, height: 100 }), null);
  });
  test('hudPositionFor: window-local coordinates for a window at a negative origin', () => {
    const win = { x: -1920, y: 0, width: 3840, height: 1080 };
    assert.deepEqual(cropper.hudPositionFor([L, P], { x: -500, y: 400 }, win), { x: 960, y: 32 });
    assert.deepEqual(cropper.hudPositionFor([L, P], { x: 500, y: 400 }, win), { x: 2880, y: 32 });
  });
  test('buildCropperWindowSettings: darwin panel + larger-than-screen, win32 no panel, both unfocused-safe', () => {
    const b = { x: -1920, y: 0, width: 3840, height: 1080 };
    const mac = cropper.buildCropperWindowSettings(b, 'darwin');
    const win = cropper.buildCropperWindowSettings(b, 'win32');
    assert.equal(mac.type, 'panel');
    assert.equal(win.type, undefined);
    for (const s of [mac, win]) {
      assert.deepEqual([s.x, s.y, s.width, s.height], [-1920, 0, 3840, 1080]);
      assert.equal(s.show, false);
      assert.equal(s.skipTaskbar, true);
      assert.equal(s.enableLargerThanScreen, true);
    }
  });
});

// ---------------------------------------------------------------------------
describe('Cropper confirm path: window-local -> global -> validateBounds (negative origin, mixed DPI)', () => {
  function armed(layout, windowBounds, covered = null) {
    displays = layout;
    ipc.clear();
    const helper = new cropper.CropperWindowHelper();
    let result = 'unset';
    helper.cropperWindow = { isDestroyed: () => false, getBounds: () => windowBounds, setOpacity() {}, hide() {}, close() {} };
    helper.isWaitingForSelection = true;
    helper.coveredDisplayId = covered;
    helper.resolvePromise = (b) => { result = b; };
    return { confirm: (b) => { ipc.get('cropper-confirmed')({}, b); return result; }, helper, get result() { return result; } };
  }
  const TWO = [D(1, 0, 0, 1920, 1080, 1), D(2, -1920, 0, 1920, 1080, 1)];
  const WIN = { x: -1920, y: 0, width: 3840, height: 1080 };

  test('selection on the left (negative-x) screen maps to negative global coordinates', () => {
    const t = armed(TWO, WIN);
    assert.deepEqual(t.confirm({ x: 100, y: 100, width: 200, height: 200 }), { x: -1820, y: 100, width: 200, height: 200 });
  });
  test('selection spanning both screens is accepted', () => {
    const t = armed(TWO, WIN);
    assert.deepEqual(t.confirm({ x: 1800, y: 0, width: 400, height: 100 }), { x: -120, y: 0, width: 400, height: 100 });
  });
  test('selection beyond the virtual desktop is rejected (null), not clamped', () => {
    assert.equal(armed(TWO, WIN).confirm({ x: 3700, y: 0, width: 400, height: 100 }), null);
    assert.equal(armed(TWO, WIN).confirm({ x: 0, y: 1000, width: 100, height: 200 }), null);
  });
  test('NaN / Infinity / zero / tiny / non-numeric selections are rejected', () => {
    for (const bad of [
      { x: NaN, y: 0, width: 50, height: 50 }, { x: 0, y: 0, width: Infinity, height: 50 }, { x: 0, y: 0, width: 0, height: 50 },
      { x: 0, y: 0, width: 4, height: 4 }, { x: '0', y: 0, width: 50, height: 50 }, { x: 0, y: 0, width: -50, height: 50 }, null, 'x', { x: 1 },
    ]) {
      assert.equal(armed(TWO, WIN).confirm(bad), null, JSON.stringify(bad));
    }
  });
  test('mixed DPI, win32 single-screen coverage: a drag past the covered screen\'s edge is clipped to it', () => {
    const mixed = [D(1, 0, 0, 1707, 1067, 1.5), D(2, 1707, -442, 1920, 1080, 1)];
    const t = armed(mixed, { x: 1707, y: -442, width: 1920, height: 1080 }, 2);
    // local drag from (1800,100) overhangs the covered screen's right edge by 200
    assert.deepEqual(t.confirm({ x: 1800, y: 100, width: 400, height: 100 }), { x: 3507, y: -342, width: 120, height: 100 });
  });
  test('a drag entirely outside the covered screen is rejected', () => {
    const mixed = [D(1, 0, 0, 1707, 1067, 1.5), D(2, 1707, -442, 1920, 1080, 1)];
    const t = armed(mixed, { x: 1707, y: -442, width: 1920, height: 1080 }, 2);
    assert.equal(t.confirm({ x: -900, y: 100, width: 100, height: 100 }), null);
  });
});
