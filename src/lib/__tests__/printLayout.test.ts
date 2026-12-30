import { describe, expect, it } from 'vitest';
import { fitScale, fmtMm, MM_PER_PX, printLayout, printSheetAndBox, svgViewBox } from '../printLayout';
import { defaultPrintPrep, type PrintPrep } from '../printPrep';
import type { PrintOptions } from '../printPage';

/**
 * printLayout — the geometry every print path shares. These cases pin the
 * numbers the print SVG, the preview and the print-then-cut handoff are all
 * derived from (a browser probe confirmed the wrapper built from them
 * renders exactly these rectangles).
 */

const A4: PrintOptions = { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 };

const near = (actual: number, expected: number, eps = 1e-9): void => {
  expect(Math.abs(actual - expected)).toBeLessThan(eps);
};

describe('printSheetAndBox', () => {
  it('without prep the sheet is the page and the box sits inside the margin', () => {
    const { sheet, box } = printSheetAndBox(A4);
    expect(sheet).toEqual({ w: 210, h: 297 });
    expect(box).toEqual({ x: 10, y: 10, w: 190, h: 277 });
  });

  it('with prep the sheet grows by bleed + mark margin and the box is the trim page', () => {
    const prep: PrintPrep = { ...defaultPrintPrep, cropMarks: true, bleedMm: 3 };
    // crop marks reach 8 mm (3 mm offset + 5 mm arm) + 1 mm clear = 9 → the historical 12 mm floor wins
    const { sheet, box } = printSheetAndBox(A4, prep);
    expect(box).toEqual({ x: 15, y: 15, w: 210, h: 297 });
    expect(sheet).toEqual({ w: 240, h: 327 });
  });

  it('follows the orientation and a profile-defined page', () => {
    const landscape: PrintOptions = { ...A4, orientation: 'landscape' };
    expect(printSheetAndBox(landscape).box).toEqual({ x: 10, y: 10, w: 277, h: 190 });
    const roll: PrintOptions = { ...A4, pageSize: 'paper-roll610', pageMm: [610, 1000], marginMm: 0 };
    expect(printSheetAndBox(roll)).toEqual({ sheet: { w: 610, h: 1000 }, box: { x: 0, y: 0, w: 610, h: 1000 } });
  });

  it('clamps a margin that would swallow the page', () => {
    const [pw, ph] = [210, 297];
    const { box } = printSheetAndBox({ ...A4, marginMm: 400 });
    // (min(pw, ph) − 1) / 2 = 104.5 → the box keeps a 1 mm sliver
    expect(box).toEqual({ x: 104.5, y: 104.5, w: pw - 209, h: ph - 209 });
  });
});

describe('printLayout', () => {
  it('is null for a document with no size', () => {
    expect(printLayout(0, 600, A4)).toBeNull();
    expect(printLayout(800, Number.NaN, A4)).toBeNull();
    expect(printLayout(800, -1, A4)).toBeNull();
  });

  it('fit shrinks an 800×600 canvas into the box and centres it (letterbox top and bottom)', () => {
    const l = printLayout(800, 600, A4)!;
    near(l.scale, 190 / 800);
    expect(l.art.x).toBeCloseTo(10, 9);
    expect(l.art.y).toBeCloseTo(10 + (277 - 142.5) / 2, 9);
    near(l.art.w, 190);
    near(l.art.h, 142.5);
  });

  it('fill grows to cover the box and overflows it on the wide axis', () => {
    const l = printLayout(800, 600, { ...A4, fit: 'fill' })!;
    near(l.scale, 277 / 600);
    near(l.art.h, 277);
    near(l.art.y, 10);
    // wider than the box: the box clips both sides symmetrically
    near(l.art.x + l.art.w / 2, 10 + 190 / 2);
    expect(l.art.w).toBeGreaterThan(190);
  });

  it('actual prints at 1:1 (96 px to the inch), centred, overflowing either way', () => {
    const l = printLayout(800, 600, { ...A4, fit: 'actual' })!;
    near(l.scale, MM_PER_PX);
    near(l.scale, 25.4 / 96);
    near(l.art.w, 800 * MM_PER_PX); // 211.67 mm
    near(l.art.h, 600 * MM_PER_PX); // 158.75 mm
    near(l.art.x + l.art.w / 2, 10 + 190 / 2);
    near(l.art.y + l.art.h / 2, 10 + 277 / 2);
  });

  it('actual on a 96-dpi page is exactly the page', () => {
    // A 794 × 1123 px canvas is A4 at 96 dpi: the artwork fills the trim box edge to edge.
    const l = printLayout(793.7, 1122.5, { ...A4, fit: 'actual', marginMm: 0 })!;
    near(l.art.w, 793.7 * MM_PER_PX);
    expect(l.art.w).toBeGreaterThan(209.9);
  });

  it('with prep the artwork is fitted to the trim box on the grown sheet', () => {
    const prep: PrintPrep = { ...defaultPrintPrep, registrationMarks: true, regMarkStyle: 'roland' };
    const l = printLayout(800, 600, A4, prep)!;
    // Roland's 25 mm arms + 3 mm offset + 1 mm clear = 29 mm mark margin
    const { sheet, box } = printSheetAndBox(A4, prep);
    expect(box).toEqual({ x: 29, y: 29, w: 210, h: 297 });
    expect(sheet).toEqual({ w: 268, h: 355 });
    near(l.scale, 210 / 800);
    near(l.art.x, 29);
    near(l.art.y, 29 + (297 - 157.5) / 2);
  });

  it('fitScale picks min / max / the 96-dpi ratio', () => {
    expect(fitScale('fit', 800, 600, 190, 277)).toBeCloseTo(190 / 800);
    expect(fitScale('fill', 800, 600, 190, 277)).toBeCloseTo(277 / 600);
    expect(fitScale('actual', 800, 600, 190, 277)).toBeCloseTo(25.4 / 96);
  });
});

describe('svgViewBox', () => {
  it('reads the viewBox of a fabric export', () => {
    const svg = '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="800" height="600" viewBox="0 0 800 600" xml:space="preserve"><desc>Created with Fabric.js 7.4.0</desc></svg>';
    expect(svgViewBox(svg)).toEqual({ x: 0, y: 0, w: 800, h: 600 });
  });

  it('keeps a shifted viewBox (viewport-transformed export) and falls back to width/height', () => {
    expect(svgViewBox('<svg viewBox=" -12.5 0 400 300"/>')).toEqual({ x: -12.5, y: 0, w: 400, h: 300 });
    expect(svgViewBox('<svg width="210mm" height="297"/>')).toEqual({ x: 0, y: 0, w: 210, h: 297 });
    expect(svgViewBox('<svg viewBox="0 0 a b"/>')).toBeNull();
    expect(svgViewBox('')).toBeNull();
  });
});

describe('fmtMm', () => {
  it('prints integers bare and rounds the rest to a tenth of a micron', () => {
    expect(fmtMm(210)).toBe('210');
    expect(fmtMm(0)).toBe('0');
    expect(fmtMm(25.4 / 96)).toBe('0.2646');
    expect(fmtMm(29 + (297 - 157.5) / 2)).toBe('98.75');
  });
});
