import { test, expect, type Locator, type Page } from './fixtures';
import { fileURLToPath } from 'node:url';

// Print placement, measured in pixels (2026-12, printer management wave).
// printLayout is the one geometry the print path (printer.ts#printCanvas),
// the dialog preview (PrintPreview) and the print-then-cut handoff share;
// the unit tests pin its arithmetic. This spec pins what the old print path
// got wrong on real sheets — the artwork was printed unscaled (1 px = 1 mm,
// cropped) whenever Print Prep was on, 'fill' and 'actual' never scaled —
// by measuring the sheet the browser actually renders in both places:
//
//   - a 400 × 300 px document (tests/e2e/fixtures/print-sheet.vstudio.json,
//     two solid rectangles) is printed on A4 portrait with a 10 mm margin in
//     each scaling mode; the rectangles are located by colour in a
//     screenshot of the preview and of the print iframe's page (made
//     visible, window.print stubbed) and converted back to sheet mm;
//   - 'fit' shrinks the page into the box, 'actual' prints 1:1 (96 px to the
//     inch), 'fill' grows it and the box really clips — the orange rectangle
//     is cut at the box's left edge, the blue one at its right edge;
//   - the Press prep preset grows the sheet around the trim box and keeps
//     the artwork centred in it, with marks drawn in the grown margin.
//
// Expected positions are the layout rules spelled out here from the fixture
// constants — not imported from the app — so a change in printLayout that
// moves a rectangle on the sheet fails this spec, not just a unit test.

type Rgb = [number, number, number];
type MmRect = { x: number; y: number; w: number; h: number };
type Blob = { x0: number; y0: number; x1: number; y1: number; n: number };

const PROJECT = fileURLToPath(new URL('./fixtures/print-sheet.vstudio.json', import.meta.url));
const OPEN_INPUT = 'input[type="file"][accept=".svg,.json"]';

/** The fixture document, px. */
const DOC = { w: 400, h: 300 };
// In document px as fabric places them: `left`/`top` in the JSON are the
// stroke-inclusive box, so the fill sits half a (1 px) stroke further in.
const RECTS: Record<'orange' | 'blue', MmRect> = {
  orange: { x: 40.5, y: 40.5, w: 120, h: 80 },
  blue: { x: 220.5, y: 140.5, w: 120, h: 100 },
};
const COLOR: Record<'orange' | 'blue', Rgb> = { orange: [255, 128, 0], blue: [0, 128, 255] };
/** Document px → mm: the canvas is authored at 96 dpi. */
const PX_MM = 25.4 / 96;
const A4 = { w: 210, h: 297 };
const MARGIN = 10;
/** The box without prep: the page inside its margin. */
const BOX: MmRect = { x: MARGIN, y: MARGIN, w: A4.w - 2 * MARGIN, h: A4.h - 2 * MARGIN };
/** Press prep: 3 mm bleed + the 12 mm the marks need on every side. */
const PRESS_OFFSET = 15;
const PRESS_BOX: MmRect = { x: PRESS_OFFSET, y: PRESS_OFFSET, w: A4.w, h: A4.h };
const PRESS_SHEET = { w: A4.w + 2 * PRESS_OFFSET, h: A4.h + 2 * PRESS_OFFSET };

type Fit = 'fit' | 'actual' | 'fill';

/** Sheet mm per document px for a scaling mode. */
function scaleFor(fit: Fit, box: MmRect): number {
  if (fit === 'actual') return PX_MM;
  return fit === 'fill' ? Math.max(box.w / DOC.w, box.h / DOC.h) : Math.min(box.w / DOC.w, box.h / DOC.h);
}

/** Where a scaling mode lands the document's rectangles, sheet mm, centred
 *  in the box — and what remains of them after the box clips. */
function placed(fit: Fit, box: MmRect): Record<'orange' | 'blue', MmRect | null> {
  const s = scaleFor(fit, box);
  const ax = box.x + (box.w - DOC.w * s) / 2;
  const ay = box.y + (box.h - DOC.h * s) / 2;
  const clip = (r: MmRect): MmRect | null => {
    const x = Math.max(r.x, box.x), y = Math.max(r.y, box.y);
    const x1 = Math.min(r.x + r.w, box.x + box.w), y1 = Math.min(r.y + r.h, box.y + box.h);
    return x1 - x <= 0 || y1 - y <= 0 ? null : { x, y, w: x1 - x, h: y1 - y };
  };
  const out = {} as Record<'orange' | 'blue', MmRect | null>;
  for (const name of ['orange', 'blue'] as const) {
    const r = RECTS[name];
    out[name] = clip({ x: ax + r.x * s, y: ay + r.y * s, w: r.w * s, h: r.h * s });
  }
  return out;
}

function printDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Print', exact: true });
}

async function bootWithProject(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('toolbar', { name: 'Tools' })).toBeVisible();
  await page.locator(OPEN_INPUT).setInputFiles(PROJECT);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('toolbar', { name: 'Output actions' }).getByRole('button', { name: 'Print…', exact: true }).click();
  const dialog = printDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole('img', { name: 'Print preview' })).toBeVisible();
}

/** window.print stands still in every frame — the print iframe included. */
async function stubPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { print: () => void; __printed?: boolean };
    w.print = () => { w.__printed = true; };
  });
}

/** Bounding boxes (screenshot px) of the pixels near each colour. */
async function colorBlobs(page: Page, png: Buffer, colors: Record<string, Rgb>): Promise<Record<string, Blob | null>> {
  return page.evaluate(async ({ b64, colors: wanted }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const out: Record<string, Blob | null> = {};
    for (const [name, [r, g, b]] of Object.entries(wanted)) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          // near-pure pixels: white paper is 127 away, and ClearType text
          // fringes (the page-info strip) land in the high 80s
          if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 72) {
            n++;
            if (x < x0) x0 = x;
            if (y < y0) y0 = y;
            if (x > x1) x1 = x;
            if (y > y1) y1 = y;
          }
        }
      }
      out[name] = n > 0 ? { x0, y0, x1, y1, n } : null;
    }
    return out;
  }, { b64: png.toString('base64'), colors });
}

/** The preview's rectangles in sheet mm: the preview SVG is the whole sheet
 *  (`xMidYMid meet`), so its element box maps onto the sheet's viewBox. */
async function previewRects(page: Page, sheet: { w: number; h: number }): Promise<Record<'orange' | 'blue', MmRect | null>> {
  const preview = printDialog(page).getByRole('img', { name: 'Print preview' });
  const el = (await preview.boundingBox())!;
  const s = Math.min(el.width / sheet.w, el.height / sheet.h);
  const ox = (el.width - sheet.w * s) / 2;
  const oy = (el.height - sheet.h * s) / 2;
  const found = await colorBlobs(page, await preview.screenshot(), COLOR);
  const mm = (b: Blob | null): MmRect | null =>
    b ? { x: (b.x0 - ox) / s, y: (b.y0 - oy) / s, w: (b.x1 + 1 - b.x0) / s, h: (b.y1 + 1 - b.y0) / s } : null;
  return { orange: mm(found.orange), blue: mm(found.blue) };
}

/** The printed sheet's rectangles in sheet mm. The hidden print iframe is
 *  made visible for a moment so its page can be screenshotted; the `.page`
 *  div is the sheet (with prep) or the box (without — its top-left is
 *  `originMm` into the sheet), sized in CSS mm. */
async function printRects(page: Page, pageMm: { w: number; h: number }, originMm: MmRect): Promise<Record<'orange' | 'blue', MmRect | null> & { pxPerMm: number }> {
  const iframe = page.locator('iframe').last();
  await iframe.evaluate((el) => {
    el.style.left = '0';
    el.style.top = '0';
    el.style.width = '1200px';
    el.style.height = '1600px';
    el.style.zIndex = '99999';
    el.style.background = '#fff';
  });
  const sheet = iframe.contentFrame()!.locator('.page');
  await expect(sheet).toBeVisible();
  const box = (await sheet.boundingBox())!;
  const s = box.width / pageMm.w;
  const found = await colorBlobs(page, await sheet.screenshot(), COLOR);
  const mm = (b: Blob | null): MmRect | null =>
    b ? { x: originMm.x + b.x0 / s, y: originMm.y + b.y0 / s, w: (b.x1 + 1 - b.x0) / s, h: (b.y1 + 1 - b.y0) / s } : null;
  return { orange: mm(found.orange), blue: mm(found.blue), pxPerMm: s };
}

function expectNear(actual: MmRect | null, expected: MmRect | null, tolerance: number, what: string): void {
  if (expected === null) {
    expect(actual, `${what}: nothing should be printed here`).toBeNull();
    return;
  }
  if (actual === null) throw new Error(`${what}: nothing found on the sheet, expected ${JSON.stringify(expected)}`);
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    expect(Math.abs(actual[key] - expected[key]), `${what}.${key}: ${actual[key].toFixed(2)} vs ${expected[key].toFixed(2)} mm`).toBeLessThanOrEqual(tolerance);
  }
}

/** ~310 px for 210 mm in the preview (0.7 mm a pixel, ±1 px of
 *  antialiasing an edge); the print iframe lays out CSS mm at 96 dpi. */
const PREVIEW_TOLERANCE_MM = 2.5;
const PRINT_TOLERANCE_MM = 0.6;

const MM = (r: MmRect | null) => (r ? `(${r.x.toFixed(1)}, ${r.y.toFixed(1)}) ${r.w.toFixed(1)}×${r.h.toFixed(1)}` : 'nothing');

for (const fit of ['fit', 'actual', 'fill'] as const) {
  // Intent: the preview shows the sheet the printer draws. Each scaling mode
  // lands the two fixture rectangles at its own place on A4; the preview
  // and the print iframe agree with the layout rules to within a pixel or
  // two, and 'fill' clips at the box (the blue rectangle is gone, the orange
  // one cut at the left box edge).
  // Anchors: Print dialog by name, Scaling group buttons by data-value,
  // preview img by role/name, the print iframe (last iframe on the page).
  test(`the preview and the printed sheet place the artwork the same way — ${fit}`, async ({ page }) => {
    await stubPrint(page);
    await bootWithProject(page);
    const dialog = printDialog(page);
    await dialog.getByRole('group', { name: 'Scaling' }).locator(`button[data-value="${fit}"]`).click();
    await expect(dialog.getByRole('group', { name: 'Scaling' }).locator(`button[data-value="${fit}"]`)).toHaveAttribute('aria-pressed', 'true');

    const expected = placed(fit, BOX);
    const fromPreview = await previewRects(page, A4);
    // The preview is ~310 px wide: one px is 0.7 mm, and antialiasing can
    // cost one on each edge.
    expectNear(fromPreview.orange, expected.orange, PREVIEW_TOLERANCE_MM, 'preview orange');
    expectNear(fromPreview.blue, expected.blue, PREVIEW_TOLERANCE_MM, 'preview blue');

    await dialog.getByRole('toolbar', { name: 'Print output actions' }).getByRole('button', { name: 'Print', exact: true }).click();
    await expect(dialog).toBeHidden();
    // Without prep the printed page is the box, offset into the sheet by the margin.
    const fromPrint = await printRects(page, BOX, BOX);
    // CSS mm at 100%: the sheet is laid out at 96 dpi on screen.
    expect(fromPrint.pxPerMm).toBeCloseTo(96 / 25.4, 2);
    expectNear(fromPrint.orange, expected.orange, PRINT_TOLERANCE_MM, 'print orange');
    expectNear(fromPrint.blue, expected.blue, PRINT_TOLERANCE_MM, 'print blue');

    // What each mode proves, in numbers a sheet shows: 'fit' and 'actual'
    // keep both rectangles whole (actual at 96 px to the inch — the orange
    // one 31.75 mm wide, not shrunk to fit); 'fill' cuts both at a box edge.
    const scale = scaleFor(fit, BOX);
    if (fit === 'fill') {
      expect(expected.orange!.x).toBeCloseTo(BOX.x, 5);
      expect(expected.blue!.x + expected.blue!.w).toBeCloseTo(BOX.x + BOX.w, 5);
    } else {
      expect(expected.orange!.w).toBeCloseTo(RECTS.orange.w * scale, 5);
    }
    console.log(`[${fit}] scale ${scale.toFixed(4)} mm/px · preview ${MM(fromPreview.orange)} · print ${MM(fromPrint.orange)}`);
  });
}

// Intent: with Print Prep on, the sheet sent is the trim page grown by the
// bleed and the marks' margin, the artwork is centred in the trim box (not
// in the grown sheet), and the marks are drawn in the margin. This is the
// path that printed the canvas unscaled and cropped.
// Anchors: Print Prep disclosure by name, prep preset "Press" by display
// name, preview img, print iframe.
test('with Print Prep the sheet grows around the trim box and the artwork stays centred in it', async ({ page }) => {
  await stubPrint(page);
  await bootWithProject(page);
  const dialog = printDialog(page);
  await dialog.getByRole('button', { name: 'Print Prep', exact: true }).click();
  const prepPresets = dialog.getByRole('group', { name: 'Print Prep presets' });
  await prepPresets.getByRole('button', { name: 'Press' }).click();
  await expect(prepPresets.getByRole('button', { name: 'Press' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('group', { name: 'Scaling' }).locator('button[data-value="fit"]').click();

  // The preview's sheet is the grown one (its viewBox is in sheet mm).
  const preview = dialog.getByRole('img', { name: 'Print preview' });
  const [vbW, vbH] = (await preview.getAttribute('viewBox'))!.split(' ').slice(2).map(Number);
  expect(vbW).toBeCloseTo(PRESS_SHEET.w, 3);
  expect(vbH).toBeCloseTo(PRESS_SHEET.h, 3);

  const expected = placed('fit', PRESS_BOX);
  // 'fit' on the trim box: the page is scaled to 210 mm wide (the old path
  // printed it at 1 px = 1 mm, so the orange rectangle came out 120 mm wide
  // and the page ran off the sheet).
  expect(expected.orange!.w).toBeCloseTo(RECTS.orange.w * (A4.w / DOC.w), 6);
  expectNear((await previewRects(page, PRESS_SHEET)).orange, expected.orange, PREVIEW_TOLERANCE_MM, 'preview orange');

  await dialog.getByRole('toolbar', { name: 'Print output actions' }).getByRole('button', { name: 'Print', exact: true }).click();
  await expect(dialog).toBeHidden();
  const fromPrint = await printRects(page, PRESS_SHEET, { x: 0, y: 0, w: 0, h: 0 });
  expect(fromPrint.pxPerMm).toBeCloseTo(96 / 25.4, 2);
  expectNear(fromPrint.orange, expected.orange, PRINT_TOLERANCE_MM, 'print orange');
  expectNear(fromPrint.blue, expected.blue, PRINT_TOLERANCE_MM, 'print blue');

  // Marks: dark pixels in the margin band on every side of the trim box.
  const ink = await inkOutsideBox(page, PRESS_BOX, fromPrint.pxPerMm);
  for (const side of ['left', 'right', 'top', 'bottom'] as const) {
    expect(ink[side], `ink in the ${side} margin`).toBeGreaterThan(20);
  }
});

/** Dark pixels in the margin band on each side of the trim box, counted on
 *  a screenshot of the print iframe's page (px per mm as laid out). */
async function inkOutsideBox(page: Page, box: MmRect, pxPerMm: number): Promise<Record<'left' | 'right' | 'top' | 'bottom', number>> {
  const png = await page.locator('iframe').last().contentFrame()!.locator('.page').screenshot();
  return page.evaluate(async ({ b64, box: b, k }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const x0 = b.x * k, x1 = (b.x + b.w) * k, y0 = b.y * k, y1 = (b.y + b.h) * k;
    const out = { left: 0, right: 0, top: 0, bottom: 0 };
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (d[i] + d[i + 1] + d[i + 2] >= 3 * 128) continue; // light: paper, not ink
        const inX = x >= x0 && x < x1, inY = y >= y0 && y < y1;
        if (inX && inY) continue; // inside the trim box
        if (inY && x < x0) out.left++;
        else if (inY && x >= x1) out.right++;
        else if (inX && y < y0) out.top++;
        else if (inX && y >= y1) out.bottom++;
      }
    }
    return out;
  }, { b64: png.toString('base64'), box, k: pxPerMm });
}
