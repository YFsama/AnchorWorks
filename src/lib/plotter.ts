/**
 * Plotter / cutter output: SVG path -> G-code or HPGL.
 * Browser Web Serial API is used to send data when available.
 */

import { exportSVG } from './io';
import { useEditor } from '../store/editor';
import { optimizeOrder, mirrorPolys, applyOvercut, applyBladeOffset, reversePolys, sortInsideFirst } from './cutOptimize';
import { applyDriftCompensation } from './cutDrift';
import { DMPL_END, DMPL_INIT, DMPL_INIT_HOME, dmplPolyline, dmplTravel } from './dmpl';
import { isTauri, callNative } from './runtime';

/**
 * HP-GL dialect selector. Real-world cutter firmwares accept HP-GL with
 * vendor-specific prefix/suffix commands; emitting the right ones gives
 * cleaner corners (Roland's TB overcut), correct page setup (CT mode),
 * and proper page-eject behaviour (!PG, FS/VS for Graphtec speed/force).
 *
 *   bare           - vanilla `IN; SP1; PU; PD; ...` — most pen plotters
 *   roland-camm    - `TB25; W,H; CT1; IN; ... ; PU<eject>; !PG;`
 *                    matches the format produced by Roland's bundled
 *                    cutter driver and most Chinese knockoffs (Wentai,
 *                    Artcut, Rabbit, Liyu) that target Roland-compatible
 *                    machines.
 *   graphtec-fc    - `IN; SP1; FS<force>; VS<speed>; PA; ... ; SP0;`
 *                    Graphtec FC series cutters and Graphtec-compatible
 *                    third parties (Cutting Master, Robo Master).
 *   dmpl           - DM/PL, the other language Chinese boards speak:
 *                    `;:H A L0 ECN` then one `U x,y` / `D x,y` per point,
 *                    `U 0,0` and `@`. Refine RH360 and Vevor KH-870 take
 *                    nothing else. Built from InkCut, EAGLE and board
 *                    captures — not yet run on a board (see dmpl.ts).
 */
export type HpglDialect = 'bare' | 'roland-camm' | 'graphtec-fc' | 'dmpl';

/** The dialect's short name, as the readouts show it. */
export const HPGL_DIALECT_LABEL: Record<HpglDialect, string> = {
  bare: 'Bare HP-GL',
  'roland-camm': 'Roland dialect',
  'graphtec-fc': 'Graphtec dialect',
  dmpl: 'DM-PL',
};

export interface PlotterOptions {
  unit: 'mm' | 'in';
  pxPerUnit: number;     // how many SVG px equal 1 unit
  feedRate: number;      // mm/min or in/min
  travelRate: number;
  penDownZ: number;
  penUpZ: number;
  originBottomLeft: boolean;
  paperHeightUnits: number;
  /** True once the operator typed a page / material length themselves.
   *  Until then the dialog follows the document's height — the old fixed
   *  210 mm default is what made a bottom-left job land off the material. */
  paperHeightManual?: boolean;
  /** Where the job sits relative to the machine origin.
   *   'job'  (default) — the job's corner nearest the origin IS the origin:
   *            with a bottom-left origin the lower-left of the cut lands right
   *            where the blade is, with a top-left origin the upper-left. What
   *            an operator expects of a cutter ("start where I put the head"),
   *            and immune to the page-size trap below.
   *   'page' — the job keeps its place on the document: the page corner is
   *            the origin and `paperHeightUnits` is the page height that
   *            flips Y for a bottom-left origin (print-and-cut, page-true work).
   *  Undefined reads as 'job' for a prefs blob written before 0.21 only when
   *  it carries no marker; `defaultPlotterOptions` sets it explicitly. */
  placement?: 'job' | 'page';
  /** Width of the loaded material in the output unit; 0 / undefined = not
   *  told. Known, the fit check can say when a job runs off the roll. */
  materialWidthUnits?: number;
  /** Copies across, in a row along X (≥ 1). */
  copies?: number;
  /** Gap between the copies in a row, in the output unit. */
  copyGapUnits?: number;
  /** Rows of copies along the feed direction (≥ 1): `copies` × `rows` is
   *  the whole array, cut row by row — the way a batch of identical pieces
   *  is run off one roll. Undefined reads as 1 (prefs written before it). */
  rows?: number;
  /** Gap between the rows, in the output unit. Undefined = the copy gap. */
  rowGapUnits?: number;
  curveTolerance: number; // px tolerance for flattening curves
  /** HP-GL only — dialect picks the right wrapper commands per cutter brand. */
  dialect: HpglDialect;
  /** Roland TB overcut in plotter units (40/mm). 25 = 0.625mm — matches `1.plt`. */
  rolandOvercutUnits: number;
  /** Graphtec FS (force, gf) — 0 to skip. Also embedded into Roland-dialect
   *  job headers so clone cutters receive the pressure with the file. */
  graphtecForce: number;
  /** Graphtec VS (velocity, cm/s) — 0 to skip. */
  graphtecSpeed: number;
  /** Feed the sheet out after the job (Roland `!PG;`). Default true —
   *  the classic CAMM behaviour; turn off to nest several jobs on one
   *  piece of material. */
  ejectAfter: boolean;
  /** HP-GL only — emit the `IN;` initializer in the header. `IN` resets the
   *  scaling points on an HP-GL-compliant plotter, which throws away an
   *  origin set with the app's Set origin (`IP;`), so calibration and
   *  positioning patterns leave it out. Default true. */
  initialize?: boolean;
  /** Mirror output horizontally — required for heat-transfer vinyl (HTV),
   *  which is cut from the carrier side and applied face-down. */
  mirror: boolean;
  /** Reorder paths to minimise pen-up travel before emitting. */
  optimize: boolean;
  /** Overcut (mm) past each closed-path start, for clean corners. 0 = off. */
  overcutMm: number;
  /** Drag-knife blade-offset compensation (mm) — a swivel blade trails its
   *  pivot so corners undercut; > 0 inserts corner loops via `applyBladeOffset`
   *  after overcut and before mirroring, so the loops land on the finished
   *  geometry. 0 = off. */
  bladeOffsetMm?: number;
  /** ARMS optical registration (Graphtec FC/CE, `graphtec-fc` dialect only —
   *  other dialects throw). Emits the GP-GL TB registration block before the
   *  geometry and `TB0` after the footer: the Graphtec footer parks the head
   *  (`PU0,0; SP0;`, no `!PG` eject), so the job ends by leaving ARMS mode.
   *  `armMm` = mark arm length, `type` 1 circle / 2 square, rect = expected
   *  mark rectangle; all lengths in mm, sent as 0.1 mm steps, every command
   *  ETX-terminated. Source: open-graphtec-server marks.py, FC9000-validated. */
  arms?: { armMm: number; type: 1 | 2; rectW: number; rectH: number };
  /** Segmented linear drift compensation (mm) — the #1 print&cut failure
   *  where cuts run true at the top of the page and drift toward the bottom.
   *  `top`/`bottom` are MEASURED offsets of test cuts relative to their
   *  targets (right/down positive); `applyDriftCompensation` shifts every
   *  cut point by the y-interpolated OPPOSITE before machine output.
   *  Registration marks are excluded (the sensor's reference frame).
   *  Undefined / all-zero = off. Band ±20 mm per axis. */
  drift?: { topDxMm: number; topDyMm: number; bottomDxMm: number; bottomDyMm: number };
  /** G-code only — spindle / laser power. Present → the job opens with
   *  `M3 S<rpm>` and closes with `M5` (same M3/M5 shape in laser mode;
   *  grbl laser boards modulate the laser tube through the spindle pin).
   *  Undefined → pure Z-axis pen model, byte-identical to the classic
   *  output. `rpm` maps 1:1 to the grbl S value ($30 max spindle). */
  spindle?: { rpm: number; laserMode?: boolean };
  /** Reverse the cut direction of every path. */
  reverse: boolean;
  /** Cut contours contained inside others first (print-and-cut weeding order). */
  insideFirst: boolean;
}

/**
 * Material presets — speed / force / pass recommendations sign shops keep on
 * a laminated card next to the cutter. Selecting one fills the matching
 * machine fields so the user isn't guessing. `mirror` flags materials cut
 * face-down (HTV) so the dialog can auto-enable mirroring.
 */
export interface MaterialPreset {
  id: string;
  label: string;
  feedRate: number;   // mm/min (pen plotters) — also a sane cut speed proxy
  force: number;      // Graphtec FS, gf
  speed: number;      // Graphtec VS, cm/s
  overcut: number;    // recommended overcut, mm
  mirror?: boolean;
  /** Recommended blade angle — 45° general purpose, 60° thick / glitter. */
  bladeAngleDeg?: number;
  /** Explicit-name twin of `overcut` for UI that surfaces the default
   *  directly; kept in sync where research gave a number. */
  defaultOvercutMm?: number;
  /** Multi-pass recommendation for hard / thick materials (CutPath.passes). */
  passes?: number;
  /** Acceleration (mm/s²) the material cuts cleanly at — feeds the
   *  trapezoidal job-time estimate (`estimateJobSeconds`). Research bands
   *  (docs/research-sticker-printcut-2026-10.md §3, CutTime model): sign
   *  vinyl ~1500, HTV ~1000, cardstock ~800 mm/s². */
  accelMmS2?: number;
  /** Per-path head-lift + blade-drop settle delay (s) — the physics-estimate
   *  twin of PER_PATH_OVERHEAD_SECONDS. Research band 0.15–0.35 s (AxiDraw
   *  150 ms; CutTime carton 0.25 s); thicker stock needs the slower head. */
  headUpS?: number;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  // accelMmS2 / headUpS per the CutTime research constants (§3): thin vinyl
  // family 1500 / 0.15, HTV 1000 / 0.2 (glitter needs the slower settle,
  // 0.25), cardstock 800 / 0.35. Every preset carries both so the physics
  // estimate never sees undefined.
  { id: 'sign-vinyl', label: 'Sign vinyl (standard)', feedRate: 400, force: 60, speed: 30, overcut: 0.25, accelMmS2: 1500, headUpS: 0.15 },
  { id: 'oracal-651', label: 'Oracal 651 (calendered vinyl)', feedRate: 400, force: 14, speed: 50, overcut: 0.25, bladeAngleDeg: 45, accelMmS2: 1500, headUpS: 0.15 },
  { id: 'printable-vinyl', label: 'Printable vinyl (print then cut)', feedRate: 400, force: 12, speed: 40, overcut: 0.25, bladeAngleDeg: 45, accelMmS2: 1500, headUpS: 0.15 },
  // Siser EasyWeed: 80–90 gf
  { id: 'htv', label: 'Heat-transfer vinyl (HTV)', feedRate: 300, force: 85, speed: 25, overcut: 0.25, mirror: true, bladeAngleDeg: 45, accelMmS2: 1000, headUpS: 0.2 },
  // Siser Glitter: 150–190 gf, ≤30 cm/s, 2 passes
  { id: 'glitter-htv', label: 'Glitter HTV', feedRate: 300, force: 170, speed: 30, overcut: 0.5, defaultOvercutMm: 0.5, mirror: true, bladeAngleDeg: 60, passes: 2, accelMmS2: 1000, headUpS: 0.25 },
  { id: 'sticker', label: 'Sticker / label paper', feedRate: 300, force: 80, speed: 20, overcut: 0.5, defaultOvercutMm: 0.5, accelMmS2: 1500, headUpS: 0.15 },
  { id: 'cardstock', label: 'Cardstock', feedRate: 200, force: 120, speed: 15, overcut: 0.5, accelMmS2: 800, headUpS: 0.35 },
  { id: 'window-tint', label: 'Window tint film', feedRate: 300, force: 40, speed: 20, overcut: 0.2, accelMmS2: 1500, headUpS: 0.15 },
  { id: 'stencil', label: 'Sandblast / stencil', feedRate: 200, force: 150, speed: 15, overcut: 0.5, accelMmS2: 1500, headUpS: 0.15 },
];

export const defaultPlotterOptions: PlotterOptions = {
  unit: 'mm',
  pxPerUnit: 3.7795, // 96dpi -> mm
  feedRate: 1500,
  travelRate: 3000,
  penDownZ: -1,
  penUpZ: 5,
  originBottomLeft: true,
  paperHeightUnits: 210, // A4 height in mm
  placement: 'job',
  copies: 1,
  copyGapUnits: 5,
  rows: 1,
  rowGapUnits: 5,
  curveTolerance: 0.5,
  dialect: 'bare',
  rolandOvercutUnits: 25,
  graphtecForce: 30,
  graphtecSpeed: 20,
  mirror: false,
  optimize: true,
  overcutMm: 0,
  bladeOffsetMm: 0,
  reverse: false,
  insideFirst: false,
  ejectAfter: true,
};

/* ------------------------------------------------------------------ *
 * Persisted plotter settings — the dialog used to reset to defaults
 * every time it reopened, which is exactly the behaviour you don't
 * want while dialling in a cutter between jobs. Everything the dialog
 * collects (machine options, format, material, serial knobs) round-
 * trips through localStorage, sanitised on load.
 * ------------------------------------------------------------------ */

const PLOTTER_PREFS_KEY = 'vector.plotter.prefs';

export type SerialFlowControl = 'none' | 'hardware' | 'software';

export interface PlotterPrefs {
  opts: PlotterOptions;
  format: 'gcode' | 'hpgl';
  materialId: string;
  baud: number;
  /** True once the operator set the baud themselves — such a rate is never second-guessed. */
  baudManual?: boolean;
  flowControl: SerialFlowControl;
  lastPort: string;
  /** Selected machine-profile id (see machineProfiles.ts), '' = none. */
  profileId: string;
  /** Reconnect to the last machine when the dialog opens (default true). */
  autoConnect?: boolean;
  /** Slow, compatible sending: small chunks with a real pause, for boards
   *  whose receive buffer overflows at wire rate (default false). */
  slowLink?: boolean;
}

export function savePlotterPrefs(p: PlotterPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PLOTTER_PREFS_KEY, JSON.stringify(p));
  } catch { /* quota / private mode — settings just won't persist */ }
}

/** Load + sanitise. Unknown or out-of-range fields fall back to the
 *  defaults so a corrupt / hand-edited blob can never wedge the dialog. */
export function loadPlotterPrefs(): Partial<PlotterPrefs> {
  const out: Partial<PlotterPrefs> = {};
  if (typeof window === 'undefined') return out;
  try {
    const raw = window.localStorage.getItem(PLOTTER_PREFS_KEY);
    if (!raw) return out;
    const p = JSON.parse(raw) as Partial<PlotterPrefs>;
    if (p.opts && typeof p.opts === 'object') out.opts = sanitizePlotterOptions(p.opts);
    if (p.format === 'gcode' || p.format === 'hpgl') out.format = p.format;
    if (typeof p.materialId === 'string') out.materialId = p.materialId;
    if (typeof p.baud === 'number' && Number.isFinite(p.baud) && p.baud >= 300 && p.baud <= 1_000_000) out.baud = Math.round(p.baud);
    if (p.flowControl === 'none' || p.flowControl === 'hardware' || p.flowControl === 'software') out.flowControl = p.flowControl;
    if (typeof p.lastPort === 'string') out.lastPort = p.lastPort;
    if (typeof p.profileId === 'string') out.profileId = p.profileId;
    if (typeof p.baudManual === 'boolean') out.baudManual = p.baudManual;
    if (typeof p.autoConnect === 'boolean') out.autoConnect = p.autoConnect;
    if (typeof p.slowLink === 'boolean') out.slowLink = p.slowLink;
  } catch { /* corrupt blob — treat as absent */ }
  return out;
}

function sanitizePlotterOptions(o: Partial<PlotterOptions>): PlotterOptions {
  const d = defaultPlotterOptions;
  const num = (v: unknown, fallback: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    unit: o.unit === 'in' ? 'in' : 'mm',
    pxPerUnit: o.unit === 'in' ? 96 : num(o.pxPerUnit, d.pxPerUnit, 0.1, 10000),
    feedRate: num(o.feedRate, d.feedRate, 1, 100000),
    travelRate: num(o.travelRate, d.travelRate, 1, 100000),
    penDownZ: num(o.penDownZ, d.penDownZ, -100, 100),
    penUpZ: num(o.penUpZ, d.penUpZ, -100, 100),
    originBottomLeft: typeof o.originBottomLeft === 'boolean' ? o.originBottomLeft : d.originBottomLeft,
    paperHeightUnits: num(o.paperHeightUnits, d.paperHeightUnits, 1, 10000),
    ...(o.paperHeightManual === true ? { paperHeightManual: true } : {}),
    placement: o.placement === 'page' ? 'page' : 'job',
    materialWidthUnits: num(o.materialWidthUnits, 0, 0, 100000),
    copies: Math.round(num(o.copies, d.copies!, 1, 200)),
    copyGapUnits: num(o.copyGapUnits, d.copyGapUnits!, 0, 1000),
    rows: Math.round(num(o.rows, d.rows!, 1, 200)),
    rowGapUnits: num(o.rowGapUnits, d.rowGapUnits ?? o.copyGapUnits ?? 0, 0, 1000),
    ...(typeof o.initialize === 'boolean' ? { initialize: o.initialize } : {}),
    curveTolerance: num(o.curveTolerance, d.curveTolerance, 0.01, 20),
    dialect: o.dialect === 'roland-camm' || o.dialect === 'graphtec-fc' || o.dialect === 'dmpl' ? o.dialect : 'bare',
    rolandOvercutUnits: num(o.rolandOvercutUnits, d.rolandOvercutUnits, 0, 200),
    graphtecForce: num(o.graphtecForce, d.graphtecForce, 0, 500),
    graphtecSpeed: num(o.graphtecSpeed, d.graphtecSpeed, 0, 200),
    mirror: Boolean(o.mirror),
    optimize: typeof o.optimize === 'boolean' ? o.optimize : d.optimize,
    overcutMm: num(o.overcutMm, d.overcutMm, 0, 10),
    bladeOffsetMm: num(o.bladeOffsetMm, 0, 0, 5),
    arms: sanitizeArms(o.arms),
    drift: sanitizeDrift(o.drift),
    spindle: sanitizeSpindle(o.spindle),
    reverse: Boolean(o.reverse),
    insideFirst: Boolean(o.insideFirst),
    ejectAfter: typeof o.ejectAfter === 'boolean' ? o.ejectAfter : d.ejectAfter,
  };
}

/** ARMS block survives the round-trip only when every field is a finite,
 *  in-band number and the type is exactly 1 or 2 — anything else drops the
 *  whole block (a half-valid ARMS job would misregister silently). */
function sanitizeArms(a: unknown): PlotterOptions['arms'] {
  if (!a || typeof a !== 'object') return undefined;
  const r = a as Record<string, unknown>;
  const num = (v: unknown, min: number, max: number): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;
  const armMm = num(r.armMm, 1, 100);
  const rectW = num(r.rectW, 1, 10000);
  const rectH = num(r.rectH, 1, 10000);
  if (armMm === null || rectW === null || rectH === null || (r.type !== 1 && r.type !== 2)) return undefined;
  return { armMm, type: r.type, rectW, rectH };
}

/** Drift block survives the round-trip only when all four axes are finite
 *  and within ±20 mm; an all-zero block is dropped (compensation off). */
function sanitizeDrift(a: unknown): PlotterOptions['drift'] {
  if (!a || typeof a !== 'object') return undefined;
  const r = a as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(20, Math.max(-20, v)) : null;
  const topDxMm = num(r.topDxMm), topDyMm = num(r.topDyMm), bottomDxMm = num(r.bottomDxMm), bottomDyMm = num(r.bottomDyMm);
  if (topDxMm === null || topDyMm === null || bottomDxMm === null || bottomDyMm === null) return undefined;
  if (topDxMm === 0 && topDyMm === 0 && bottomDxMm === 0 && bottomDyMm === 0) return undefined;
  return { topDxMm, topDyMm, bottomDxMm, bottomDyMm };
}

/** Spindle block survives only with a finite in-band S value (1–10000) —
 *  a missing, zero or out-of-band `rpm` drops the whole block back to the
 *  plain pen model, which is the default for grbl pen plotters. No
 *  clamping: a bogus value hides corruption better dropped than coerced. */
function sanitizeSpindle(a: unknown): PlotterOptions['spindle'] {
  if (!a || typeof a !== 'object') return undefined;
  const r = a as Record<string, unknown>;
  const rpm = typeof r.rpm === 'number' && Number.isFinite(r.rpm) ? Math.round(r.rpm) : NaN;
  if (!Number.isFinite(rpm) || rpm < 1 || rpm > 10000) return undefined;
  return { rpm, ...(r.laserMode === true ? { laserMode: true } : {}) };
}

interface Polyline { points: Array<[number, number]>; closed: boolean; }

/**
 * Drift compensation for the canvas-SVG fallback path (no cut paths).
 * `applyDriftCompensation` (cutDrift.ts) works in document mm y-down space
 * on CutPath objects; these polylines are already in USER UNITS and may be
 * y-flipped (`originBottomLeft`). Samples convert mm→units here, and the
 * flip maps the physical page TOP (small document y) to the LARGEST machine
 * y, so the top sample anchors maxY when flipped. Mirroring happens later
 * in postProcess and carries the correction with the geometry.
 */
export function applyDriftToPolylines(
  polys: Polyline[],
  drift: NonNullable<PlotterOptions['drift']>,
  opts: PlotterOptions,
): Polyline[] {
  const k = opts.unit === 'in' ? 1 / 25.4 : 1; // mm → user units
  const topX = drift.topDxMm * k, topY = drift.topDyMm * k;
  const botX = drift.bottomDxMm * k, botY = drift.bottomDyMm * k;
  let minY = Infinity, maxY = -Infinity;
  for (const p of polys) for (const [, y] of p.points) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const range = maxY - minY;
  if (!Number.isFinite(minY) || range <= 0) return polys; // single row — nothing to interpolate
  return polys.map((p) => ({
    ...p,
    points: p.points.map(([x, y]) => {
      // Physical-top fraction of this point's y.
      const t = opts.originBottomLeft ? (maxY - y) / range : (y - minY) / range;
      const dxAt = topX + (botX - topX) * t;
      const dyAt = topY + (botY - topY) * t; // document-space (y-down) offset
      return [
        x - dxAt,
        opts.originBottomLeft ? y + dyAt : y - dyAt,
      ] as [number, number];
    }),
  }));
}

/** Flatten current canvas SVG into polylines (units), ready for G-code/HPGL. */
export function svgToPolylines(svg: string, opts: PlotterOptions): Polyline[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  const polylines: Polyline[] = [];

  // Subtrees that never contain cut geometry. `<defs>` matters most: a
  // canvas with clipping masks exports each clip shape as a `<path>` inside
  // `<defs><clipPath>`, and walking it cut the clip outline as a stray line.
  const SKIPPED = new Set(['defs', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'style', 'title', 'desc', 'metadata', 'foreignObject']);

  const walk = (node: Element, parentMatrix: DOMMatrix) => {
    if (SKIPPED.has(node.tagName)) return;
    const m = matrixForNode(node, parentMatrix);
    if (node.tagName === 'path') {
      const d = node.getAttribute('d') ?? '';
      polylines.push(...flattenPath(d, m, opts.curveTolerance));
    } else if (node.tagName === 'line') {
      const x1 = +node.getAttribute('x1')!, y1 = +node.getAttribute('y1')!;
      const x2 = +node.getAttribute('x2')!, y2 = +node.getAttribute('y2')!;
      polylines.push({ points: [transform(m, x1, y1), transform(m, x2, y2)], closed: false });
    } else if (node.tagName === 'rect') {
      const x = +node.getAttribute('x')!, y = +node.getAttribute('y')!;
      const w = +node.getAttribute('width')!, h = +node.getAttribute('height')!;
      // The document background is exported as `<rect width="100%" …>`. A
      // percentage is not a number, and this used to flatten to four NaN
      // corners that went out on the wire as `PD NaN,NaN,…` — a pen-down at
      // an illegal position at the start of every canvas-mode job. A
      // zero-size rect has no outline to cut either.
      if (w > 0 && h > 0) {
        polylines.push({
          points: [
            transform(m, x, y), transform(m, x + w, y), transform(m, x + w, y + h), transform(m, x, y + h),
          ],
          closed: true,
        });
      }
    } else if (node.tagName === 'circle') {
      const cx = +node.getAttribute('cx')!, cy = +node.getAttribute('cy')!, r = +node.getAttribute('r')!;
      polylines.push(flattenEllipse(cx, cy, r, r, m, opts.curveTolerance));
    } else if (node.tagName === 'ellipse') {
      const cx = +node.getAttribute('cx')!, cy = +node.getAttribute('cy')!;
      const rx = +node.getAttribute('rx')!, ry = +node.getAttribute('ry')!;
      polylines.push(flattenEllipse(cx, cy, rx, ry, m, opts.curveTolerance));
    } else if (node.tagName === 'polygon' || node.tagName === 'polyline') {
      const pts = (node.getAttribute('points') ?? '')
        .trim().split(/[\s,]+/).map(Number);
      const points: Array<[number, number]> = [];
      for (let i = 0; i < pts.length; i += 2) points.push(transform(m, pts[i], pts[i + 1]));
      polylines.push({ points, closed: node.tagName === 'polygon' });
    }
    Array.from(node.children).forEach(c => walk(c, m));
  };
  walk(root, new DOMMatrix());

  // Last line of defence for every shape type: a node with a missing or
  // non-numeric attribute (percentages, `auto`, units) flattens to NaN / no
  // points, and none of that may reach the machine.
  const finite = (pl: Polyline) => pl.points.length >= 2 && pl.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));

  // Convert from px -> user units, flip Y if originBottomLeft
  return polylines.filter(finite).map(pl => ({
    closed: pl.closed,
    points: pl.points.map(([x, y]) => {
      const ux = x / opts.pxPerUnit;
      const uy = y / opts.pxPerUnit;
      return [ux, opts.originBottomLeft ? (opts.paperHeightUnits - uy) : uy] as [number, number];
    }),
  }));
}

function matrixForNode(node: Element, parent: DOMMatrix): DOMMatrix {
  const t = node.getAttribute('transform');
  if (!t) return parent;
  const local = parseSvgTransform(t);
  return local ? parent.multiply(local) : parent;
}

/**
 * One transform argument with its unit taken off. `px` and unitless are the
 * canvas's user units; the other absolute units are converted at 96 dpi (the
 * canvas's CSS px), `deg` is the identity. NaN for anything else
 * (percentages, `em`, …) so the caller can skip that step.
 */
function svgTransformNumber(token: string): number {
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(px|mm|cm|in|pt|pc|q|deg|grad|rad|turn)?$/i.exec(token.trim());
  if (!m) return NaN;
  const n = Number(m[1]);
  switch ((m[2] ?? '').toLowerCase()) {
    case 'mm': return n * 96 / 25.4;
    case 'cm': return n * 96 / 2.54;
    case 'in': return n * 96;
    case 'pt': return n * 96 / 72;
    case 'pc': return n * 16;
    case 'q': return n * 96 / 101.6;
    default: return n;
  }
}

/**
 * Parse an SVG `transform` attribute into a single matrix.
 *
 * Fabric serialises every placed element as `transform="matrix(a b c d e f)"`
 * — space-separated. That is valid SVG, but the DOMMatrix string
 * constructor runs the *CSS* parser, which only accepts commas, so
 * `new DOMMatrix(t)` threw a SyntaxError on every transformed node. The old
 * catch swallowed it and returned the parent matrix, which silently
 * flattened every object at the page origin: canvas-mode jobs lost all
 * positions, rotations and scales on the wire. So the numbers are parsed
 * here explicitly; `matrix`, `translate`, `scale` and `rotate` are supported
 * with either separator and with or without a unit (`50px` is `50`). Returns
 * null when nothing in the list parses.
 */
function parseSvgTransform(t: string): DOMMatrix | null {
  let m = new DOMMatrix();
  let parsedAny = false;
  const fn = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = fn.exec(t))) {
    const args = match[2].trim().split(/[\s,]+/).filter(Boolean).map(svgTransformNumber);
    if (!args.length || !args.every(Number.isFinite)) continue;
    // Built from the six numbers, never through the instance methods: the
    // maths is the same everywhere, test stand-ins for DOMMatrix included.
    let step: DOMMatrix | null = null;
    switch (match[1].toLowerCase()) {
      case 'matrix':
        if (args.length === 6) step = new DOMMatrix(args);
        break;
      case 'translate':
        step = new DOMMatrix([1, 0, 0, 1, args[0], args[1] ?? 0]);
        break;
      case 'scale':
        step = new DOMMatrix([args[0], 0, 0, args[1] ?? args[0], 0, 0]);
        break;
      case 'rotate': {
        // rotate(a[, cx cy]): about the origin, or about (cx, cy) when given.
        const r = args[0] * Math.PI / 180;
        const c = Math.cos(r), s = Math.sin(r);
        const cx = args.length >= 3 ? args[1] : 0, cy = args.length >= 3 ? args[2] : 0;
        step = new DOMMatrix([c, s, -s, c, cx - cx * c + cy * s, cy - cx * s - cy * c]);
        break;
      }
      case 'skewx':
        step = new DOMMatrix([1, 0, Math.tan(args[0] * Math.PI / 180), 1, 0, 0]);
        break;
      case 'skewy':
        step = new DOMMatrix([1, Math.tan(args[0] * Math.PI / 180), 0, 1, 0, 0]);
        break;
    }
    if (step) {
      m = m.multiply(step);
      parsedAny = true;
    }
  }
  return parsedAny ? m : null;
}

function transform(m: DOMMatrix, x: number, y: number): [number, number] {
  const p = m.transformPoint(new DOMPoint(x, y));
  return [p.x, p.y];
}

/** Naive path flattener: M, L, C, Q, Z (absolute & relative). */
function flattenPath(d: string, m: DOMMatrix, tol: number): Polyline[] {
  const result: Polyline[] = [];
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  let i = 0;
  let cur: [number, number] = [0, 0];
  let start: [number, number] = [0, 0];
  let cmd = '';
  let current: Polyline = { points: [], closed: false };
  let hasCurrent = false;
  const push = (pt: [number, number]) => {
    if (!hasCurrent) { current = { points: [], closed: false }; hasCurrent = true; }
    current.points.push(transform(m, pt[0], pt[1]));
  };
  const startNew = () => {
    if (hasCurrent && current.points.length > 1) result.push(current);
    current = { points: [], closed: false };
    hasCurrent = true;
  };
  const readNum = () => +tokens[i++];

  while (i < tokens.length) {
    const tk = tokens[i];
    if (/[a-zA-Z]/.test(tk)) { cmd = tk; i++; }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'M') {
      const x = readNum(), y = readNum();
      cur = rel ? [cur[0] + x, cur[1] + y] : [x, y];
      start = [...cur];
      startNew();
      push(cur);
      cmd = rel ? 'l' : 'L';
    } else if (C === 'L') {
      const x = readNum(), y = readNum();
      cur = rel ? [cur[0] + x, cur[1] + y] : [x, y];
      push(cur);
    } else if (C === 'H') {
      const x = readNum();
      cur = [rel ? cur[0] + x : x, cur[1]];
      push(cur);
    } else if (C === 'V') {
      const y = readNum();
      cur = [cur[0], rel ? cur[1] + y : y];
      push(cur);
    } else if (C === 'C') {
      const x1 = readNum(), y1 = readNum();
      const x2 = readNum(), y2 = readNum();
      const x = readNum(), y = readNum();
      const p1: [number, number] = rel ? [cur[0] + x1, cur[1] + y1] : [x1, y1];
      const p2: [number, number] = rel ? [cur[0] + x2, cur[1] + y2] : [x2, y2];
      const p3: [number, number] = rel ? [cur[0] + x, cur[1] + y] : [x, y];
      flattenCubic(cur, p1, p2, p3, tol).forEach(pt => push(pt));
      cur = p3;
    } else if (C === 'Q') {
      const x1 = readNum(), y1 = readNum();
      const x = readNum(), y = readNum();
      const p1: [number, number] = rel ? [cur[0] + x1, cur[1] + y1] : [x1, y1];
      const p2: [number, number] = rel ? [cur[0] + x, cur[1] + y] : [x, y];
      flattenQuad(cur, p1, p2, tol).forEach(pt => push(pt));
      cur = p2;
    } else if (C === 'Z') {
      if (hasCurrent) {
        current.closed = true;
        push(start);
        cur = [...start];
      }
    } else {
      i++; // unknown command — skip
    }
  }
  if (hasCurrent && current.points.length > 1) result.push(current);
  return result;
}

function flattenCubic(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], tol: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const steps = Math.max(8, Math.ceil(cubicLength(p0, p1, p2, p3) / tol));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    out.push(cubicAt(p0, p1, p2, p3, t));
  }
  return out;
}
function cubicAt(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], t: number): [number, number] {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}
function cubicLength(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number]) {
  return Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) +
    Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) +
    Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
}
function flattenQuad(p0: [number, number], p1: [number, number], p2: [number, number], tol: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const steps = Math.max(6, Math.ceil((Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1])) / tol));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
              u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
  }
  return out;
}
function flattenEllipse(cx: number, cy: number, rx: number, ry: number, m: DOMMatrix, tol: number): Polyline {
  const steps = Math.max(24, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / tol));
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push(transform(m, cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
  }
  return { points: pts, closed: true };
}

/** Generate G-code from polylines (CNC-style, pen on Z axis). With
 *  `opts.spindle` set, the job additionally opens with `M3 S…` and
 *  stops the tool with `M5` BEFORE the return-to-origin travel (so a
 *  laser never burns its way home) — laser mode keeps the same M3/M5
 *  shape. Without it the output is the classic pen model, unchanged. */
export function generateGCode(polylines: Polyline[], opts: PlotterOptions): string {
  const lines: string[] = [];
  lines.push('; Anchorworks — G-code output');
  lines.push(opts.unit === 'mm' ? 'G21 ; mm' : 'G20 ; inches');
  lines.push('G90 ; absolute');
  lines.push(`G0 Z${opts.penUpZ.toFixed(3)} F${opts.travelRate}`);
  const spindle = opts.spindle && opts.spindle.rpm > 0 ? opts.spindle : undefined;
  if (spindle) {
    lines.push(`M3 S${Math.round(spindle.rpm)}${spindle.laserMode ? ' ; laser on' : ''}`);
  }

  for (const pl of polylines) {
    if (pl.points.length < 2) continue;
    const [x0, y0] = pl.points[0];
    lines.push(`G0 X${x0.toFixed(3)} Y${y0.toFixed(3)} F${opts.travelRate}`);
    lines.push(`G1 Z${opts.penDownZ.toFixed(3)} F${opts.feedRate}`);
    for (let i = 1; i < pl.points.length; i++) {
      const [x, y] = pl.points[i];
      lines.push(`G1 X${x.toFixed(3)} Y${y.toFixed(3)} F${opts.feedRate}`);
    }
    lines.push(`G0 Z${opts.penUpZ.toFixed(3)} F${opts.travelRate}`);
  }
  if (spindle) lines.push('M5');
  lines.push('G0 X0 Y0');
  lines.push('M30 ; end');
  // Trailing newline: grbl (and the simulator) execute a line only when it
  // is terminated. Without it the NEXT whole-line command sent on the link —
  // `G92 X0 Y0` from Set origin, a `$J=` jog — was appended to `M30 ; end`
  // and swallowed by that comment, so Set origin silently did nothing after
  // a job.
  return `${lines.join('\n')}\n`;
}

/** Page footprint in plotter units: at least the geometry plus a margin,
 *  or half / full paper height when the geometry is smaller. */
function pageFootprint(polylines: Polyline[], opts: PlotterOptions): { pageW: number; pageH: number; unitsPerInput: number } {
  const unitsPerInput = opts.unit === 'mm' ? 40 : 1016; // HPGL plotter units
  let maxX = 0, maxY = 0;
  for (const pl of polylines) for (const [x, y] of pl.points) {
    const X = x * unitsPerInput, Y = y * unitsPerInput;
    if (X > maxX) maxX = X; if (Y > maxY) maxY = Y;
  }
  const pageW = Math.max(Math.ceil(maxX) + 200, Math.round(opts.paperHeightUnits * unitsPerInput / 2));
  const pageH = Math.max(Math.ceil(maxY) + 200, Math.round(opts.paperHeightUnits * unitsPerInput));
  return { pageW, pageH, unitsPerInput };
}

/** Dialect-specific opening statements. Cutters that accept FS/VS get the
 *  configured force/speed embedded (not just Graphtec — Roland-dialect
 *  clones need it in the file too, or they cut with whatever pressure the
 *  panel last had). The bare dialect targets real HP pen plotters, where
 *  FS/VS would be a command error, so it stays clean.
 *
 *  `initialize` false leaves out every `IN;`: on an HP-GL-compliant plotter
 *  `IN` resets P1/P2, which throws away an origin the operator just set
 *  with `IP;` (the app's Set origin). Calibration and positioning patterns
 *  exist to check where that origin is, so they are emitted without it. */
function hpglDialectHeader(opts: PlotterOptions, pageW: number, pageH: number): string[] {
  const dialect = opts.dialect ?? 'bare';
  const initialize = opts.initialize !== false;
  if (dialect === 'roland-camm') {
    // Matches the `TB25;11280,7920;CT1;` template from real Roland-flavoured
    // cutter files. TB sets overcut depth (corner overshoot for clean
    // tangential cuts), the bare-number statement is page size, CT1 selects
    // cut-through mode 1. Three IN's drain any prior state from the buffer
    // — superstitious but harmless and consistent with the reference files.
    const parts = [
      `TB${opts.rolandOvercutUnits};`,
      `${pageW},${pageH};`,
      'CT1;',
    ];
    if (initialize) parts.push('IN;', 'IN;', 'IN;');
    parts.push('PA;');
    if (opts.graphtecForce > 0) parts.push(`FS${Math.round(opts.graphtecForce)};`);
    if (opts.graphtecSpeed > 0) parts.push(`VS${Math.round(opts.graphtecSpeed)};`);
    return parts;
  }
  if (dialect === 'graphtec-fc') {
    const parts = initialize ? ['IN;', 'SP1;'] : ['SP1;'];
    if (opts.graphtecForce > 0) parts.push(`FS${Math.round(opts.graphtecForce)};`);
    if (opts.graphtecSpeed > 0) parts.push(`VS${Math.round(opts.graphtecSpeed)};`);
    parts.push('PA;');
    return parts;
  }
  // Without `IN;` (which selects absolute plotting) the mode is whatever the
  // last jog left behind — `PR` — so say it: every coordinate below is absolute.
  return initialize ? ['IN;', 'SP1;'] : ['SP1;', 'PA;'];
}

/** Dialect-specific closing statements. Roland ejects (`!PG;`) unless the
 *  operator disabled it to nest jobs on one piece of material. */
function hpglDialectFooter(opts: PlotterOptions, pageW: number): string[] {
  const dialect = opts.dialect ?? 'bare';
  if (dialect === 'roland-camm') {
    if (opts.ejectAfter === false) return [hpglTravel(0, 0)];
    // Park near top-right then page eject. The reference files use
    // x = pageW + ~200 (just past the geometry) which Roland treats as the
    // material advance position.
    return [hpglTravel(pageW + 200, 200), '!PG;'];
  }
  return [hpglTravel(0, 0), 'SP0;'];
}

/** ARMS registration block (GP-GL TB commands riding in the HP-GL stream).
 *  Every command is individually ETX-terminated; lengths go out in 0.1 mm
 *  steps. TB99 brackets the block (enter/leave setup), TB51 arm length,
 *  TB52 mark type, TB54 sensor origin, TB55 search direction, TB24 the
 *  expected mark rectangle. Source: open-graphtec-server marks.py,
 *  FC9000-validated. */
function armsRegistrationBlock(arms: NonNullable<PlotterOptions['arms']>): string[] {
  const d10 = (mm: number) => Math.round(mm * 10);
  return [
    'TB99\x03',
    `TB51,${d10(arms.armMm)}\x03`,
    `TB52,${arms.type}\x03`,
    'TB54,0,0\x03',
    'TB55,1\x03',
    `TB24,${d10(arms.rectW)},${d10(arms.rectH)}\x03`,
    'TB99\x03',
  ];
}

/** A pen-up travel to an absolute point, as two statements: `PU;` then
 *  `PAx,y;`. HP-GL allows the shorter `PUx,y;` and Roland's own files use
 *  it, but the Creation PCut CT630 lifts the pen on `PU x,y` and never
 *  moves (InkCut #425) — every board takes the two-statement form. */
export const hpglTravel = (x: number, y: number): string => `PU;PA${Math.round(x)},${Math.round(y)};`;

/** Generate HPGL (HP-GL pen plotter language). Units = plotter units (~1016/inch).
 *  The `dmpl` dialect is DM/PL rather than HP-GL — same geometry pipeline,
 *  another language (`generateDMPL`). */
export function generateHPGL(polylines: Polyline[], opts: PlotterOptions): string {
  if (opts.dialect === 'dmpl') return generateDMPL(polylines, opts);
  if (opts.arms && (opts.dialect ?? 'bare') !== 'graphtec-fc') {
    throw new Error('ARMS registration marks require the Graphtec dialect.');
  }
  const { pageW, pageH, unitsPerInput } = pageFootprint(polylines, opts);
  const parts: string[] = [...hpglDialectHeader(opts, pageW, pageH)];
  if (opts.arms) parts.push(...armsRegistrationBlock(opts.arms));

  // --- Geometry ---
  for (const pl of polylines) {
    if (pl.points.length < 2) continue;
    const [x0, y0] = pl.points[0];
    parts.push(hpglTravel(x0 * unitsPerInput, y0 * unitsPerInput));
    const rest = pl.points.slice(1).map(([x, y]) =>
      `${Math.round(x * unitsPerInput)},${Math.round(y * unitsPerInput)}`,
    ).join(',');
    parts.push(`PD${rest};`);
  }

  parts.push(...hpglDialectFooter(opts, pageW));
  // Leave ARMS mode after the footer — the Graphtec footer is a plain park
  // (`PU0,0; SP0;`, no `!PG` eject), so TB0 is the job's last statement.
  if (opts.arms) parts.push('TB0\x03');
  return parts.join('\n');
}

/** Generate DM/PL for the boards that do not take HP-GL (see dmpl.ts for the
 *  sources). Same placement and units as the HP-GL dialects; what differs:
 *
 *  • The header's `H` makes the blade's current position the origin — the
 *    'job' placement contract, "start where I put the head", made real by
 *    the machine. It is left out for 'page' placement (the origin must stay
 *    where the panel has it) and for the calibration patterns
 *    (`initialize: false`), which exist to check an origin the operator set.
 *  • No force or speed: no Chinese DM/PL board is documented to honour
 *    BP / V (the Vevor KH-870 ignores V), so the job never guesses.
 *  • Coordinates are never negative: these boards reject them, and the
 *    placement stage has already brought the job to the origin.
 *  • One statement per line, then back to the origin and `@`. */
function generateDMPL(polylines: Polyline[], opts: PlotterOptions): string {
  const { unitsPerInput } = pageFootprint(polylines, opts);
  const home = opts.initialize !== false && (opts.placement ?? 'job') !== 'page';
  const parts: string[] = [home ? DMPL_INIT_HOME : DMPL_INIT];
  const step = (v: number) => Math.max(0, Math.round(v * unitsPerInput));
  for (const pl of polylines) {
    if (pl.points.length < 2) continue;
    parts.push(...dmplPolyline(pl.points.map(([x, y]) => [step(x), step(y)] as [number, number])));
  }
  parts.push(dmplTravel(0, 0), DMPL_END);
  return parts.join('\n');
}

/** Convenience: build for current canvas. `cutOverride` lets the caller
 *  ship an explicit (e.g. colour-filtered) cut-path set instead of the whole
 *  store — used by the plotter dialog's cut-by-colour separation. */
export function buildPlotterOutput(
  format: 'gcode' | 'hpgl',
  opts: PlotterOptions,
  cutOverride?: CutPathLike[],
): string {
  // When the user has populated cut paths (offsets, traces, regmarks),
  // ship THOSE to the plotter instead of every visible canvas object —
  // that's the whole point of a cutter contour suite. Multi-pass cut
  // paths are replayed N times per the `passes` field. Falls back to
  // the SVG flatten when no cut paths exist, so the existing "send
  // canvas to plotter" workflow still works for users not using the
  // contour dialog.
  let polylines: Array<{ points: Array<[number, number]>; closed: boolean }>;
  let kinds: string[] | null = null;
  if (cutOverride !== undefined) {
    // Explicit set (e.g. colour-filtered) — honour it verbatim, never fall
    // back to the canvas SVG, even when it's empty (all swatches muted).
    ({ polylines, kinds } = cutPathsToPlotterPolylines(cutOverride, opts));
  } else {
    const cuts = readCutPathsFromStore();
    if (cuts && cuts.length > 0) {
      ({ polylines, kinds } = cutPathsToPlotterPolylines(cuts, opts));
    } else {
      polylines = svgToPolylines(exportSVG(), opts);
      // The canvas fallback carries no regmarks — compensate every polyline.
      // Without this the dialog's "drift compensation active" chip would lie
      // for the no-cut-paths workflow (caught by independent review: output
      // uncompensated while the UI claimed it was on).
      if (opts.drift) polylines = applyDriftToPolylines(polylines, opts.drift, opts);
    }
  }
  // Post-process in user-unit space: travel optimisation and HTV mirroring
  // are both invariant under the earlier uniform scale/translate, so this is
  // the one clean place to apply them for every output path. Kind ordering
  // is a hard constraint like inside-first: cut paths are partitioned by
  // kind rank FIRST and each group post-processed independently, so the
  // travel optimiser can only permute within a group — through-cuts, then
  // kiss-cuts, then the perf border (released last so the sheet stays
  // anchored to the carrier). A parallel `kinds` array applied after
  // postProcess would pair against permuted polylines and misrank.
  if (kinds) {
    const groups = new Map<number, Array<{ points: Array<[number, number]>; closed: boolean }>>();
    for (let i = 0; i < polylines.length; i++) {
      const r = CUT_KIND_RANK[kinds[i]] ?? 0;
      const g = groups.get(r);
      if (g) g.push(polylines[i]);
      else groups.set(r, [polylines[i]]);
    }
    // One mirror line for the whole job. The printed sheet is flipped as one
    // piece, so every kind must flip about the same line — each group about
    // its own centre slid the kinds apart (a kiss-cut window landed next to
    // its print), and disagreed with the canvas overlay, which flips the job.
    const mirrorLine = opts.mirror ? jobMirrorLine(polylines) : undefined;
    polylines = [...groups.entries()]
      .sort((a, b) => a[0] - b[0])
      .flatMap(([, g]) => postProcess(g, opts, mirrorLine));
  } else {
    polylines = postProcess(polylines, opts);
  }
  // Placement and copies come last, in machine orientation: by now Y is
  // already flipped for a bottom-left origin and the job is mirrored if it
  // will be, so "the corner nearest the origin" means what the blade sees.
  polylines = replicateJob(
    placeJob(polylines, opts.placement ?? 'job'), opts.copies ?? 1, opts.copyGapUnits ?? 0, opts.rows ?? 1, opts.rowGapUnits ?? opts.copyGapUnits ?? 0,
  );
  return format === 'gcode' ? generateGCode(polylines, opts) : generateHPGL(polylines, opts);
}

/**
 * 'job' placement: slide the finished geometry so its corner nearest the
 *  origin sits AT the origin — lower-left for a bottom-left origin, upper-
 *  left for a top-left one. The operator puts the head where the cut should
 * start and it starts there; where the artwork sits on the document page no
 * longer matters. 'page' leaves everything where the document had it.
 */
export function placeJob(polylines: Polyline[], placement: 'job' | 'page'): Polyline[] {
  if (placement === 'page' || polylines.length === 0) return polylines;
  let minX = Infinity;
  let minY = Infinity;
  for (const pl of polylines) for (const [x, y] of pl.points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || (minX === 0 && minY === 0)) return polylines;
  return polylines.map(pl => ({ ...pl, points: pl.points.map(([x, y]) => [x - minX, y - minY] as [number, number]) }));
}

/**
 * `copies` of a (placed) job in a row along X, `gap` apart in the job's
 *  unit — and `rows` of such rows along the feed direction, `rowGap` apart
 *  (one row unless told otherwise). Each copy is cut complete before the
 *  next begins — the head travels between copies, never through a finished
 *  one — and each row before the next, so the finished rows can be weeded
 *  while the machine goes on. `copies` × `rows` is the whole array: the
 *  way a batch of identical pieces is run off one roll.
 */
export function replicateJob(polylines: Polyline[], copies: number, gap: number, rows = 1, rowGap = gap): Polyline[] {
  const n = Math.max(1, Math.floor(Number.isFinite(copies) ? copies : 1));
  const m = Math.max(1, Math.floor(Number.isFinite(rows) ? rows : 1));
  if ((n === 1 && m === 1) || polylines.length === 0) return polylines;
  let maxX = -Infinity, maxY = -Infinity;
  for (const pl of polylines) for (const [x, y] of pl.points) {
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(maxX) || !Number.isFinite(maxY)) return polylines;
  // Pitch from the job's far edge plus the gap (not its width): a page-placed
  // row keeps the gap it was told.
  const pitchX = maxX + Math.max(0, Number.isFinite(gap) ? gap : 0);
  const pitchY = maxY + Math.max(0, Number.isFinite(rowGap) ? rowGap : 0);
  const out: Polyline[] = [];
  for (let r = 0; r < m; r++) {
    const dy = r * pitchY;
    for (let i = 0; i < n; i++) {
      const dx = i * pitchX;
      for (const pl of polylines) {
        out.push(r === 0 && i === 0
          ? pl
          : { closed: pl.closed, points: pl.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) });
      }
    }
  }
  return out;
}

/** The horizontal mirror line of a whole job (`minX + maxX` of its cut
 *  paths), or undefined when there is nothing to measure. */
function jobMirrorLine(polylines: Polyline[]): number | undefined {
  let minX = Infinity, maxX = -Infinity;
  for (const pl of polylines) for (const [x] of pl.points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  return Number.isFinite(minX) ? minX + maxX : undefined;
}

/** Apply order optimisation + mirroring per the options. Exported so the
 *  preview/stats UI can mirror the exact geometry the machine will receive.
 *
 *  `overcutMm` / `bladeOffsetMm` are millimetres — by name and in the UI —
 *  while `polylines` are in USER UNITS, which is inches for an inch job.
 *  They used to be applied as-is, so every inch-mode job cut an overcut and
 *  blade-offset loop 25.4× too large (0.25 mm became 0.25 in = 6.35 mm).
 *  `unit` is optional: a caller that passes already-converted user-unit
 *  values (plotterCalibration.ts) simply omits it and gets no conversion.
 *  `mirrorLine` is the job-wide mirror line when `polylines` is one group of
 *  a larger job (see `mirrorPolys`); without it the set mirrors about itself. */
export function postProcess(
  polylines: Array<{ points: Array<[number, number]>; closed: boolean }>,
  opts: Pick<PlotterOptions, 'optimize' | 'mirror' | 'overcutMm' | 'bladeOffsetMm' | 'reverse' | 'insideFirst'> & Partial<Pick<PlotterOptions, 'unit'>>,
  mirrorLine?: number,
): Array<{ points: Array<[number, number]>; closed: boolean }> {
  let out = polylines;
  if (opts.optimize) out = optimizeOrder(out);
  // Inside-first is a hard ordering constraint, applied after travel optimise
  // (which it stably preserves within each containment band).
  if (opts.insideFirst) out = sortInsideFirst(out);
  if (opts.reverse) out = reversePolys(out);
  const mmPerUnit = opts.unit === 'in' ? 25.4 : 1; // mm → user units
  if (opts.overcutMm > 0) out = applyOvercut(out, opts.overcutMm / mmPerUnit);
  // Blade-offset loops go on after overcut and before mirroring, so the
  // mirror flips the finished (looped) geometry.
  const bladeOffsetMm = opts.bladeOffsetMm ?? 0;
  if (bladeOffsetMm > 0) out = applyBladeOffset(out, bladeOffsetMm / mmPerUnit);
  if (opts.mirror) out = mirrorPolys(out, 'h', mirrorLine);
  return out;
}

/**
 * A small calibration pattern — a 20mm square enclosing a 10mm triangle —
 * so the operator can dial in blade force / offset on a scrap before
 * committing the real job. Every cutter UI has this ("test cut"); it
 * ignores the document entirely.
 *
 * It is cut where a job would be: under job placement (the default) its
 * corner sits on the origin — at the blade —, under page placement 10 mm in
 * from the origin. (Before 0.21 it went 10 mm in from the far end of the
 * page: with a 297 mm material, a 270 mm trip up the sheet for a 20 mm
 * square.) And like every *Calibrate & test* pattern it never resets the
 * machine (`IN;`, which on an HP-GL plotter throws away the origin set on
 * the panel) and never feeds the sheet: it is the first thing an operator
 * presses after setting the origin, and that origin has to survive it.
 */
export function buildTestCut(format: 'gcode' | 'hpgl', opts: PlotterOptions): string {
  const scale = opts.unit === 'mm' ? 1 : 1 / 25.4; // pattern is authored in mm
  // Generator coordinates already count from the machine origin — up the
  // page for a bottom-left origin, down it for a top-left one — so "10 mm in
  // from the origin" is 10 mm on both axes, whatever the page height.
  const ox = 10 * scale, oy = 10 * scale;
  const sq = 20 * scale, tri = 10 * scale;
  const square: Array<[number, number]> = [
    [ox, oy], [ox + sq, oy], [ox + sq, oy + sq], [ox, oy + sq], [ox, oy],
  ];
  const cx = ox + sq / 2;
  const triangle: Array<[number, number]> = [
    [cx, oy + (sq - tri) / 2],
    [cx + tri / 2, oy + (sq + tri) / 2],
    [cx - tri / 2, oy + (sq + tri) / 2],
    [cx, oy + (sq - tri) / 2],
  ];
  const base: PlotterOptions = { ...opts, arms: undefined, copies: 1, ejectAfter: false, initialize: false };
  // The job's own pipeline — overcut, blade offset and mirror as the real
  // output applies them — minus what a 20 mm test never carries: copies, ARMS, the sheet feed, `IN;`.
  const placed = placeJob(postProcess([{ points: square, closed: true }, { points: triangle, closed: true }], base), base.placement ?? 'job');
  return format === 'gcode' ? generateGCode(placed, base) : generateHPGL(placed, base);
}

/**
 * Force test strip — `count` 10mm squares in a row, each cut at a
 * different blade pressure (startForce, +step each). The classic one-pass
 * calibration: run it on scrap, weed the squares left→right, and the
 * first one that lifts cleanly tells the force to use. The job embeds
 * a FS statement before each square (works on Roland-dialect clones and
 * Graphtec) and restores the configured force at the end.
 *
 * G-code pen plotters have no force concept — they get the plain test cut.
 * So do DM/PL boards: no Chinese DM/PL board is documented to take a force
 * command over the link (BP is classic DM/PL only), and a strip of squares
 * that all cut at the panel's pressure proves nothing.
 * Placed and sent like the test cut (see buildTestCut): where the blade is,
 * no reset, no sheet feed.
 */
export function buildForceTest(
  format: 'gcode' | 'hpgl',
  opts: PlotterOptions,
  startForce = 30,
  step = 10,
  count = 5,
): string {
  if (format === 'gcode' || opts.dialect === 'dmpl') return buildTestCut(format, opts);
  count = Math.max(1, Math.min(12, Math.round(count)));
  step = Math.max(1, Math.round(step));
  startForce = Math.max(1, Math.round(startForce));

  const scale = opts.unit === 'mm' ? 1 : 1 / 25.4; // the strip is authored in mm
  const sq = 10 * scale;
  const pitch = sq + 4 * scale; // 4mm gap between squares
  const ox = 10 * scale, oy = 10 * scale; // mm in from the origin, like the test cut
  const base: PlotterOptions = { ...opts, arms: undefined, ejectAfter: false, initialize: false };

  const forceAt = (i: number) => startForce + step * i;
  const squares: Array<Array<[number, number]>> = [];
  for (let i = 0; i < count; i++) {
    const x0 = ox + i * pitch;
    squares.push([
      [x0, oy], [x0 + sq, oy], [x0 + sq, oy + sq], [x0, oy + sq], [x0, oy],
    ]);
  }
  const placed = placeJob(squares.map(points => ({ points, closed: true })), base.placement ?? 'job');

  const { pageW, pageH, unitsPerInput } = pageFootprint(placed, base);
  const U = (v: number) => Math.round(v * unitsPerInput);
  const parts: string[] = [...hpglDialectHeader(base, pageW, pageH)];
  for (let i = 0; i < count; i++) {
    const pts = placed[i].points;
    parts.push(`FS${forceAt(i)};`);
    parts.push(hpglTravel(pts[0][0] * unitsPerInput, pts[0][1] * unitsPerInput));
    parts.push(`PD${pts.slice(1).map(([x, y]) => `${U(x)},${U(y)}`).join(',')};`);
  }
  // Restore the operator's configured force so the next job isn't left at
  // the highest test pressure.
  if (opts.graphtecForce > 0) parts.push(`FS${Math.round(opts.graphtecForce)};`);
  parts.push(...hpglDialectFooter(base, pageW));
  return parts.join('\n');
}

/** Cut-path shape the pipeline consumes — the store's CutPath satisfies it,
 *  and so does any hand-built override (kind defaults to a through-cut). */
type CutPathLike = { points: Array<[number, number]>; closed: boolean; passes?: number; kind?: string };

/** Kind-rank for cut ordering: 0 through-cut (outline/trace/manual/regmark),
 *  1 kiss (sticker layer only), 2 perf (border released last). String-keyed
 *  so this compiles against any vintage of the CutPath kind union. */
const CUT_KIND_RANK: Record<string, number> = { kiss: 1, perf: 2 };

/**
 * Adapter from the editor's mm-space CutPath objects to the user-unit
 * polyline shape generateGCode / generateHPGL expect. Honours the
 * `passes` field by replaying each polyline N times back-to-back —
 * cutters with stubborn vinyl just need more bites at the same path.
 * Returns the polylines plus a parallel `kinds` array (index-aligned with
 * the PRE-postProcess order) so the caller can partition through-cuts /
 * kiss / perf groups before post-processing. Zero-point
 * paths are skipped (the generators would drop them anyway) to keep the
 * two arrays index-aligned.
 */
function cutPathsToPlotterPolylines(
  cuts: CutPathLike[],
  opts: PlotterOptions,
): { polylines: Array<{ points: Array<[number, number]>; closed: boolean }>; kinds: string[] } {
  // CutPath coords are in mm. plotter polylines are in `opts.unit`.
  // When opts.unit === 'in', divide by 25.4. When 'mm', identity.
  // Y is also paper-down here; if the caller flagged originBottomLeft
  // we flip via `paperHeightUnits`.
  const scale = opts.unit === 'mm' ? 1 : 1 / 25.4;
  const out: Array<{ points: Array<[number, number]>; closed: boolean }> = [];
  const kinds: string[] = [];
  // Segmented drift compensation (mm space, BEFORE the unit scale) — one
  // seam covers every consumer of this function: send, save, layered
  // per-colour jobs, and the code view. Test cuts don't route through here.
  // Regmarks are excluded inside the math (sensor reference frame).
  const drifted: CutPathLike[] = opts.drift
    ? applyDriftCompensation(cuts, {
        top: { dxMm: opts.drift.topDxMm, dyMm: opts.drift.topDyMm },
        bottom: { dxMm: opts.drift.bottomDxMm, dyMm: opts.drift.bottomDyMm },
      }).paths
    : cuts;
  for (const c of drifted) {
    if (c.points.length === 0) continue;
    const kind = c.kind ?? 'manual';
    const passes = Math.max(1, c.passes ?? 1);
    for (let p = 0; p < passes; p++) {
      const pts = c.points.map(([x, y]) => {
        const ux = x * scale;
        const uy = opts.originBottomLeft ? (opts.paperHeightUnits - y * scale) : y * scale;
        return [ux, uy] as [number, number];
      });
      out.push({ points: pts, closed: c.closed });
      kinds.push(kind);
    }
  }
  return { polylines: out, kinds };
}

/**
 * Read the editor's cut-path store. The static import at the top of the
 * file is safe — editor.ts has zero imports from plotter.ts so there's
 * no circular dep risk.
 */
function readCutPathsFromStore(): CutPathLike[] | null {
  return useEditor.getState().cutPaths ?? null;
}

/** Native-shell port descriptor — mirrors the `SerialPortDescriptor`
 *  serialized by `src-tauri/src/lib.rs#serial_list_ports`. */
export interface NativeSerialPort {
  path: string;
  kind: 'usb' | 'bluetooth' | 'pci' | 'unknown';
  manufacturer?: string;
  vid?: number;
  pid?: number;
  product?: string;
}

/**
 * Enumerate serial ports the OS knows about. Returns `null` under the PWA
 * (Web Serial doesn't expose enumeration without a user gesture per port);
 * a populated array under Tauri. Callers should treat `null` as "show the
 * Web Serial requestPort() chooser instead of an in-app picker".
 */
export async function listSerialPorts(): Promise<NativeSerialPort[] | null> {
  if (!isTauri()) return null;
  return callNative<NativeSerialPort[]>('serial_list_ports', undefined, async () => []);
}

/**
 * Send text to a serial-connected device. Web path uses the Web Serial
 * `requestPort()` chooser (Chrome/Edge only). Native path routes through
 * Tauri's `serial_send` command — `port` is optional; when omitted we use
 * the first USB port if there's exactly one, otherwise throw a clear error.
 */
export async function sendOverSerial(text: string, baud = 115200, port?: string): Promise<void> {
  if (isTauri()) {
    let target = port;
    if (!target) {
      const ports = await callNative<NativeSerialPort[]>('serial_list_ports', undefined, async () => []);
      const usbPorts = ports.filter(p => p.kind === 'usb');
      if (usbPorts.length === 1) target = usbPorts[0].path;
      else if (ports.length === 1) target = ports[0].path;
      else if (ports.length === 0) throw new Error('No serial ports detected. Plug in the plotter and try again.');
      else throw new Error(`Multiple serial ports detected (${ports.map(p => p.path).join(', ')}). Pick one in the Plotter dialog.`);
    }
    await callNative<void>('serial_send', { path: target, baud, payload: text }, async () => undefined);
    return;
  }

  type SerialNav = Navigator & { serial?: { requestPort: () => Promise<SerialPortLike> } };
  type SerialPortLike = {
    open: (o: { baudRate: number }) => Promise<void>;
    writable: WritableStream<Uint8Array>;
    close: () => Promise<void>;
  };
  const nav = navigator as SerialNav;
  if (!nav.serial) throw new Error('Web Serial API not available — use Chrome or Edge over HTTPS / localhost.');
  const webPort = await nav.serial.requestPort();
  await webPort.open({ baudRate: baud });
  const writer = webPort.writable.getWriter();
  const encoder = new TextEncoder();
  const chunks = text.match(/[\s\S]{1,256}/g) ?? [];
  for (const chunk of chunks) await writer.write(encoder.encode(chunk));
  writer.releaseLock();
  await webPort.close();
}
