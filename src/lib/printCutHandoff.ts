/**
 * Print → cut handoff.
 *
 * A printed sheet carries registration marks on the corners of its trim
 * box. To cut it, the cutter needs two things: the rectangle the marks sit
 * on, and the cut paths expressed against that rectangle — an optical
 * sensor re-bases the machine origin on the marks it reads, so job
 * coordinates count from the marks, not from the document corner.
 *
 * Everything here is pure geometry over the placement `printLayout`
 * produced for the print (the very one the printer drew, replayed from the
 * job record). Document millimetres are CutPath space; sheet millimetres
 * have their origin at the sheet's top-left corner, y down.
 */

import { printLayout, printSheetAndBox, type MmRect, type PrintPlacement } from './printLayout';
import type { PrintOptions } from './printPage';
import type { PrintPrep } from './printPrep';
import { REG_MARK_DEFAULTS } from './regMarkGeometry';
import type { CutPath } from '../store/editor';

/** Document px per mm — the cutter pipeline's fixed 96 dpi convention
 *  (io.ts CUT_MM_TO_PX): CutPath mm are canvas px divided by this. */
export const DOC_PX_PER_MM = 3.7795;

/** Document → sheet mapping of one printed job. */
export interface PrintTransform {
  /** Canvas viewBox that was printed, px. */
  viewBox: MmRect;
  /** Sheet mm per document px. */
  scale: number;
  /** Where the viewBox's top-left corner lands on the sheet, mm. */
  offsetX: number;
  offsetY: number;
}

/** The transform behind a placement. */
export function printTransform({ viewBox, layout }: PrintPlacement): PrintTransform {
  return { viewBox, scale: layout.scale, offsetX: layout.art.x, offsetY: layout.art.y };
}

/** Document mm (CutPath space) → sheet mm. */
export function docPointToSheet(x: number, y: number, xf: PrintTransform): [number, number] {
  const px = x * DOC_PX_PER_MM - xf.viewBox.x;
  const py = y * DOC_PX_PER_MM - xf.viewBox.y;
  return [xf.offsetX + px * xf.scale, xf.offsetY + py * xf.scale];
}

/** Cut paths of a printed job in sheet space. Registration marks drop out:
 *  the printed marks are the sensor's reference, not something to cut, and
 *  the canvas's own regmark paths were never printed anyway. */
export function cutPathsToSheet(cuts: CutPath[], xf: PrintTransform): CutPath[] {
  const out: CutPath[] = [];
  for (const cut of cuts) {
    if (cut.kind === 'regmark' || cut.points.length === 0) continue;
    // Ties to the live document mean nothing on a printed sheet.
    const { sourceObjectId: _s, bridgeSourceId: _b, bridgeOriginal: _o, ...rest } = cut;
    out.push({ ...rest, points: cut.points.map(([x, y]) => docPointToSheet(x, y, xf)) });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* ARMS constraints                                                    */
/* ------------------------------------------------------------------ */

/**
 * What a Graphtec FC/CE needs of a printed sheet before its ARMS sensor
 * will read the marks (docs/research-sticker-printcut-2026-10.md §2,
 * CE7000 manual / open-graphtec-server): marks no nearer than 50 mm to
 * the sheet edge, a mark rectangle of at least 60 × 60 mm, and every cut
 * at least 1 mm inside that rectangle.
 */
export const ARMS_MIN_MARK_EDGE_MM = 50;
export const ARMS_MIN_RECT_MM = 60;
export const ARMS_CUT_INSET_MM = 1;

/** ARMSTB52 type for a printed mark style: the Graphtec style prints the
 *  Type-2 square (corner L-brackets) marks; the other vendors' marks are
 *  read by their own machines' proprietary readers, not by ARMS. */
export function armsTypeFor(style: PrintPrep['regMarkStyle']): 1 | 2 | undefined {
  return style === 'graphtec-arms' ? 2 : undefined;
}

/** Ways a print job falls short of the ARMS rules, as i18n keys. */
export type ArmsProblem = 'ARMS marks are too close to the sheet edge' | 'ARMS mark rectangle is too small';

export function armsProblems(opts: PrintOptions, prep: PrintPrep): ArmsProblem[] {
  const problems: ArmsProblem[] = [];
  const { sheet, box } = printSheetAndBox(opts, prep);
  const edge = Math.min(box.x, box.y, sheet.w - box.x - box.w, sheet.h - box.y - box.h);
  if (edge + 1e-9 < ARMS_MIN_MARK_EDGE_MM) problems.push('ARMS marks are too close to the sheet edge');
  if (box.w + 1e-9 < ARMS_MIN_RECT_MM || box.h + 1e-9 < ARMS_MIN_RECT_MM) problems.push('ARMS mark rectangle is too small');
  return problems;
}

/** The `markMarginMm` that satisfies the 50 mm rule for `prep`: bleed eats
 *  into the band, so the margin makes up the rest. 0 when nothing needs
 *  changing. */
export function markMarginForArms(prep: PrintPrep): number {
  const need = ARMS_MIN_MARK_EDGE_MM - Math.max(0, prep.bleedMm);
  return need > (prep.markMarginMm ?? 0) ? Math.round(need * 10) / 10 : (prep.markMarginMm ?? 0);
}

/* ------------------------------------------------------------------ */
/* The cut sheet                                                       */
/* ------------------------------------------------------------------ */

/** What the plotter needs to cut one printed sheet. */
export interface PrintCutSheet {
  /** Cut paths re-based on the registration rectangle: its top-left corner
   *  is (0, 0), y down (CutPath convention). */
  cuts: CutPath[];
  /** Registration rectangle — the trim box — in sheet space, mm. */
  markRect: MmRect;
  /** Sheet as printed, mm. */
  sheet: { w: number; h: number };
  /** ARMS block for a Graphtec reading these marks; undefined for mark
   *  styles its sensor is not set up for (manual alignment then). */
  arms?: { armMm: number; type: 1 | 2; rectW: number; rectH: number };
  /** Points of `cuts` that fall outside the ARMS cut-inset band (more than
   *  `ARMS_CUT_INSET_MM` outside the mark rectangle). */
  outsideCount: number;
  /** Document → sheet scale the sheet was printed at. */
  scale: number;
}

/** Paper height the plotter options must carry so the machine origin lands
 *  on the LOWER-LEFT registration mark: with a bottom-left origin the
 *  pipeline maps CutPath y to `paperHeightUnits − y`, so a height equal to
 *  the rectangle's own turns "down from the top-left mark" into "up from
 *  the lower-left mark". */
export function paperHeightForMarkRect(rectH: number, unit: 'mm' | 'in'): number {
  return unit === 'in' ? rectH / 25.4 : rectH;
}

/**
 * Re-base a printed job for the cutter.
 *
 *     sheet space (y down)            mark space (y down, CutPath form)
 *          ┌──────────────┐                 (0,0) ┌────────────┐
 *          │  ┌────────┐  │      rebase           │  cut paths │
 *          │  │  marks │  │      ───────►         │            │
 *          │  └────────┘  │                       └────────────┘ (rectW, rectH)
 *          └──────────────┘
 *
 * The plotter then flips that to the machine's y-up frame with a
 * bottom-left origin and a paper height of `rectH`, which puts (0, 0) on
 * the lower-left mark — where ARMS leaves the origin after reading. Null
 * when the job printed no registration marks.
 */
export function buildPrintCutSheet(
  cuts: CutPath[],
  opts: PrintOptions,
  prep: PrintPrep,
  placement: PrintPlacement,
): PrintCutSheet | null {
  if (!prep.registrationMarks) return null;
  const { sheet, box } = printSheetAndBox(opts, prep);
  const xf = printTransform(placement);
  const sheetCuts = cutPathsToSheet(cuts, xf);
  let outsideCount = 0;
  const rebased = sheetCuts.map((cut) => ({
    ...cut,
    points: cut.points.map(([x, y]) => {
      const mx = x - box.x;
      const my = y - box.y;
      if (mx < ARMS_CUT_INSET_MM - 1e-9 || my < ARMS_CUT_INSET_MM - 1e-9
        || mx > box.w - ARMS_CUT_INSET_MM + 1e-9 || my > box.h - ARMS_CUT_INSET_MM + 1e-9) {
        outsideCount += 1;
      }
      return [mx, my] as [number, number];
    }),
  }));
  const style = prep.regMarkStyle ?? 'generic';
  const armsType = armsTypeFor(style);
  return {
    cuts: rebased,
    markRect: box,
    sheet,
    ...(armsType
      ? {
        arms: {
          armMm: prep.regMarkArmMm ?? REG_MARK_DEFAULTS['graphtec-arms'].armMm,
          type: armsType,
          rectW: box.w,
          rectH: box.h,
        },
      }
      : {}),
    outsideCount,
    scale: xf.scale,
  };
}

/** Rebuild the layout of a recorded job from its stored pieces — the job
 *  log keeps the transform, not the layout object. */
export function placementOf(viewBox: MmRect, opts: PrintOptions, prep: PrintPrep): PrintPlacement | null {
  const layout = printLayout(viewBox.w, viewBox.h, opts, prep);
  return layout ? { viewBox, layout } : null;
}
