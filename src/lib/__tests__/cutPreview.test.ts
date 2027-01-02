import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeCanvasCutPreview, cutPathBBox, fitArray, paperHeightToMm, previewGeometry, svgTransformsToCss, toCanvasCutPreview,
} from '../cutPreview';
import { useEditor, type CanvasCutPreview, type CutPath } from '../../store/editor';
import { History } from '../history';
import { replicateJob } from '../plotter';

/**
 * Canvas cut preview data layer. The rule under test is the Plotter dialog's
 * own (`previewPaths`): colour-active cut paths when the store has any,
 * otherwise the exported canvas SVG flattened by the plotter's own pipeline.
 * The canvas is a stub that only answers toSVG(); the flattener needs
 * DOMMatrix / DOMPoint, which jsdom lacks — they get the same identity shim
 * plotter.test.ts uses.
 */

const { canvasStub } = vi.hoisted(() => ({
  canvasStub: { toSVG: vi.fn<() => string>(() => '') },
}));

vi.mock('../canvasEngine', () => ({
  getCanvas: () => canvasStub,
}));

beforeAll(() => {
  const g = globalThis as { DOMPoint?: unknown; DOMMatrix?: unknown };
  if (!g.DOMPoint) {
    g.DOMPoint = class {
      x: number;
      y: number;
      constructor(x = 0, y = 0) {
        this.x = x;
        this.y = y;
      }
    };
  }
  if (!g.DOMMatrix) {
    // Identity only: transform strings throw, which makes the flattener
    // fall back to the parent matrix.
    g.DOMMatrix = class {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      constructor(init?: string | number[]) {
        if (typeof init === 'string') throw new Error('string transforms not supported in the shim');
      }
      multiply(): unknown {
        return this;
      }
      transformPoint(p: { x: number; y: number }): { x: number; y: number } {
        return { x: p.x, y: p.y };
      }
    };
  }
});

const MM_PER_PX = 1 / 3.7795;

/** A 400 × 300 px canvas SVG holding one 100 px square (plus one unusable shape). */
const SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">',
  '<rect x="NaN" y="0" width="10" height="10" fill="#ffffff" />',
  '<path d="M 100 100 L 200 100 L 200 200 L 100 200 Z" fill="rgb(255,0,0)" />',
  '</svg>',
].join('');

const outline = (id: string, points: Array<[number, number]>, color?: string, kind: CutPath['kind'] = 'outline'): CutPath => ({
  id, points, closed: true, kind, ...(color ? { color } : {}),
});
const SQUARE = outline('sq', [[20, 30], [80, 30], [80, 70], [20, 70], [20, 30]]);
const MARK = outline('mark', [[5, 5], [5, 15], [15, 15]], '#000000', 'regmark');
const RED = outline('red', [[0, 0], [10, 0], [10, 10]], '#ff0000');

beforeEach(() => {
  canvasStub.toSVG.mockReset().mockReturnValue('');
  useEditor.setState({ cutPaths: [], canvasCutPreview: null });
});

describe('computeCanvasCutPreview — path selection', () => {
  it('uses the store cut paths verbatim when there are any, without reading the canvas', () => {
    useEditor.setState({ cutPaths: [SQUARE, MARK] });
    canvasStub.toSVG.mockReturnValue(SVG);
    const result = computeCanvasCutPreview();
    expect(result.paths).toEqual([SQUARE, MARK]);
    expect(result.source).toBe('cutPaths');
    expect(result.bboxMm).toEqual({ x0: 5, y0: 5, x1: 80, y1: 70 });
    expect(canvasStub.toSVG).not.toHaveBeenCalled();
  });

  it('drops paths whose colour is muted (cut-by-colour), keeping colourless reg marks', () => {
    useEditor.setState({ cutPaths: [SQUARE, MARK, RED] });
    const result = computeCanvasCutPreview({ mutedColors: ['#ff0000'] });
    expect(result.paths.map(p => p.id)).toEqual(['sq', 'mark']);
    expect(computeCanvasCutPreview().paths).toHaveLength(3);
  });

  it('falls back to flattening the exported canvas SVG (mm, top-left document space)', () => {
    canvasStub.toSVG.mockReturnValue(SVG);
    const result = computeCanvasCutPreview();
    expect(result.source).toBe('canvas');
    expect(result.paths).toHaveLength(1);
    expect(result.paths[0]).toMatchObject({ id: 'canvas-0', closed: true, kind: 'outline' });
    expect(result.paths[0].points).toHaveLength(5);
    expect(result.paths[0].points[0]).toEqual(result.paths[0].points[4]);
    const mm = (px: number): number => px * MM_PER_PX;
    expect(result.paths[0].points[0][0]).toBeCloseTo(mm(100), 9);
    expect(result.paths[0].points[0][1]).toBeCloseTo(mm(100), 9);
    expect(result.paths[0].points[2][0]).toBeCloseTo(mm(200), 9);
    expect(result.paths[0].points[2][1]).toBeCloseTo(mm(200), 9);
    expect(result.bboxMm!.x0).toBeCloseTo(mm(100), 9);
    expect(result.bboxMm!.y1).toBeCloseTo(mm(200), 9);
    // The shape with a non-finite coordinate (the canvas background case) is dropped.
    expect(result.paths.every(p => p.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)))).toBe(true);
  });

  it('returns an empty preview when there is no canvas, the canvas is empty or toSVG() fails', () => {
    const empty = { paths: [], bboxMm: null, source: 'canvas' };
    canvasStub.toSVG.mockReturnValue('');
    expect(computeCanvasCutPreview()).toEqual(empty);
    expect(computeCanvasCutPreview({ canvas: null })).toEqual(empty);
    expect(computeCanvasCutPreview({ canvas: { toSVG: () => { throw new Error('tainted'); } } })).toEqual(empty);
    expect(canvasStub.toSVG).toHaveBeenCalledTimes(1);
  });

  it('accepts an explicit canvas instead of the live one', () => {
    expect(computeCanvasCutPreview({ canvas: { toSVG: () => SVG } }).paths).toHaveLength(1);
    expect(canvasStub.toSVG).not.toHaveBeenCalled();
  });
});

describe('svgTransformsToCss', () => {
  it('rewrites SVG transform lists into the CSS grammar DOMMatrix accepts', () => {
    expect(svgTransformsToCss('<g transform="matrix(1 0 0 1 10 20)">')).toBe('<g transform="matrix(1, 0, 0, 1, 10, 20)">');
    expect(svgTransformsToCss('transform="translate(10 20)"')).toBe('transform="translate(10px, 20px)"');
    expect(svgTransformsToCss('transform="translate(10,20)"')).toBe('transform="translate(10px, 20px)"');
    expect(svgTransformsToCss('transform="rotate(45)"')).toBe('transform="rotate(45)"');
    expect(svgTransformsToCss('transform="scale(-1 1)"')).toBe('transform="scale(-1, 1)"');
  });

  it('leaves anything that is not a plain numeric list alone', () => {
    const untouched = '<g data-x="matrix(1 0 0 1 1 2)" transform="matrix(a b)" transform2="translate(1 2)">';
    expect(svgTransformsToCss(untouched)).toBe(untouched);
  });
});

describe('cutPathBBox / paperHeightToMm', () => {
  it('returns null for no points and the exact extent otherwise', () => {
    expect(cutPathBBox([])).toBeNull();
    expect(cutPathBBox([{ points: [] }])).toBeNull();
    expect(cutPathBBox([outline('a', [[10, -2], [4, 8]])])).toEqual({ x0: 4, y0: -2, x1: 10, y1: 8 });
  });

  it('converts the paper height to mm', () => {
    expect(paperHeightToMm(210, 'mm')).toBe(210);
    expect(paperHeightToMm(8.5, 'in')).toBeCloseTo(215.9, 9);
  });
});

describe('previewGeometry — document → machine mapping', () => {
  // These cases pin the PAGE-anchored numbers; the job-anchored default has
  // its own describe below.
  const preview = (over: Partial<CanvasCutPreview> = {}): CanvasCutPreview => ({
    paths: [SQUARE, MARK], originBottomLeft: true, paperHeightMm: 210, mirror: false, placement: 'page', ...over,
  });

  it('bottom-left origin: the origin sits at the document bottom-left and Y is flipped', () => {
    const g = previewGeometry(preview());
    expect(g.originMm).toEqual({ x: 0, y: 210 });
    expect(g.xSign).toBe(1);
    expect(g.materialTopMm).toBe(0);
    expect(g.materialBottomMm).toBe(210);
    expect(g.machineBboxMm).toEqual({ x0: 5, y0: 210 - 70, x1: 80, y1: 210 - 5 });
    expect(g.ghostPaths).toBeNull();
    expect(g.outside).toEqual([false, false]);
  });

  it('top-left origin: the origin sits at the document top-left and Y is not flipped', () => {
    const g = previewGeometry(preview({ originBottomLeft: false }));
    expect(g.originMm).toEqual({ x: 0, y: 0 });
    expect(g.machineBboxMm).toEqual({ x0: 5, y0: 5, x1: 80, y1: 70 });
  });

  it('flags paths that run past the material band or left of the origin', () => {
    const tall = outline('tall', [[20, 150], [40, 150], [40, 230]]);
    const left = outline('left', [[-5, 20], [10, 20]]);
    const g = previewGeometry(preview({ paths: [SQUARE, tall, left] }));
    expect(g.outside).toEqual([false, true, true]);
    // The same paths fit when the material is tall enough.
    expect(previewGeometry(preview({ paths: [SQUARE, tall], paperHeightMm: 297 })).outside).toEqual([false, false]);
  });

  it('mirror: the blade path is the mirrored ghost, +X points left, the job keeps its size', () => {
    const g = previewGeometry(preview({ mirror: true }));
    expect(g.xSign).toBe(-1);
    expect(g.ghostPaths).toHaveLength(2);
    // mirrorPolys flips about the job's own centre (x0 + x1 = 85).
    expect(g.ghostPaths![0].points).toEqual([[65, 30], [5, 30], [5, 70], [65, 70], [65, 30]]);
    expect(g.ghostPaths![0].id).toBe('sq#mirror');
    expect(g.ghostPaths![0].kind).toBe('outline');
    expect(g.ghostPaths![1].kind).toBe('regmark');
    expect(cutPathBBox(g.ghostPaths!)).toEqual(g.bboxMm);
    expect([g.machineBboxMm!.x1 - g.machineBboxMm!.x0, g.machineBboxMm!.y1 - g.machineBboxMm!.y0]).toEqual([75, 65]);
    // Mirroring keeps the job's bounding box, so a job that starts left of
    // the origin still reaches negative machine X after the flip.
    const stray = previewGeometry({ paths: [outline('s', [[-5, 20], [10, 20]])], originBottomLeft: true, paperHeightMm: 210, mirror: true, placement: 'page' });
    expect(stray.outside).toEqual([true]);
    expect(stray.machineBboxMm!.x0).toBe(-5);
  });

  it('a known material width flags what runs past it and names its far edge', () => {
    const wide = previewGeometry(preview({ paths: [SQUARE], materialWidthMm: 60 }));
    expect(wide.outside).toEqual([true]); // the square reaches x = 80
    expect(wide.materialRightMm).toBe(60);
    expect(previewGeometry(preview({ paths: [SQUARE], materialWidthMm: 600 })).outside).toEqual([false]);
    expect(previewGeometry(preview({ paths: [SQUARE], materialWidthMm: 0 })).materialRightMm).toBeNull(); // 0 = not told
    expect(previewGeometry(preview({ paths: [SQUARE] })).materialRightMm).toBeNull();
  });

  it('copies count: the last copy in the row is the one that leaves a known width', () => {
    const row = (copies: number) => previewGeometry(preview({ paths: [SQUARE], placement: 'job', materialWidthMm: 130, copies, copyGapMm: 5 }));
    // The square is 60 mm wide; the generator's pitch is its far edge plus the gap.
    expect(row(1)).toMatchObject({ outside: [false], copies: 1, rowEndMm: 60 });
    expect(row(2)).toMatchObject({ outside: [false], rowEndMm: 125 }); // 65..125 — inside 130
    expect(row(3)).toMatchObject({ outside: [true], rowEndMm: 190 }); // the third copy reaches 190
    // Nothing said about copies is one copy; so are nonsense values.
    expect(previewGeometry(preview({ paths: [SQUARE], placement: 'job', materialWidthMm: 130 }))).toMatchObject({ copies: 1, rowEndMm: 60 });
    expect(previewGeometry(preview({ paths: [SQUARE], placement: 'job', materialWidthMm: 130, copies: -2 }))).toMatchObject({ copies: 1, outside: [false] });
    // Page placement keeps the job's offset, and the pitch is still its far edge plus the gap: 20..80, then 105..165.
    expect(previewGeometry(preview({ paths: [SQUARE], placement: 'page', materialWidthMm: 150, copies: 2, copyGapMm: 5 }))).toMatchObject({ outside: [true], rowEndMm: 165 });
    // The same pitch as the output: plotter.ts replicateJob on the same job.
    const copy = replicateJob([{ points: [[0, 0], [60, 0], [60, 40], [0, 40], [0, 0]], closed: true }], 3, 5);
    const farEdge = Math.max(...copy.map(p => Math.max(...p.points.map(([x]) => x))));
    expect(farEdge).toBe(row(3).rowEndMm);
  });

  it('rows count: the last row is the one that leaves a known length — and the picture and the output agree on the pitch', () => {
    const grid = (rows: number, over: Partial<CanvasCutPreview> = {}) =>
      previewGeometry(preview({ paths: [SQUARE], placement: 'job', paperHeightMm: 130, rows, rowGapMm: 10, ...over }));
    // The square is 40 mm tall; the generator's pitch is its far edge plus the gap: 50.
    expect(grid(1)).toMatchObject({ outside: [false], rows: 1, farEndMm: 40 });
    expect(grid(2)).toMatchObject({ outside: [false], rows: 2, farEndMm: 90 }); // row 2: 50..90 — inside 130
    expect(grid(3)).toMatchObject({ outside: [true], farEndMm: 140 }); // the third row reaches 140
    // Nothing said is one row; so are nonsense values; the row gap falls back to the copy gap.
    expect(previewGeometry(preview({ paths: [SQUARE], placement: 'job', paperHeightMm: 130 }))).toMatchObject({ rows: 1, farEndMm: 40 });
    expect(grid(-2)).toMatchObject({ rows: 1, outside: [false] });
    expect(grid(2, { rowGapMm: undefined, copyGapMm: 25 })).toMatchObject({ rowPitchMm: 65, farEndMm: 105 });
    // The same pitch as the output: plotter.ts replicateJob on the same job.
    const out = replicateJob([{ points: [[0, 0], [60, 0], [60, 40], [0, 40], [0, 0]], closed: true }], 1, 5, 3, 10);
    expect(Math.max(...out.map(p => Math.max(...p.points.map(([, y]) => y))))).toBe(grid(3).farEndMm);
    // Rows and a narrow width both count.
    expect(grid(2, { materialWidthMm: 50, copies: 2 })).toMatchObject({ outside: [true], rowEndMm: 120, farEndMm: 90 }); // copies at a 60 pitch: no copy gap told
  });

  it('handles an empty preview', () => {
    const g = previewGeometry({ paths: [], originBottomLeft: false, paperHeightMm: 210, mirror: false });
    expect(g.bboxMm).toBeNull();
    expect(g.machineBboxMm).toBeNull();
    expect(g.outside).toEqual([]);
    expect(g.originMm).toEqual({ x: 0, y: 0 });
    expect(g.placement).toBe('job'); // the default when nothing is said
    expect(g.materialRightMm).toBeNull();
    expect(g.copies).toBe(1);
  });

  it('toCanvasCutPreview pairs a result with the Plotter settings as the store payload', () => {
    useEditor.setState({ cutPaths: [SQUARE, RED] });
    const result = computeCanvasCutPreview({ mutedColors: ['#ff0000'] });
    const payload = toCanvasCutPreview(result, { originBottomLeft: false, paperHeightMm: 148, mirror: true, placement: 'job', materialWidthMm: 610 });
    expect(payload).toEqual({ paths: [SQUARE], originBottomLeft: false, paperHeightMm: 148, mirror: true, placement: 'job', materialWidthMm: 610 });
    expect('source' in payload).toBe(false);
    expect(toCanvasCutPreview(result, { originBottomLeft: false, paperHeightMm: 148, mirror: false, copies: 3, copyGapMm: 5 })).toMatchObject({ copies: 3, copyGapMm: 5 });
  });
});

describe('canvasCutPreview store slice', () => {
  /** In-memory canvas stub with just what History needs. */
  function makeStubCanvas() {
    const state = { value: 'state-0' };
    const stub = {
      toJSON: () => state.value,
      loadFromJSON: async (s: unknown) => { state.value = s as string; },
      renderAll: () => {},
    };
    return { stub: stub as unknown as Parameters<History['init']>[0], state };
  }

  it('starts null and the setter stores / clears it', () => {
    expect(useEditor.getState().canvasCutPreview).toBeNull();
    const value: CanvasCutPreview = { paths: [SQUARE], originBottomLeft: true, paperHeightMm: 210, mirror: false };
    useEditor.getState().setCanvasCutPreview(value);
    expect(useEditor.getState().canvasCutPreview).toBe(value);
    useEditor.getState().setCanvasCutPreview(null);
    expect(useEditor.getState().canvasCutPreview).toBeNull();
  });

  it('is not serialised into history snapshots and never pushes an undo entry', async () => {
    const history = new History({ limit: 20 });
    const { stub, state } = makeStubCanvas();
    history.init(stub);
    useEditor.getState().setCanvasCutPreview({ paths: [SQUARE], originBottomLeft: true, paperHeightMm: 100, mirror: true });
    // Changing only the preview must not create a history step…
    history.capture(stub);
    expect(history.canUndo()).toBe(false);
    // …and no snapshot may carry the slice.
    const stack = (history as unknown as { stack: Array<Record<string, unknown>> }).stack;
    expect(stack).toHaveLength(1);
    expect(Object.keys(stack[0]).sort()).toEqual(['canvas', 'cutPaths']);
    expect(JSON.stringify(stack)).not.toContain('canvasCutPreview');

    // A real edit, then undo: history restores cut paths only — the preview survives untouched.
    state.value = 'state-1';
    useEditor.getState().setCutPaths([SQUARE]);
    history.capture(stub);
    expect(history.canUndo()).toBe(true);
    await history.undo(stub);
    expect(state.value).toBe('state-0');
    expect(useEditor.getState().cutPaths).toEqual([]);
    expect(useEditor.getState().canvasCutPreview).toMatchObject({ paperHeightMm: 100, mirror: true });
  });
});

describe("previewGeometry — 'job' placement (the default since 0.22)", () => {
  // Artwork drawn well away from the page corner, as it usually is.
  const ART = outline('art', [[120, 150], [220, 150], [220, 250], [120, 250], [120, 150]]);
  const job = (over: Partial<CanvasCutPreview> = {}): CanvasCutPreview => ({
    paths: [ART], originBottomLeft: true, paperHeightMm: 210, mirror: false, ...over,
  });

  it('bottom-left origin: the job\'s lower-left IS the origin — wherever the art sat on the page', () => {
    const g = previewGeometry(job());
    expect(g.placement).toBe('job');
    expect(g.originMm).toEqual({ x: 120, y: 250 });
    expect(g.machineBboxMm).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
    // The material runs up from the origin line for the page length.
    expect(g.materialTopMm).toBe(250 - 210);
    expect(g.materialBottomMm).toBe(250);
    expect(g.outside).toEqual([false]);
  });

  it("a different paper height moves nothing — the generator's placeJob cancels the flip constant", () => {
    const a = previewGeometry(job({ paperHeightMm: 297 }));
    const b = previewGeometry(job({ paperHeightMm: 210 }));
    expect(a.machineBboxMm).toEqual(b.machineBboxMm);
    expect(a.originMm).toEqual(b.originMm);
  });

  it('top-left origin: the job\'s UPPER-left is the origin, Y down from there', () => {
    const g = previewGeometry(job({ originBottomLeft: false }));
    expect(g.originMm).toEqual({ x: 120, y: 150 });
    expect(g.machineBboxMm).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
    expect(g.materialTopMm).toBe(150);
    expect(g.materialBottomMm).toBe(360);
  });

  it('mirror: the origin moves to the job\'s far side and +X points left', () => {
    const g = previewGeometry(job({ mirror: true }));
    expect(g.xSign).toBe(-1);
    expect(g.originMm).toEqual({ x: 220, y: 250 });
    expect(g.machineBboxMm).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
  });

  it('only the material can be left: too tall for the page length, too wide for a known roll', () => {
    expect(previewGeometry(job({ paperHeightMm: 80 })).outside).toEqual([true]);
    expect(previewGeometry(job({ paperHeightMm: 100 })).outside).toEqual([false]);
    expect(previewGeometry(job({ materialWidthMm: 60 })).outside).toEqual([true]);
    expect(previewGeometry(job({ materialWidthMm: 100 })).outside).toEqual([false]);
    expect(previewGeometry(job({ materialWidthMm: 600 })).materialRightMm).toBe(120 + 600);
    expect(previewGeometry(job({ materialWidthMm: 600, mirror: true })).materialRightMm).toBe(220 - 600);
  });

  it('nothing to measure: the origin falls back to the page corner', () => {
    const g = previewGeometry({ paths: [], originBottomLeft: true, paperHeightMm: 210, mirror: false });
    expect(g.originMm).toEqual({ x: 0, y: 210 });
  });
});

describe('fitArray — copies × rows that fill a known material', () => {
  it('counts at the generator\'s own pitch (the job\'s far edge plus the gap)', () => {
    // 100 × 60 job, 5 mm gaps: pitch 105 × 65. Across 300: 1 + ⌊200 / 105⌋ = 2;
    // along 500: 1 + ⌊440 / 65⌋ = 7.
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, 300, 500)).toEqual({ copies: 2, rows: 7 });
    // Exactly filling counts the last piece: 100 + 2 × 105 = 310.
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, 310, 60)).toEqual({ copies: 3, rows: 1 });
  });

  it('an unknown limit — or one the first piece overruns — leaves that count at 1', () => {
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, null, 500)).toEqual({ copies: 1, rows: 7 });
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, 0, 500)).toEqual({ copies: 1, rows: 7 });
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, 300, null)).toEqual({ copies: 2, rows: 1 });
    expect(fitArray({ x1: 100, y1: 60 }, 5, 5, 80, 50)).toEqual({ copies: 1, rows: 1 });
  });

  it('a page-placed job counts from where it sits — at the generator\'s pitch, its far edge plus the gap', () => {
    // The first piece ends at x = 160; replicateJob puts the next 165 further
    // on (the far edge plus the gap, whatever the piece's own width): 325
    // fits a 330 mm sheet, 490 does not.
    expect(fitArray({ x1: 160, y1: 60 }, 5, 5, 330, 500)).toEqual({ copies: 2, rows: 7 });
    expect(fitArray({ x1: 160, y1: 60 }, 5, 5, 300, 500)).toEqual({ copies: 1, rows: 7 });
  });

  it('caps at the UI maximum and never returns 0', () => {
    expect(fitArray({ x1: 10, y1: 10 }, 1, 1, 100_000, 100_000)).toEqual({ copies: 50, rows: 50 });
    expect(fitArray({ x1: 10, y1: 10 }, 1, 1, 100_000, 100_000, 3)).toEqual({ copies: 3, rows: 3 });
    expect(fitArray({ x1: 0, y1: 0 }, 0, 0, 100, 100)).toEqual({ copies: 1, rows: 1 });
  });

  it('agrees with replicateJob: what it names fits, and one more would not', () => {
    const job: CutPath = { id: 'p', points: [[0, 0], [100, 0], [100, 60], [0, 60]], closed: true, kind: 'outline' };
    const fit = fitArray({ x1: 100, y1: 60 }, 5, 5, 300, 500);
    const polys = [{ points: job.points, closed: true }];
    const laid = replicateJob(polys, fit.copies, 5, fit.rows, 5);
    const xs = laid.flatMap(p => p.points.map(([x]) => x));
    const ys = laid.flatMap(p => p.points.map(([, y]) => y));
    expect(Math.max(...xs)).toBeLessThanOrEqual(300);
    expect(Math.max(...ys)).toBeLessThanOrEqual(500);
    const oneMore = replicateJob(polys, fit.copies + 1, 5, fit.rows + 1, 5);
    const mx = Math.max(...oneMore.flatMap(p => p.points.map(([x]) => x)));
    const my = Math.max(...oneMore.flatMap(p => p.points.map(([, y]) => y)));
    expect(mx > 300 || my > 500).toBe(true);
  });
});
