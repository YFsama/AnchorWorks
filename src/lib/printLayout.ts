/**
 * Print layout — the one geometry every print path shares.
 *
 * `printCanvas` (printer.ts) renders it, `PrintPreview` mirrors it, and
 * the print-then-cut handoff (printCutHandoff.ts) inverts it, so the sheet
 * the printer draws, the sheet the dialog shows and the sheet the cutter
 * is registered against can never disagree.
 *
 * Three rectangles, all in sheet millimetres with the origin at the
 * sheet's top-left corner:
 *
 *   sheet  — the page actually sent: the trim page, grown by bleed and
 *            mark margin on every side when print prep is on.
 *   box    — where the artwork is fitted: the trim box with prep, the
 *            page inside its margins without. It clips: 'fill' and
 *            'actual' overflow it and are cut off at its edges.
 *   art    — where the artwork lands. 'fit' shrinks it inside the box,
 *            'fill' grows it to cover the box, 'actual' prints it at
 *            1:1 (96 px to the inch, the canvas's own scale) and lets the
 *            box clip whatever does not fit.
 *
 * Pure: no DOM, no canvas. The caller supplies the document's size in px.
 */

import { orientedPageSizeMm, type PrintOptions } from './printPage';
import { hasPrep, prepMarkMarginMm, type PrintPrep } from './printPrep';

export interface MmRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Document px → mm: the canvas is authored at 96 dpi (SVG px), the same
 *  convention the cutter pipeline's CutPath mm are derived from. */
export const MM_PER_PX = 25.4 / 96;

export interface PrintLayout {
  /** The sheet actually sent, mm. */
  sheet: { w: number; h: number };
  /** Box the artwork is fitted into and clipped by. */
  box: MmRect;
  /** Where the artwork lands on the sheet. */
  art: MmRect;
  /** Sheet mm per document px. */
  scale: number;
}

/** The sheet a job sends and the box its artwork is fitted into — the
 *  document-independent half of the layout. With prep, @page is the grown
 *  sheet with no margin (the marks need every mm of it) and the box is the
 *  trim box; without, @page keeps its margin (the driver's unprintable
 *  band stacks with it) and the box is the page inside that margin. */
export function printSheetAndBox(opts: PrintOptions, prep?: PrintPrep): { sheet: { w: number; h: number }; box: MmRect } {
  const [pw, ph] = orientedPageSizeMm(opts);
  if (hasPrep(prep)) {
    const off = Math.max(0, prep.bleedMm) + prepMarkMarginMm(prep);
    return { sheet: { w: pw + off * 2, h: ph + off * 2 }, box: { x: off, y: off, w: pw, h: ph } };
  }
  const m = Math.min(Math.max(0, opts.marginMm), (Math.min(pw, ph) - 1) / 2);
  return { sheet: { w: pw, h: ph }, box: { x: m, y: m, w: pw - m * 2, h: ph - m * 2 } };
}

/**
 * Lay a `docWpx × docHpx` document out on the page `opts` describes, with
 * or without print prep. Null when the document has no size (an empty
 * canvas) — callers fall back to embedding the SVG as it is.
 */
export function printLayout(docWpx: number, docHpx: number, opts: PrintOptions, prep?: PrintPrep): PrintLayout | null {
  if (!(Number.isFinite(docWpx) && Number.isFinite(docHpx)) || docWpx <= 0 || docHpx <= 0) return null;
  const { sheet, box } = printSheetAndBox(opts, prep);
  const scale = fitScale(opts.fit, docWpx, docHpx, box.w, box.h);
  const artW = docWpx * scale;
  const artH = docHpx * scale;
  return {
    sheet,
    box,
    art: { x: box.x + (box.w - artW) / 2, y: box.y + (box.h - artH) / 2, w: artW, h: artH },
    scale,
  };
}

/** Sheet mm per document px for a scaling mode. */
export function fitScale(fit: PrintOptions['fit'], docWpx: number, docHpx: number, boxW: number, boxH: number): number {
  const sx = boxW / docWpx;
  const sy = boxH / docHpx;
  if (fit === 'actual') return MM_PER_PX;
  return fit === 'fill' ? Math.max(sx, sy) : Math.min(sx, sy);
}

/** Read the viewBox of an exported canvas SVG (`"x y w h"`), falling back
 *  to its width/height attributes. Null when neither is usable. */
export function svgViewBox(svg: string): MmRect | null {
  const tag = svg.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const num = (name: string): number | null => {
    const m = tag.match(new RegExp(`\\b${name}="\\s*([\\d.eE+-]+)`));
    if (!m) return null;
    const v = Number.parseFloat(m[1]);
    return Number.isFinite(v) ? v : null;
  };
  const vb = tag.match(/\bviewBox="\s*([^"]+)"/);
  if (vb) {
    const [x, y, w, h] = vb[1].trim().split(/[\s,]+/).map(Number);
    if ([x, y, w, h].every(Number.isFinite)) return { x, y, w, h };
  }
  const w = num('width');
  const h = num('height');
  return w !== null && h !== null ? { x: 0, y: 0, w, h } : null;
}

/** What a print actually placed: the document viewBox it printed and the
 *  layout it laid it out with. The print-then-cut handoff replays this, so
 *  the cutter is registered against the very placement the printer drew. */
export interface PrintPlacement {
  viewBox: MmRect;
  layout: PrintLayout;
}

/** Round to a tenth of a micron — enough for any printer, short enough to
 *  keep the SVG markup readable. */
export function fmtMm(n: number): string {
  return String(Math.round(n * 10000) / 10000);
}
