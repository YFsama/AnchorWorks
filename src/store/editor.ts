import { create } from 'zustand';
import type { DocSettings, FillStroke, LayerInfo, ToolId, ShadowSettings, Artboard } from '../types';
import type { PrintOptions } from '../lib/printPage';
import type { PrintPrep } from '../lib/printPrep';
import { DEFAULT_BRUSH_PRESET, type BrushPresetId } from '../lib/brushPresets';

/**
 * Print dialog setup handed over by another surface — today the print-cut
 * package importer, which leaves the package's sheet in the dialog at 1:1
 * with no margins. The Print dialog applies it when it opens and clears it.
 */
export interface PrintPreset {
  opts: PrintOptions;
  prep?: PrintPrep;
  /** Open with the Print Prep section unfolded. */
  openPrep?: boolean;
}

/**
 * Vinyl-cutter geometry. Lives parallel to the canvas content, NOT as a
 * fabric object — the cutter doesn't render to the page, it only renders
 * via the cut-path overlay and gets serialised straight to HP-GL.
 *
 *   - outline  : contour offset from a source fabric object
 *   - trace    : marching-squares trace of a raster image
 *   - regmark  : Roland-style L-shape registration mark (always 4 of them
 *                in the corners; sourceObjectId is omitted)
 *   - manual   : user-drawn / imported cut path (e.g. via PLT import)
 *   - kiss     : kiss-cut — scores the sticker layer only, carrier backing
 *                stays intact (stacked-sticker jobs)
 *   - perf     : through-cut border released LAST so the sheet stays
 *                anchored until the rest of the job has cut
 *
 * Points are in document mm-space (top-down Y, same as artboards/objects).
 * The PlotterDialog handles mm → plotter-unit conversion at send time.
 */
export interface UserGuide {
  id: string;
  axis: 'h' | 'v';
  /** Scene-space position: Y for a horizontal guide, X for a vertical one. */
  pos: number;
}

export interface CutPath {
  id: string;
  points: Array<[number, number]>;
  closed: boolean;
  kind: 'outline' | 'trace' | 'regmark' | 'manual' | 'kiss' | 'perf';
  /** Source object id for outline/trace kinds — lets a future "regenerate"
   *  flow re-run the operation when the underlying object moves. */
  sourceObjectId?: string;
  /** Multiple passes for thick / hard materials. 1 = single pass. */
  passes?: number;
  /** Source fill/stroke colour (hex) for outline/trace kinds. Drives
   *  cut-by-colour separation — multi-colour vinyl jobs cut one swatch at a
   *  time. Undefined for regmarks / weed borders, which always cut. */
  color?: string;
  /** Non-destructive bridge metadata: bridged segments carry the original
   *  closed path so Clear bridges can restore the cutter job. */
  bridgeSourceId?: string;
  bridgeOriginal?: CutPath;
}

/**
 * Transient "what will the plotter cut" preview drawn on the canvas by
 * CutPathLayer while the Plotter dialog is open. Derived state: whoever owns
 * the dialog settings computes it (see lib/cutPreview.ts) and stores it here
 * so the overlay can read it without React context. Never persisted, never
 * part of undo history or autosave — those only look at `cutPaths`.
 */
export interface CanvasCutPreview {
  /** Cut lines the machine would follow for the current job, document mm (Y down, like CutPath). */
  paths: CutPath[];
  /** Machine origin corner, from the Plotter settings: true = bottom-left
   *  (machine (0,0) sits at document (0, paperHeightMm)), false = top-left
   *  (machine (0,0) sits at document (0, 0)). */
  originBottomLeft: boolean;
  /** "Paper height" from the Plotter settings, in mm — the material band drawn from the origin. */
  paperHeightMm: number;
  /** Mirroring is on: the machine cuts a left-right mirrored copy of the design. */
  mirror: boolean;
  /** Where the job sits relative to the origin (Plotter `placement`):
   *  'job' (default) = the job's corner nearest the origin IS the origin;
   *  'page' = the page corner is the origin. Missing reads as 'job'. */
  placement?: 'job' | 'page';
  /** Loaded material width in mm, when told; null / undefined = unknown. */
  materialWidthMm?: number | null;
  /** Copies in a row and the gap between them (mm): a copy that would leave a
   *  known material width is drawn like any path outside the material. */
  copies?: number;
  copyGapMm?: number;
  /** Rows of copies along the feed direction and the gap between the rows
   *  (mm) — the last row is the one that leaves a known material length first. */
  rows?: number;
  rowGapMm?: number;
}

/**
 * Pick the initial theme: explicit user choice in localStorage wins, then
 * the OS `prefers-color-scheme` hint, finally a dark fallback. SSR-safe.
 */
function readInitialTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined') return 'dark';
  try {
    const stored = window.localStorage.getItem('vs:theme');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch { /* localStorage blocked — fall through to media query */ }
  if (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

const GUIDES_KEY = 'vector.guides';

/** Load persisted user guides (SSR-safe, tolerant of corrupt data). */
function loadGuides(): UserGuide[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(GUIDES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((g) => g && (g.axis === 'h' || g.axis === 'v') && Number.isFinite(g.pos))
      .map((g) => ({ id: String(g.id ?? `g-${Math.random().toString(36).slice(2, 8)}`), axis: g.axis as 'h' | 'v', pos: Number(g.pos) }));
  } catch { return []; }
}

/** Persist user guides so they survive a reload (like artboards). */
function persistGuides(list: UserGuide[]): void {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(GUIDES_KEY, JSON.stringify(list)); } catch { /* quota/blocked */ }
}

function readInitialHighContrast(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const stored = window.localStorage.getItem('vs:hc');
    if (stored === 'true' || stored === 'false') return stored === 'true';
  } catch { /* localStorage blocked — fall through to media query */ }
  if (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-contrast: more)').matches) {
    return true;
  }
  return false;
}

/**
 * Numeric display unit for Transform fields + status-bar dimensions. Reuses
 * the `vector.xfUnit` key the Properties-panel toggle already persists so the
 * inspector and status bar always agree. Sign work is mm-centric → default mm.
 */
function readInitialDimUnit(): 'mm' | 'px' {
  if (typeof window === 'undefined') return 'mm';
  try {
    return window.localStorage.getItem('vector.xfUnit') === 'px' ? 'px' : 'mm';
  } catch { return 'mm'; }
}

function readInitialBrushPreset(): BrushPresetId {
  if (typeof window === 'undefined') return DEFAULT_BRUSH_PRESET;
  try {
    const stored = window.localStorage.getItem('vector.brushPreset');
    if (stored === 'basic' || stored === 'calligraphy' || stored === 'marker' || stored === 'inking') return stored;
  } catch { /* localStorage blocked */ }
  return DEFAULT_BRUSH_PRESET;
}

interface EditorState {
  tool: ToolId;
  setTool: (t: ToolId) => void;

  doc: DocSettings;
  setDoc: (d: Partial<DocSettings>) => void;

  zoom: number;
  setZoom: (z: number) => void;

  style: FillStroke;
  setStyle: (s: Partial<FillStroke>) => void;

  shadow: ShadowSettings;
  setShadow: (s: Partial<ShadowSettings>) => void;

  palette: string[];
  setPalette: (p: string[]) => void;

  layers: LayerInfo[];
  activeLayerId: string | null;
  setLayers: (l: LayerInfo[]) => void;
  setActiveLayer: (id: string | null) => void;

  selectionIds: string[];
  setSelectionIds: (ids: string[]) => void;

  // Object summary for properties panel
  selectionSummary: null | {
    count: number;
    left: number;
    top: number;
    width: number;
    height: number;
    angle: number;
    fill: string;
    stroke: string;
    strokeWidth: number;
    opacity: number;
    type: string;
    name: string;
  };
  setSelectionSummary: (s: EditorState['selectionSummary']) => void;

  // History
  canUndo: boolean;
  canRedo: boolean;
  setHistoryFlags: (u: boolean, r: boolean) => void;

  // Modal flags
  showPlotter: boolean;
  showEpsonMaint: boolean;
  showPrinterManager: boolean;
  /** Printer status tool — ink, error codes + fixes, resets, print debug. */
  showPrinterStatus: boolean;
  showPrint: boolean;
  openPrintPrep: boolean;
  showDocSettings: boolean;
  showTemplates: boolean;
  showShortcuts: boolean;
  showCommandPalette: boolean;
  showHelpCenter: boolean;
  showRepeat: boolean;
  showPreferences: boolean;
  showKeymapEditor: boolean;
  showCutContour: boolean;
  showTilePrint: boolean;
  showOutline: boolean;
  showRecolor: boolean;
  showVariableData: boolean;
  showRhinestone: boolean;
  showSimplify: boolean;
  showTransform: boolean;
  showRoundCorners: boolean;
  showOffsetPath: boolean;
  showBlend: boolean;
  showRoughen: boolean;
  showZigzag: boolean;
  showPucker: boolean;
  showTwist: boolean;
  showFreeDistort: boolean;
  showStar: boolean;
  showFindReplace: boolean;
  showSingleLineText: boolean;
  showFreeformGradient: boolean;
  showSaturate: boolean;
  showHue: boolean;
  showSplitGrid: boolean;
  showResize: boolean;
  showBrightness: boolean;
  showShear: boolean;
  showWarp: boolean;
  showGrommets: boolean;
  showMakeSticker: boolean;
  showSurfaceWrap: boolean;
  showMarginGuides: boolean;
  showSeparations: boolean;
  showProductionPreview: boolean;
  showGangSheet: boolean;
  showTraceArt: boolean;
  setModal: (k: 'openPrintPrep' | 'showPlotter' | 'showEpsonMaint' | 'showPrinterManager' | 'showPrinterStatus' | 'showPrint' | 'showDocSettings' | 'showTemplates' | 'showShortcuts' | 'showCommandPalette' | 'showHelpCenter' | 'showRepeat' | 'showPreferences' | 'showKeymapEditor' | 'showCutContour' | 'showTilePrint' | 'showOutline' | 'showRecolor' | 'showVariableData' | 'showRhinestone' | 'showSimplify' | 'showTransform' | 'showRoundCorners' | 'showOffsetPath' | 'showBlend' | 'showRoughen' | 'showZigzag' | 'showPucker' | 'showTwist' | 'showFreeDistort' | 'showStar' | 'showFindReplace' | 'showSingleLineText' | 'showFreeformGradient' | 'showSaturate' | 'showHue' | 'showSplitGrid' | 'showResize' | 'showBrightness' | 'showShear' | 'showWarp' | 'showGrommets' | 'showMakeSticker' | 'showSurfaceWrap' | 'showMarginGuides' | 'showSeparations' | 'showProductionPreview' | 'showGangSheet' | 'showTraceArt', v: boolean) => void;

  // Cut paths — vinyl-cutter geometry that lives ALONGSIDE the canvas
  // content. Contour offsets, bitmap traces, and registration marks all
  // end up here. Rendered as a magenta dashed overlay (CutPathLayer) and
  // shipped to the plotter by the PlotterDialog when present.
  cutPaths: CutPath[];
  cutPathsVisible: boolean;
  setCutPaths: (paths: CutPath[]) => void;
  addCutPaths: (paths: CutPath[]) => void;
  clearCutPaths: (kind?: CutPath['kind']) => void;
  setCutPathsVisible: (v: boolean) => void;

  // Canvas cut preview — transient overlay state (see CanvasCutPreview).
  // Not persisted, not in history: setting it never marks the document dirty.
  canvasCutPreview: CanvasCutPreview | null;
  setCanvasCutPreview: (p: EditorState['canvasCutPreview']) => void;

  // Print → cut hand-off: the printed sheet (printJobs id) the Plotter
  // dialog should pick up when it opens. Written by the Print dialog's
  // "send to plotter" follow-up / the Printer Manager's queue, consumed
  // (and cleared) by the Plotter dialog on mount. Transient, never persisted.
  plotterPrintJobId: string | null;
  setPlotterPrintJobId: (id: string | null) => void;

  // Print dialog setup handed over by the print-cut package importer (see
  // PrintPreset). Consumed (and cleared) by the Print dialog on open.
  // Transient, never persisted.
  printPreset: PrintPreset | null;
  setPrintPreset: (p: PrintPreset | null) => void;

  // User guides — persistent ruler-dragged guide lines (scene-space position).
  // `axis: 'h'` is a horizontal line varying in Y; 'v' is vertical varying in X.
  // `guideDrag` holds the live drag preview while pulling a new guide off a ruler.
  userGuides: UserGuide[];
  guidesLocked: boolean;
  guideDrag: { axis: 'h' | 'v'; pos: number } | null;
  addUserGuide: (axis: 'h' | 'v', pos: number) => void;
  removeUserGuide: (id: string) => void;
  clearUserGuides: () => void;
  setGuidesLocked: (v: boolean) => void;
  setGuideDrag: (d: { axis: 'h' | 'v'; pos: number } | null) => void;

  // Measure tool — the live measurement segment in scene coords, or null.
  measure: { x1: number; y1: number; x2: number; y2: number } | null;
  setMeasure: (m: { x1: number; y1: number; x2: number; y2: number } | null) => void;

  // Grid / snap / smart guides
  gridVisible: boolean;
  gridSize: number;
  snapEnabled: boolean;
  smartGuidesEnabled: boolean;
  // Snap moving objects to anchor points (corners, midpoints, centers, path
  // command end-points) of other objects on the canvas. Orthogonal to grid
  // snap and smart-edge guides; layered on top during onObjectMoving.
  anchorSnapEnabled: boolean;
  /** Whether the canvas rulers are shown. */
  rulersVisible: boolean;
  /** Whether ruler guides are shown (hide without deleting them). */
  guidesVisible: boolean;
  setGridVisible: (v: boolean) => void;
  setGridSize: (n: number) => void;
  setSnapEnabled: (v: boolean) => void;
  setSmartGuidesEnabled: (v: boolean) => void;
  setAnchorSnapEnabled: (v: boolean) => void;
  setRulersVisible: (v: boolean) => void;
  setGuidesVisible: (v: boolean) => void;
  /** Numeric display unit for Transform fields + status-bar dimensions. */
  dimUnit: 'mm' | 'px';
  setDimUnit: (u: 'mm' | 'px') => void;

  // Cursor position (document coords)
  cursorX: number;
  cursorY: number;
  setCursor: (x: number, y: number) => void;

  // Live transform readout (Illustrator-style W×H / angle HUD). Written by
  // canvasEngine during object:scaling / object:rotating, cleared shortly
  // after mouse:up so the final value lingers for the user.
  transformHud: null | { kind: 'scale'; w: number; h: number } | { kind: 'rotate'; angle: number };
  setTransformHud: (h: EditorState['transformHud']) => void;

  // Object count for status bar
  objectCount: number;
  setObjectCount: (n: number) => void;

  // Accessibility: high contrast theme toggle (applied via data attr on <html>)
  highContrast: boolean;
  setHighContrast: (v: boolean) => void;

  // Light / dark theme — orthogonal to high-contrast (high-contrast always
  // wins when on). Persisted to localStorage and applied as
  // `data-theme="light" | "dark"` on <html> by App.tsx.
  theme: 'dark' | 'light';
  setTheme: (t: 'dark' | 'light') => void;

  // Artboards (multiple "pages" overlayed on the canvas)
  artboards: Artboard[];
  setArtboards: (a: Artboard[]) => void;

  // Pencil/brush preset for freehand drawing. Persisted so the drawing feel
  // survives reloads, closer to Illustrator's brush libraries.
  brushPreset: BrushPresetId;
  setBrushPreset: (preset: BrushPresetId) => void;

  // Eraser tool brush size (document pixels). Adjustable via `+`/`-` while
  // the eraser is active, or programmatically via the `set_eraser_size` skill.
  eraserSize: number;
  setEraserSize: (n: number) => void;

  // Illustrator-style "Outline view" — when on, every object on the canvas
  // is drawn as a thin wireframe. Session-only; not persisted.
  outlineMode: boolean;
  setOutlineMode: (v: boolean) => void;
}

export const useEditor = create<EditorState>((set) => ({
  tool: 'select',
  setTool: (t) => set({ tool: t }),

  doc: { width: 800, height: 600, unit: 'px', dpi: 96, background: '#ffffff' },
  setDoc: (d) => set((s) => ({ doc: { ...s.doc, ...d } })),

  zoom: 1,
  setZoom: (z) => set({ zoom: Math.max(0.05, Math.min(32, z)) }),

  style: { fill: '#3d9bff', stroke: '#0f0f12', strokeWidth: 1, opacity: 1 },
  setStyle: (s) => set((st) => ({ style: { ...st.style, ...s } })),

  shadow: { enabled: false, color: '#000000', blur: 12, offsetX: 4, offsetY: 4 },
  setShadow: (s) => set((st) => ({ shadow: { ...st.shadow, ...s } })),

  palette: [],
  setPalette: (p) => set({ palette: p }),

  layers: [{ id: 'layer-1', name: 'Layer 1', visible: true, locked: false }],
  activeLayerId: 'layer-1',
  setLayers: (l) => set({ layers: l }),
  setActiveLayer: (id) => set({ activeLayerId: id }),

  selectionIds: [],
  setSelectionIds: (ids) => set({ selectionIds: ids }),

  selectionSummary: null,
  setSelectionSummary: (s) => set({ selectionSummary: s }),

  canUndo: false,
  canRedo: false,
  setHistoryFlags: (u, r) => set({ canUndo: u, canRedo: r }),

  showPlotter: false,
  showEpsonMaint: false,
  showPrinterManager: false,
  showPrinterStatus: false,
  showPrint: false,
  openPrintPrep: false,
  showDocSettings: false,
  showTemplates: false,
  showShortcuts: false,
  showCommandPalette: false,
  showHelpCenter: false,
  showRepeat: false,
  showPreferences: false,
  showKeymapEditor: false,
  showCutContour: false,
  showTilePrint: false,
  showOutline: false,
  showRecolor: false,
  showVariableData: false,
  showRhinestone: false,
  showSimplify: false,
  showTransform: false,
  showRoundCorners: false,
  showOffsetPath: false,
  showBlend: false,
  showRoughen: false,
  showZigzag: false,
  showPucker: false,
  showTwist: false,
  showFreeDistort: false,
  showStar: false,
  showFindReplace: false,
  showSingleLineText: false,
  showFreeformGradient: false,
  showSaturate: false,
  showHue: false,
  showSplitGrid: false,
  showResize: false,
  showBrightness: false,
  showShear: false,
  showWarp: false,
  showGrommets: false,
  showMakeSticker: false,
  showSurfaceWrap: false,
  showMarginGuides: false,
  showSeparations: false,
  showProductionPreview: false,
  showGangSheet: false,
  showTraceArt: false,
  setModal: (k, v) => set({ [k]: v } as Partial<EditorState>),

  cutPaths: [],
  cutPathsVisible: true,
  setCutPaths: (paths) => set({ cutPaths: paths }),
  addCutPaths: (paths) => set((st) => ({ cutPaths: [...st.cutPaths, ...paths] })),
  clearCutPaths: (kind) => set((st) => ({
    // Optional kind filter: clear only contour, only regmarks, etc.
    // No-arg call wipes everything (used by "Clear All" UI affordance).
    cutPaths: kind ? st.cutPaths.filter(p => p.kind !== kind) : [],
  })),
  setCutPathsVisible: (v) => set({ cutPathsVisible: v }),
  canvasCutPreview: null,
  setCanvasCutPreview: (p) => set({ canvasCutPreview: p }),
  plotterPrintJobId: null,
  setPlotterPrintJobId: (id) => set({ plotterPrintJobId: id }),
  printPreset: null,
  setPrintPreset: (p) => set({ printPreset: p }),

  userGuides: loadGuides(),
  guidesLocked: false,
  guideDrag: null,
  addUserGuide: (axis, pos) => set((st) => {
    const next = [...st.userGuides, { id: `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, axis, pos }];
    persistGuides(next);
    return { userGuides: next };
  }),
  removeUserGuide: (id) => set((st) => {
    const next = st.userGuides.filter(g => g.id !== id);
    persistGuides(next);
    return { userGuides: next };
  }),
  clearUserGuides: () => { persistGuides([]); set({ userGuides: [] }); },
  setGuidesLocked: (v) => set({ guidesLocked: v }),
  setGuideDrag: (d) => set({ guideDrag: d }),

  measure: null,
  setMeasure: (m) => set({ measure: m }),

  gridVisible: false,
  gridSize: 20,
  snapEnabled: false,
  smartGuidesEnabled: true,
  anchorSnapEnabled: true,
  rulersVisible: true,
  guidesVisible: true,
  setGridVisible: (v) => set({ gridVisible: v }),
  setGridSize: (n) => set({ gridSize: Math.max(2, Math.min(500, n)) }),
  setSnapEnabled: (v) => set({ snapEnabled: v }),
  setSmartGuidesEnabled: (v) => set({ smartGuidesEnabled: v }),
  setAnchorSnapEnabled: (v) => set({ anchorSnapEnabled: v }),
  setRulersVisible: (v) => set({ rulersVisible: v }),
  setGuidesVisible: (v) => set({ guidesVisible: v }),
  dimUnit: readInitialDimUnit(),
  setDimUnit: (u) => {
    try { window.localStorage.setItem('vector.xfUnit', u); } catch { /* quota/blocked */ }
    set({ dimUnit: u });
  },

  brushPreset: readInitialBrushPreset(),
  setBrushPreset: (preset) => {
    try { window.localStorage.setItem('vector.brushPreset', preset); } catch { /* quota/blocked */ }
    set({ brushPreset: preset });
  },

  cursorX: 0,
  cursorY: 0,
  setCursor: (x, y) => set({ cursorX: x, cursorY: y }),

  transformHud: null,
  setTransformHud: (h) => set({ transformHud: h }),

  objectCount: 0,
  setObjectCount: (n) => set({ objectCount: n }),

  // Initial high contrast: explicit user choice in localStorage > OS
  // `prefers-contrast: more` > off. Persistence is handled by the App.tsx
  // useEffect (mirrors theme), so direct setState calls also write through.
  highContrast: readInitialHighContrast(),
  setHighContrast: (v) => set({ highContrast: v }),

  // Initial theme: explicit user choice in localStorage > prefers-color-scheme
  // > dark. Reading prefers-color-scheme during module load is safe because
  // `matchMedia` exists in every modern browser; we guard for SSR anyway.
  theme: readInitialTheme(),
  setTheme: (t) => set({ theme: t }),

  // Default single artboard matching initial document size; the artboards
  // library is responsible for hydrating from localStorage on first read.
  artboards: [{ id: 'ab-1', name: 'Artboard 1', x: 0, y: 0, width: 800, height: 600 }],
  setArtboards: (a) => set({ artboards: a }),

  eraserSize: 20,
  setEraserSize: (n) => set({ eraserSize: Math.max(2, Math.min(400, n)) }),

  outlineMode: false,
  setOutlineMode: (v) => set({ outlineMode: v }),
}));
