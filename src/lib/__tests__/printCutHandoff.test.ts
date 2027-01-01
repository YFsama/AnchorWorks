import { describe, expect, it } from 'vitest';
import {
  ARMS_CUT_INSET_MM,
  ARMS_MIN_MARK_EDGE_MM,
  ARMS_MIN_RECT_MM,
  armsProblems,
  armsTypeFor,
  buildPrintCutSheet,
  cutPathsToSheet,
  DOC_PX_PER_MM,
  docPointToSheet,
  markMarginForArms,
  paperHeightForMarkRect,
  placementOf,
  printTransform,
  type PrintTransform,
} from '../printCutHandoff';
import { printLayout, type PrintPlacement } from '../printLayout';
import { defaultPrintPrep, type PrintPrep } from '../printPrep';
import type { PrintOptions } from '../printPage';
import type { CutPath } from '../../store/editor';

/**
 * printCutHandoff — re-basing a printed job for the cutter. The invariant
 * underneath every case: a point in the middle of the document prints in
 * the middle of the trim box, and after the rebase (plus the plotter's
 * bottom-left y flip with a paper height of rectH) it cuts in the middle
 * of the mark rectangle measured from its LOWER-LEFT mark — where an ARMS
 * sensor leaves the machine origin.
 */

const A4: PrintOptions = { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 };
const ARMS_PREP: PrintPrep = {
  ...defaultPrintPrep,
  registrationMarks: true,
  regMarkStyle: 'graphtec-arms',
  regMarkArmMm: 20,
  regMarkStrokeMm: 0.7,
};
const DOC = { x: 0, y: 0, w: 800, h: 600 };

const place = (opts: PrintOptions, prep: PrintPrep): PrintPlacement =>
  ({ viewBox: DOC, layout: printLayout(DOC.w, DOC.h, opts, prep)! });

const cut = (id: string, points: Array<[number, number]>, extra: Partial<CutPath> = {}): CutPath =>
  ({ id, points, closed: true, kind: 'outline', ...extra });

/** Document mm → the machine coordinate the plotter pipeline emits for a
 *  re-based sheet (originBottomLeft, paperHeightUnits = rectH). */
function machinePoint(mm: [number, number], sheet: ReturnType<typeof buildPrintCutSheet>): [number, number] {
  const r = sheet!.markRect;
  const [sx, sy] = docPointToSheet(mm[0], mm[1], printTransform(place(A4, ARMS_PREP)));
  return [sx - r.x, r.h - (sy - r.y)];
}

describe('docPointToSheet', () => {
  it('maps document millimetres through the print placement', () => {
    // fit: 800 px → 210 mm, so 1 px = 0.2625 mm and the document centre is 105 mm in.
    const xf = printTransform(place({ ...A4, marginMm: 0 }, ARMS_PREP));
    expect(xf.scale).toBeCloseTo(210 / 800);
    const [sx, sy] = docPointToSheet(400 / DOC_PX_PER_MM, 300 / DOC_PX_PER_MM, xf);
    expect(sx).toBeCloseTo(xf.offsetX + 105);
    expect(sy).toBeCloseTo(xf.offsetY + 78.75);
  });

  it('honours a shifted viewBox', () => {
    const xf: PrintTransform = { viewBox: { x: -40, y: -30, w: 800, h: 600 }, scale: 1, offsetX: 500, offsetY: 500 };
    // the document point that lands on the viewBox's top-left corner (px −40, −30)
    const [sx, sy] = docPointToSheet(-40 / DOC_PX_PER_MM, -30 / DOC_PX_PER_MM, xf);
    expect([sx, sy]).toEqual([500, 500]);
  });
});

describe('cutPathsToSheet', () => {
  it('drops regmarks and the document ties, keeping kind / colour / passes', () => {
    const cuts = cutPathsToSheet([
      cut('a', [[0, 0], [10, 0]], { sourceObjectId: 'obj-1', color: '#ff0000', passes: 2 }),
      cut('m', [[0, 0], [1, 1]], { kind: 'regmark' }),
      cut('empty', []),
    ], printTransform(place(A4, ARMS_PREP)));
    expect(cuts).toHaveLength(1);
    expect(cuts[0]).toMatchObject({ id: 'a', kind: 'outline', color: '#ff0000', passes: 2, closed: true });
    expect(cuts[0]).not.toHaveProperty('sourceObjectId');
    expect(cuts[0]).not.toHaveProperty('bridgeOriginal');
  });
});

describe('buildPrintCutSheet', () => {
  it('is null for a job that printed no registration marks', () => {
    expect(buildPrintCutSheet([cut('a', [[0, 0], [1, 1]])], A4, { ...defaultPrintPrep, cropMarks: true }, place(A4, defaultPrintPrep))).toBeNull();
  });

  it('the document centre cuts at the centre of the mark rectangle, from its lower-left mark', () => {
    for (const fit of ['fit', 'fill', 'actual'] as const) {
      const sheet = buildPrintCutSheet([cut('c', [[400 / DOC_PX_PER_MM, 300 / DOC_PX_PER_MM], [0, 0]])], { ...A4, fit }, ARMS_PREP, place({ ...A4, fit }, ARMS_PREP));
      const [mx, my] = machinePoint([400 / DOC_PX_PER_MM, 300 / DOC_PX_PER_MM], sheet);
      expect(mx).toBeCloseTo(105, 6);
      expect(my).toBeCloseTo(148.5, 6);
    }
  });

  it('carries the ARMS block for the Graphtec style: type 2, printed arm length, the trim box', () => {
    const sheet = buildPrintCutSheet([], A4, ARMS_PREP, place(A4, ARMS_PREP));
    expect(sheet!.arms).toEqual({ armMm: 20, type: 2, rectW: 210, rectH: 297 });
    expect(sheet!.markRect).toEqual({ x: 12, y: 12, w: 210, h: 297 });
    expect(sheet!.sheet).toEqual({ w: 234, h: 321 });
    // 800 px fitted into the 210 mm trim box
    expect(sheet!.scale).toBeCloseTo(210 / 800);
  });

  it('falls back to the style default arm when none was recorded', () => {
    const bare: PrintPrep = { ...defaultPrintPrep, registrationMarks: true, regMarkStyle: 'graphtec-arms' };
    expect(buildPrintCutSheet([], A4, bare, place(A4, bare))!.arms!.armMm).toBe(20);
  });

  it('has no ARMS block for mark styles another vendor reads', () => {
    for (const regMarkStyle of ['roland', 'silhouette', 'generic'] as const) {
      const prep: PrintPrep = { ...ARMS_PREP, regMarkStyle };
      expect(buildPrintCutSheet([], A4, prep, place(A4, prep))!.arms).toBeUndefined();
    }
    expect(armsTypeFor('graphtec-arms')).toBe(2);
    expect(armsTypeFor('roland')).toBeUndefined();
  });

  it('re-bases the paths on the trim box corner (y stays down)', () => {
    const sheet = buildPrintCutSheet([cut('a', [[0, 0], [400 / DOC_PX_PER_MM, 300 / DOC_PX_PER_MM]])], A4, ARMS_PREP, place(A4, ARMS_PREP))!;
    const { w: artW, h: artH } = place(A4, ARMS_PREP).layout.art;
    // document (0,0) is the artwork's top-left; letterboxed inside the 297 mm trim height
    const top = (297 - artH) / 2;
    const [p0, p1] = sheet.cuts[0].points;
    expect(p0[0]).toBeCloseTo(0, 6);
    expect(p0[1]).toBeCloseTo(top, 6);
    // the second point is the document centre → the artwork centre
    expect(p1[0]).toBeCloseTo(artW / 2, 6);
    expect(p1[1]).toBeCloseTo(top + artH / 2, 6);
    // the first point sits ON the trim box's left edge — inside the 1 mm band
    // ARMS wants kept clear around the marks, so it counts as outside
    expect(sheet.outsideCount).toBe(1);
  });

  it('counts points that fall outside the ARMS cut inset', () => {
    // A path 20 mm left of the document origin prints 20·scale left of the artwork — outside the trim box.
    const sheet = buildPrintCutSheet([cut('a', [[-20, 50], [10, 50]])], A4, ARMS_PREP, place(A4, ARMS_PREP))!;
    expect(sheet.outsideCount).toBe(1);
  });
});

describe('paperHeightForMarkRect', () => {
  it('is the rectangle height in the job unit', () => {
    expect(paperHeightForMarkRect(297, 'mm')).toBe(297);
    expect(paperHeightForMarkRect(254, 'in')).toBeCloseTo(10);
  });
});

describe('armsProblems', () => {
  it('flags Graphtec marks printed at the default 12 mm margin as too close to the edge', () => {
    expect(armsProblems(A4, ARMS_PREP)).toEqual(['ARMS marks are too close to the sheet edge']);
  });

  it('is satisfied once the mark margin reaches 50 mm', () => {
    expect(armsProblems(A4, { ...ARMS_PREP, markMarginMm: ARMS_MIN_MARK_EDGE_MM })).toEqual([]);
    // bleed eats into the band: 3 mm bleed + 47 mm margin still clears 50 mm
    expect(armsProblems(A4, { ...ARMS_PREP, markMarginMm: ARMS_MIN_MARK_EDGE_MM - 3, bleedMm: 3 })).toEqual([]);
    expect(armsProblems(A4, { ...ARMS_PREP, markMarginMm: ARMS_MIN_MARK_EDGE_MM - 4, bleedMm: 3 }))
      .toEqual(['ARMS marks are too close to the sheet edge']);
  });

  it('flags a mark rectangle smaller than 60 × 60 mm', () => {
    const small: PrintOptions = { ...A4, pageSize: 'paper-small', pageMm: [100, 40] };
    expect(armsProblems(small, { ...ARMS_PREP, markMarginMm: 50 })).toEqual(['ARMS mark rectangle is too small']);
    const tinyBoth: PrintOptions = { ...A4, pageSize: 'paper-tiny', pageMm: [40, 40] };
    expect(armsProblems(tinyBoth, { ...ARMS_PREP, markMarginMm: 50 })).toEqual(['ARMS mark rectangle is too small']);
    expect(ARMS_MIN_RECT_MM).toBe(60);
    expect(ARMS_CUT_INSET_MM).toBe(1);
  });
});

describe('markMarginForArms', () => {
  it('makes up what the 50 mm rule still needs after bleed', () => {
    expect(markMarginForArms(ARMS_PREP)).toBe(50);
    expect(markMarginForArms({ ...ARMS_PREP, bleedMm: 3 })).toBe(47);
    expect(markMarginForArms({ ...ARMS_PREP, bleedMm: 60 })).toBe(0);
  });

  it('never lowers a margin that is already large enough', () => {
    expect(markMarginForArms({ ...ARMS_PREP, markMarginMm: 60 })).toBe(60);
    expect(markMarginForArms({ ...ARMS_PREP, markMarginMm: 50, bleedMm: 3 })).toBe(50);
  });
});

describe('placementOf', () => {
  it('rebuilds the placement a recorded job was printed with', () => {
    const rebuilt = placementOf(DOC, A4, ARMS_PREP)!;
    expect(rebuilt.layout).toEqual(place(A4, ARMS_PREP).layout);
    expect(placementOf({ x: 0, y: 0, w: 0, h: 600 }, A4, ARMS_PREP)).toBeNull();
  });
});
