import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Toolbar } from './components/Toolbar';
import { CanvasView } from './components/CanvasView';
import { AlignPanel } from './components/AlignPanel';
import { ArtboardsPanel } from './components/ArtboardsPanel';
import { SymbolsPanel } from './components/SymbolsPanel';
import { InspectPanel } from './components/InspectPanel';
import { AssetsPanel } from './components/AssetsPanel';
import { StatusBar } from './components/StatusBar';
import { QuickHelp } from './components/QuickHelp';
import { Onboarding } from './components/Onboarding';
import { hasOnboarded } from './lib/onboarding';
import { Loading } from './components/Loading';
import { useEditor } from './store/editor';
import { useT, useI18n, useI18nReady } from './lib/i18n';
import { announce, setLiveRegion } from './lib/a11y';
import { getFormat } from './lib/formats';
import { setNativeWindowTitle } from './lib/runtime';
import { armPwaInstall } from './lib/pwaInstall';
import { useResizableWidth } from './lib/hooks/useResizableWidth';

// MenuBar is the entry chunk's single largest line item (451 kB minified,
// 53% of it): it statically drags the whole menu surface with it — the
// format-registry exporters, artboard ops, the blend/envelope mesh code,
// cut-prep actions, the About dialog… It is always-visible chrome, so it
// lazy-loads behind a same-height skeleton (MenuBarSkeleton below) the
// moment App first renders — no delay timer: the import fires on the first
// paint, and local/SW cache resolves it in <100 ms, so the swap reads as a
// recolour of the bar rather than a late-appearing one. Global shortcuts
// (window keydown below) and the file.open flow live in App itself, so
// nothing else waits on this chunk.
const MenuBar = lazy(() => import('./components/MenuBar').then(m => ({ default: m.MenuBar })));

// PropertiesPanel is the right column's top node and the entry chunk's
// second-largest panel line item — statically it drags its exclusive style
// deps with it (graphicStyles / globalSwatches / filters / contrast /
// ColorPickerPopover / variableWidth) plus FontPicker + CharacterPanel,
// which only it imports (they render solely when a text object is selected).
// It mounts prop-less and ref-less off the store, and its only mount effect
// no-ops without a selection, so nothing needs it synchronously — same
// immediate-lazy shape as MenuBar above: the import fires on App's first
// render behind a same-shape skeleton (PropertiesSkeleton below), no delay
// timer, and the SW/local cache resolves it in well under a frame budget.
const PropertiesPanel = lazy(() => import('./components/PropertiesPanel').then(m => ({ default: m.PropertiesPanel })));

// Code-split the heaviest dialogs / panels — they only load when opened.
const ShortcutsDialog = lazy(() => import('./components/ShortcutsDialog').then(m => ({ default: m.ShortcutsDialog })));
// LayersPanel is visible chrome but not needed for first canvas paint — it
// mounts shortly after boot (see layersMounted) with a skeleton strip, and
// drags its layerOps dependency into the same on-demand chunk.
const LayersPanel = lazy(() => import('./components/LayersPanel').then(m => ({ default: m.LayersPanel })));
const AIPanel = lazy(() => import('./components/AIPanel').then(m => ({ default: m.AIPanel })));
const PlotterDialog = lazy(() => import('./components/PlotterDialog').then(m => ({ default: m.PlotterDialog })));
const EpsonMaintDialog = lazy(() => import('./components/EpsonMaintDialog'));
const CutContourDialog = lazy(() => import('./components/CutContourDialog').then(m => ({ default: m.CutContourDialog })));
const PrintDialog = lazy(() => import('./components/PrintDialog').then(m => ({ default: m.PrintDialog })));
const PrinterManagerDialog = lazy(() => import('./components/PrinterManagerDialog').then(m => ({ default: m.PrinterManagerDialog })));
const PrinterStatusDialog = lazy(() => import('./components/PrinterStatusDialog'));
const TemplatesDialog = lazy(() => import('./components/TemplatesDialog').then(m => ({ default: m.TemplatesDialog })));
const RecoveryDialog = lazy(() => import('./components/RecoveryDialog').then(m => ({ default: m.RecoveryDialog })));
const DebugPanel = lazy(() => import('./components/DebugPanel').then(m => ({ default: m.DebugPanel })));
const DocSettingsDialog = lazy(() => import('./components/DocSettingsDialog').then(m => ({ default: m.DocSettingsDialog })));
const RepeatDialog = lazy(() => import('./components/RepeatDialog').then(m => ({ default: m.RepeatDialog })));
const TilePrintDialog = lazy(() => import('./components/TilePrintDialog').then(m => ({ default: m.TilePrintDialog })));
const OutlineEffectDialog = lazy(() => import('./components/OutlineEffectDialog').then(m => ({ default: m.OutlineEffectDialog })));
const RecolorDialog = lazy(() => import('./components/RecolorDialog').then(m => ({ default: m.RecolorDialog })));
const VariableDataDialog = lazy(() => import('./components/VariableDataDialog').then(m => ({ default: m.VariableDataDialog })));
const RhinestoneDialog = lazy(() => import('./components/RhinestoneDialog').then(m => ({ default: m.RhinestoneDialog })));
const SeparationsDialog = lazy(() => import('./components/SeparationsDialog').then(m => ({ default: m.SeparationsDialog })));
const SimplifyDialog = lazy(() => import('./components/SimplifyDialog').then(m => ({ default: m.SimplifyDialog })));
const TransformDialog = lazy(() => import('./components/TransformDialog').then(m => ({ default: m.TransformDialog })));
const RoundCornersDialog = lazy(() => import('./components/RoundCornersDialog').then(m => ({ default: m.RoundCornersDialog })));
const OffsetPathDialog = lazy(() => import('./components/OffsetPathDialog').then(m => ({ default: m.OffsetPathDialog })));
const BlendDialog = lazy(() => import('./components/BlendDialog').then(m => ({ default: m.BlendDialog })));
const RoughenDialog = lazy(() => import('./components/RoughenDialog').then(m => ({ default: m.RoughenDialog })));
const ZigzagDialog = lazy(() => import('./components/ZigzagDialog').then(m => ({ default: m.ZigzagDialog })));
const PuckerDialog = lazy(() => import('./components/PuckerDialog').then(m => ({ default: m.PuckerDialog })));
const TwistDialog = lazy(() => import('./components/TwistDialog').then(m => ({ default: m.TwistDialog })));
const StarDialog = lazy(() => import('./components/StarDialog').then(m => ({ default: m.StarDialog })));
const FindReplaceDialog = lazy(() => import('./components/FindReplaceDialog').then(m => ({ default: m.FindReplaceDialog })));
const SingleLineTextDialog = lazy(() => import('./components/SingleLineTextDialog').then(m => ({ default: m.SingleLineTextDialog })));
const FreeformGradientDialog = lazy(() => import('./components/FreeformGradientDialog').then(m => ({ default: m.FreeformGradientDialog })));
const SaturateDialog = lazy(() => import('./components/SaturateDialog').then(m => ({ default: m.SaturateDialog })));
const HueDialog = lazy(() => import('./components/HueDialog').then(m => ({ default: m.HueDialog })));
const SplitGridDialog = lazy(() => import('./components/SplitGridDialog').then(m => ({ default: m.SplitGridDialog })));
const ResizeDialog = lazy(() => import('./components/ResizeDialog').then(m => ({ default: m.ResizeDialog })));
const BrightnessDialog = lazy(() => import('./components/BrightnessDialog').then(m => ({ default: m.BrightnessDialog })));
const ShearDialog = lazy(() => import('./components/ShearDialog').then(m => ({ default: m.ShearDialog })));
const WarpDialog = lazy(() => import('./components/WarpDialog').then(m => ({ default: m.WarpDialog })));
const FreeDistortDialog = lazy(() => import('./components/FreeDistortDialog').then(m => ({ default: m.FreeDistortDialog })));
const GrommetsDialog = lazy(() => import('./components/GrommetsDialog').then(m => ({ default: m.GrommetsDialog })));
const MakeStickerDialog = lazy(() => import('./components/MakeStickerDialog').then(m => ({ default: m.MakeStickerDialog })));
const ProductionPreviewDialog = lazy(() => import('./components/ProductionPreviewDialog').then(m => ({ default: m.ProductionPreviewDialog })));
const GangSheetDialog = lazy(() => import('./components/GangSheetDialog').then(m => ({ default: m.GangSheetDialog })));
const TraceArtDialog = lazy(() => import('./components/TraceArtDialog').then(m => ({ default: m.TraceArtDialog })));
const WrapDialog = lazy(() => import('./components/WrapDialog').then(m => ({ default: m.WrapDialog })));
const MarginGuidesDialog = lazy(() => import('./components/MarginGuidesDialog').then(m => ({ default: m.MarginGuidesDialog })));
const HelpCenter = lazy(() => import('./components/HelpCenter').then(m => ({ default: m.HelpCenter })));
const PreferencesDialog = lazy(() => import('./components/PreferencesDialog').then(m => ({ default: m.PreferencesDialog })));
const KeymapEditor = lazy(() => import('./components/KeymapEditor').then(m => ({ default: m.KeymapEditor })));
import {
  undo, redo, deleteSelection, duplicateSelection, nudgeSelection, flipSelection, zoomBy, zoomFit, zoomToPoint, zoomToSelection,
  alignSelection, distributeSelection, applyStyleToSelection, swapFillStroke, defaultColors, groupSelection, ungroupSelection,
  resizeCanvas, setBackground,
  bringForward, sendBackward, bringToFront, sendToBack, selectObjectInStack, selectInverse, lockSelection, unlockAll, hideSelection, showAll,
  type AlignAxis, type DistributeDir,
} from './lib/canvasEngine';
import {
  applyShadowToSelection, applyGradientToSelection,
  type GradientStop, type GradientType,
} from './lib/effects';
import { booleanOp, type BoolOp } from './lib/booleanOps';
import { repeatGrid, repeatRadial, repeatMirror } from './lib/repeat';
import { applyClipMask, releaseClipMask, makeCompoundPath, releaseCompoundPath } from './lib/masks';
import { setOutlineMode, isOutlineMode } from './lib/outlineView';
import { averageSelectedAnchors } from './lib/pathEdit';
import { exitIsolationMode, isIsolationMode, toggleIsolationMode } from './lib/isolationMode';
import { applyStrokeAlign, type StrokeAlign } from './lib/strokeAlign';
import { registerSkill } from './lib/mcp';
import { registerBuiltInFormats } from './lib/formatRegistration';
import { registerBuiltInTools } from './lib/tools/registerTools';
import { penEscape, penEnter } from './lib/tools/penPolyTool';
import { listTools } from './lib/tools/types';

// Wire the four core formats (SVG / PNG / JPG / JSON) into the format
// registry as a module-level side-effect — matches the registerSkill calls
// below in shape. Heavier formats (PDF, DXF, G-code) opt in later cycles.
registerBuiltInFormats();
// Tool registry — descriptor-only today; engine still drives the per-tool
// switch-case in canvasEngine.setTool / mouse handlers. Migration is one
// tool at a time once a consumer (next-gen Toolbar, CommandPalette tool
// commands, the Tauri T2 native menu) starts reading from listTools().
registerBuiltInTools();
import { logger } from './lib/debug';
import * as fabric from 'fabric';
import { getCanvas, pushHistory } from './lib/canvasEngine';
import {
  beginSession, discardSessionAndReload, installSessionExitTracking, isCanvasEmpty, probeInstanceLiveness,
  resolveSessionOffer, showQuietSessionOffer,
  startAutoSave, stopAutoSave, subscribeAutoSaveStatus, type AutoSaveEntry,
} from './lib/autosave';
import { ToastHost } from './components/ToastHost';
import { TooltipHost } from './components/TooltipHost';
import { ConfirmHost } from './components/ConfirmHost';
import { ErrorLogDialog } from './components/ErrorLogDialog';
import { OfflineBanner } from './components/OfflineBanner';
// Context menu — thin lazy shell; the 157 kB menu module only loads on the
// first right-click (or after the shell's idle warm-up), not with the entry.
import { LazyCanvasContextMenu } from './components/LazyCanvasContextMenu';
import { IsolationBadge } from './components/IsolationBadge';
import { copySelection, cutSelection, pasteFromClipboard } from './lib/clipboard';
// Command palette — 681 kB of command bindings; lazy-loaded on first open
// (plus an idle warm-up below) so it leaves the eagerly-loaded entry chunk.
const CommandPalette = lazy(() => import('./components/CommandPalette').then(m => ({ default: m.CommandPalette })));
import { getBinding as getKeyBinding, comboMatchesEvent } from './lib/keymap';
import { showConfirm } from './lib/confirm';
import { toast, type ToastKind } from './lib/toast';
import { joinSelection } from './lib/pathJoin';
import { repeatTransform } from './lib/transformOps';
import { adjustFontSize, adjustTracking, adjustLeading, changeCaseSelection } from './lib/textCase';
import { createOutlinesFromText } from './lib/textToOutline';
import { splitTextToLetters, splitTextToLines } from './lib/splitText';
import { applyTextOnArc } from './lib/textPath';
import { smartPunctuationSelection } from './lib/smartPunctuation';
import { getKeyboardIncrement } from './lib/preferences';

// Measure tool's Enter-pin action — the only measureTool API the shell needs
// at the keyboard. Cached dynamic import (warmed after boot, see the idle
// warm-up near the CommandPalette pre-warm) keeps this file from statically
// pinning the measure module while still making the first Enter instant.
let commitDimensionCache: typeof import('./lib/tools/measureTool').commitDimension | null = null;
const loadCommitDimension = (): Promise<void> =>
  import('./lib/tools/measureTool').then((m) => { commitDimensionCache = m.commitDimension; });

// Project open / save / title subscription — the only projectFile APIs the
// shell needs. Cached dynamic import (same shape as loadCommitDimension
// above; warmed as a side effect of the title effect at mount) keeps
// projectFile.ts itself out of the entry chunk (recentFiles/variableWidth
// stay eager regardless — the MenuBar chunk and the width tool pin them)
// and keeps tauriMenu's dynamic import of the same module effective.
type ProjectFileModule = typeof import('./lib/projectFile');
let projectFileCache: ProjectFileModule | null = null;
const loadProjectFile = (): Promise<ProjectFileModule> =>
  import('./lib/projectFile').then((m) => { projectFileCache = m; return m; });
/** Invoke a projectFile API, preferring the warmed module cache — every
 *  caller is fire-and-forget async, so a cold press just waits out the one
 *  chunk fetch before running. */
function withProjectFile<T>(invoke: (m: ProjectFileModule) => Promise<T>): Promise<T> {
  const cached = projectFileCache;
  return cached ? invoke(cached) : loadProjectFile().then(invoke);
}

// Register a built-in "Skill" so the AI can call it as a tool.
registerSkill({
  name: 'align_selection',
  description: 'Align currently selected objects on the canvas (left, right, top, bottom, center-h, center-v).',
  input_schema: { type: 'object', properties: { axis: { type: 'string', enum: ['left', 'right', 'top', 'bottom', 'centerH', 'centerV'] } }, required: ['axis'] },
  handler: ({ axis }) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    const objs = c.getActiveObjects();
    if (objs.length < 2) return 'need 2+ selection';
    const bounds = objs.map(o => o.getBoundingRect());
    const minLeft = Math.min(...bounds.map(b => b.left));
    const maxRight = Math.max(...bounds.map(b => b.left + b.width));
    const minTop = Math.min(...bounds.map(b => b.top));
    const maxBottom = Math.max(...bounds.map(b => b.top + b.height));
    objs.forEach((o, i) => {
      const b = bounds[i];
      const dx = axis === 'left' ? minLeft - b.left
        : axis === 'right' ? maxRight - (b.left + b.width)
        : axis === 'centerH' ? (minLeft + maxRight) / 2 - (b.left + b.width / 2)
        : 0;
      const dy = axis === 'top' ? minTop - b.top
        : axis === 'bottom' ? maxBottom - (b.top + b.height)
        : axis === 'centerV' ? (minTop + maxBottom) / 2 - (b.top + b.height / 2)
        : 0;
      o.set({ left: (o.left ?? 0) + dx, top: (o.top ?? 0) + dy });
      o.setCoords();
    });
    c.requestRenderAll();
    pushHistory();
    return `aligned on ${axis}`;
  },
});

// Distribute selected objects along an axis with equal spacing (needs 3+ objects).
registerSkill({
  name: 'distribute_objects',
  description: 'Distribute 3+ selected objects with equal spacing horizontally or vertically.',
  input_schema: {
    type: 'object',
    properties: { direction: { type: 'string', enum: ['horizontal', 'vertical'] } },
    required: ['direction'],
  },
  handler: ({ direction }) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (c.getActiveObjects().length < 3) return 'need 3+ selection';
    distributeSelection(direction as DistributeDir);
    return `distributed ${direction}`;
  },
});

// Run a boolean operation on the top two selected shapes.
registerSkill({
  name: 'boolean_op',
  description: 'Run a boolean Pathfinder operation (union/subtract/intersect/exclude) on the top two selected shapes.',
  input_schema: {
    type: 'object',
    properties: { op: { type: 'string', enum: ['union', 'subtract', 'intersect', 'exclude'] } },
    required: ['op'],
  },
  handler: async ({ op }) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (c.getActiveObjects().length < 2) return 'need 2+ selection';
    const path = await booleanOp(op as BoolOp);
    return path ? `boolean ${op} ok` : `boolean ${op} produced no geometry`;
  },
});

// Clip-mask + compound-path skills (Illustrator-parity Pathfinder extensions).
registerSkill({
  name: 'apply_clip_mask',
  description: 'Use the top-most selected object as a clipping mask for the others (requires 2+ selection).',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (c.getActiveObjects().length < 2) return 'need 2+ selection';
    return applyClipMask() ? 'clip mask applied' : 'clip mask could not be applied';
  },
});

registerSkill({
  name: 'release_clip_mask',
  description: 'Strip clip masks from the currently selected objects (or their descendants).',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    return releaseClipMask() ? 'clip mask released' : 'nothing to release';
  },
});

registerSkill({
  name: 'make_compound_path',
  description: 'Combine 2+ selected paths/shapes into a single compound path with even-odd fill rule.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (c.getActiveObjects().length < 2) return 'need 2+ selection';
    return makeCompoundPath() ? 'compound path created' : 'compound path could not be created';
  },
});

registerSkill({
  name: 'release_compound_path',
  description: 'Split a compound fabric.Path (multiple M commands) back into individual paths.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    return releaseCompoundPath() ? 'compound path released' : 'nothing to release';
  },
});

// Programmatic alignment alias (kept alongside align_selection for AI clarity).
registerSkill({
  name: 'align_objects',
  description: 'Align 2+ selected objects (alias of align_selection): left, right, top, bottom, centerH, centerV.',
  input_schema: {
    type: 'object',
    properties: { axis: { type: 'string', enum: ['left', 'right', 'top', 'bottom', 'centerH', 'centerV'] } },
    required: ['axis'],
  },
  handler: ({ axis }) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (c.getActiveObjects().length < 2) return 'need 2+ selection';
    alignSelection(axis as AlignAxis);
    return `aligned on ${axis}`;
  },
});

// ----- Additional fine-grained skills the AI can call -----

registerSkill({
  name: 'nudge_selection',
  description: 'Move the active selection by (dx, dy) pixels.',
  input_schema: {
    type: 'object',
    properties: { dx: { type: 'number' }, dy: { type: 'number' } },
    required: ['dx', 'dy'],
  },
  handler: ({ dx, dy }) => {
    if (typeof dx !== 'number' || typeof dy !== 'number') throw new Error('dx and dy must be numbers');
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    nudgeSelection(dx, dy);
    return `nudged by (${dx}, ${dy})`;
  },
});

registerSkill({
  name: 'set_fill',
  description: 'Set the fill color of the current selection (CSS color string).',
  input_schema: {
    type: 'object',
    properties: { color: { type: 'string' } },
    required: ['color'],
  },
  handler: ({ color }) => {
    if (typeof color !== 'string' || !color) throw new Error('color is required');
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    applyStyleToSelection({ fill: color });
    return `fill set to ${color}`;
  },
});

registerSkill({
  name: 'set_stroke',
  description: 'Set stroke color (and optional width) on the current selection.',
  input_schema: {
    type: 'object',
    properties: { color: { type: 'string' }, width: { type: 'number' } },
    required: ['color'],
  },
  handler: ({ color, width }) => {
    if (typeof color !== 'string' || !color) throw new Error('color is required');
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    const patch: { stroke: string; strokeWidth?: number } = { stroke: color };
    if (typeof width === 'number') patch.strokeWidth = width;
    applyStyleToSelection(patch);
    return `stroke set to ${color}${typeof width === 'number' ? ` @ ${width}px` : ''}`;
  },
});

registerSkill({
  name: 'apply_shadow',
  description: 'Apply (or remove) a drop shadow on the current selection. Pass { remove: true } to clear.',
  input_schema: {
    type: 'object',
    properties: {
      color: { type: 'string' },
      blur: { type: 'number' },
      offsetX: { type: 'number' },
      offsetY: { type: 'number' },
      remove: { type: 'boolean' },
    },
  },
  handler: (input) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    if (input.remove) {
      applyShadowToSelection(null);
      return 'shadow-sm removed';
    }
    const { color, blur, offsetX, offsetY } = input as { color?: string; blur?: number; offsetX?: number; offsetY?: number };
    if (typeof color !== 'string' || typeof blur !== 'number' || typeof offsetX !== 'number' || typeof offsetY !== 'number') {
      throw new Error('color, blur, offsetX, offsetY are all required unless remove=true');
    }
    applyShadowToSelection({ color, blur, offsetX, offsetY });
    return `shadow applied (${color}, blur ${blur})`;
  },
});

registerSkill({
  name: 'apply_gradient',
  description: 'Apply a linear or radial gradient fill to the current selection.',
  input_schema: {
    type: 'object',
    properties: {
      stops: {
        type: 'array',
        items: {
          type: 'object',
          properties: { offset: { type: 'number' }, color: { type: 'string' } },
          required: ['offset', 'color'],
        },
      },
      type: { type: 'string', enum: ['linear', 'radial'] },
      angle: { type: 'number' },
    },
    required: ['stops', 'type'],
  },
  handler: (input) => {
    const { stops, type, angle } = input as { stops?: GradientStop[]; type?: GradientType; angle?: number };
    if (!Array.isArray(stops) || stops.length < 2) throw new Error('stops must be an array of at least 2 {offset,color}');
    if (type !== 'linear' && type !== 'radial') throw new Error('type must be "linear" or "radial"');
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    applyGradientToSelection(stops, type, typeof angle === 'number' ? angle : 0);
    return `gradient (${type}) applied with ${stops.length} stops`;
  },
});

registerSkill({
  name: 'resize_canvas',
  description: 'Resize the document canvas to the given width/height in pixels.',
  input_schema: {
    type: 'object',
    properties: { width: { type: 'number' }, height: { type: 'number' } },
    required: ['width', 'height'],
  },
  handler: ({ width, height }) => {
    if (typeof width !== 'number' || typeof height !== 'number') throw new Error('width and height must be numbers');
    if (width < 1 || height < 1) throw new Error('width/height must be positive');
    resizeCanvas(width, height);
    useEditor.getState().setDoc({ width, height });
    pushHistory();
    return `canvas resized to ${width}x${height}`;
  },
});

registerSkill({
  name: 'set_background',
  description: 'Set the canvas background color (CSS color).',
  input_schema: {
    type: 'object',
    properties: { color: { type: 'string' } },
    required: ['color'],
  },
  handler: ({ color }) => {
    if (typeof color !== 'string' || !color) throw new Error('color is required');
    const c = getCanvas();
    if (!c) return 'no canvas';
    setBackground(color);
    useEditor.getState().setDoc({ background: color });
    pushHistory();
    return `background set to ${color}`;
  },
});

registerSkill({
  name: 'select_all',
  description: 'Select all objects on the canvas.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    const objs = c.getObjects().filter((o) => !(o as { excludeFromExport?: boolean }).excludeFromExport);
    if (!objs.length) return 'nothing to select';
    c.discardActiveObject();
    const sel = new fabric.ActiveSelection(objs, { canvas: c });
    c.setActiveObject(sel);
    c.requestRenderAll();
    return `selected ${objs.length} object(s)`;
  },
});

registerSkill({
  name: 'delete_selection',
  description: 'Delete the currently selected objects.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    const n = c.getActiveObjects().length;
    if (!n) return 'no selection';
    deleteSelection();
    return `deleted ${n} object(s)`;
  },
});

registerSkill({
  name: 'group_selection',
  description: 'Group the currently selected objects (requires an active multi-selection).',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    const active = c.getActiveObject();
    if (!active || active.type !== 'activeselection') return 'select 2+ objects first';
    groupSelection();
    pushHistory();
    return 'grouped';
  },
});

registerSkill({
  name: 'ungroup_selection',
  description: 'Ungroup the currently selected group.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    const active = c.getActiveObject();
    if (!active || active.type !== 'group') return 'select a group first';
    ungroupSelection();
    pushHistory();
    return 'ungrouped';
  },
});

registerSkill({
  name: 'duplicate_selection',
  description: 'Duplicate the currently selected objects, optionally offset by dx/dy.',
  input_schema: {
    type: 'object',
    properties: { dx: { type: 'number' }, dy: { type: 'number' } },
  },
  handler: ({ dx, dy }) => {
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    duplicateSelection();
    // duplicateSelection has a built-in +20/+20 offset; if caller supplied a
    // custom dx/dy, apply it as an additional nudge after the async clone.
    if (typeof dx === 'number' || typeof dy === 'number') {
      // Use a microtask to wait for the cloned object to land.
      setTimeout(() => {
        const extraDx = (typeof dx === 'number' ? dx : 0) - 20;
        const extraDy = (typeof dy === 'number' ? dy : 0) - 20;
        if (extraDx || extraDy) nudgeSelection(extraDx, extraDy);
      }, 50);
    }
    return 'duplicated';
  },
});

registerSkill({
  name: 'zoom_fit',
  description: 'Fit the canvas content to the viewport.',
  input_schema: { type: 'object', properties: {} },
  handler: () => {
    zoomFit();
    return 'zoomed to fit';
  },
});

registerSkill({
  name: 'set_eraser_size',
  description: 'Set the eraser brush size in document pixels (clamped to 2..400).',
  input_schema: {
    type: 'object',
    properties: { size: { type: 'number' } },
    required: ['size'],
  },
  handler: ({ size }) => {
    if (typeof size !== 'number' || !isFinite(size)) throw new Error('size must be a number');
    useEditor.getState().setEraserSize(size);
    const applied = useEditor.getState().eraserSize;
    return `eraser size set to ${applied}px`;
  },
});

// Surface a non-blocking toast notification to the user.
registerSkill({
  name: 'show_toast',
  description: 'Show a non-blocking toast notification to the user. kind: info|success|warn|error.',
  input_schema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['info', 'success', 'warn', 'error'] },
      title: { type: 'string' },
      message: { type: 'string' },
    },
    required: ['kind', 'message'],
  },
  handler: ({ kind, title, message }) => {
    const k = (kind as ToastKind);
    if (k !== 'info' && k !== 'success' && k !== 'warn' && k !== 'error') {
      throw new Error('kind must be info|success|warn|error');
    }
    if (typeof message !== 'string' || !message) throw new Error('message is required');
    const id = toast.show({
      kind: k,
      message,
      ...(typeof title === 'string' && title ? { title } : {}),
    });
    return `toast shown (${id})`;
  },
});

// Smart SVG import — lets the AI ingest model-generated SVG markup directly
// onto the canvas (with gradient / <style> preservation). Returns a summary
// of objects added and any unsupported features dropped.
registerSkill({
  name: 'import_svg',
  description: 'Import an SVG string onto the canvas with smart pre-processing (preserves gradients, inline <style> blocks, currentColor). Returns count of objects added and any warnings about dropped features (filter/mask/use/foreignObject/embedded fonts).',
  input_schema: {
    type: 'object',
    properties: { svg: { type: 'string' } },
    required: ['svg'],
  },
  handler: async ({ svg }) => {
    if (typeof svg !== 'string' || !svg.trim()) throw new Error('svg must be a non-empty string');
    // Dynamic import — svgImport (with its pre-processing pipeline) stays out
    // of the eagerly-loaded entry chunk; the skill handler is async anyway so
    // the first call pays a one-time chunk fetch.
    const { importSVGSmart } = await import('./lib/svgImport');
    const res = await importSVGSmart(svg);
    const warn = res.warnings.length ? ` warnings: ${res.warnings.join(' | ')}` : '';
    return `imported svg (${res.added} object${res.added === 1 ? '' : 's'}).${warn}`;
  },
});

// Array transform skills — Illustrator "Object > Repeat" analogue. Each
// clones the selection across a regular pattern and pushes one history step.
registerSkill({
  name: 'repeat_grid',
  description: 'Repeat the current selection in a cols × rows grid, offset by (dx, dy) pixels per step.',
  input_schema: {
    type: 'object',
    properties: {
      cols: { type: 'number' },
      rows: { type: 'number' },
      dx: { type: 'number' },
      dy: { type: 'number' },
    },
    required: ['cols', 'rows', 'dx', 'dy'],
  },
  handler: async ({ cols, rows, dx, dy }) => {
    if (typeof cols !== 'number' || typeof rows !== 'number' || typeof dx !== 'number' || typeof dy !== 'number') {
      throw new Error('cols, rows, dx, dy must all be numbers');
    }
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    const n = await repeatGrid({ cols, rows, dx, dy });
    return `grid repeat: +${n}`;
  },
});

registerSkill({
  name: 'repeat_radial',
  description: 'Repeat the current selection N times around a circle of the given radius (in pixels).',
  input_schema: {
    type: 'object',
    properties: {
      count: { type: 'number' },
      radius: { type: 'number' },
    },
    required: ['count', 'radius'],
  },
  handler: async ({ count, radius }) => {
    if (typeof count !== 'number' || typeof radius !== 'number') {
      throw new Error('count and radius must be numbers');
    }
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    const n = await repeatRadial({ count, radius });
    return `radial repeat: +${n}`;
  },
});

registerSkill({
  name: 'repeat_mirror',
  description: 'Mirror the current selection across an axis (horizontal | vertical | both).',
  input_schema: {
    type: 'object',
    properties: {
      axis: { type: 'string', enum: ['horizontal', 'vertical', 'both'] },
    },
    required: ['axis'],
  },
  handler: async ({ axis }) => {
    if (axis !== 'horizontal' && axis !== 'vertical' && axis !== 'both') {
      throw new Error('axis must be horizontal | vertical | both');
    }
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    const n = await repeatMirror({ axis });
    return `mirror repeat: +${n}`;
  },
});

// Toggle Illustrator-style "Outline view" — renders every object as a thin
// wireframe (no fill, no shadow). Pass { on: true|false } to set explicitly,
// or omit `on` to flip the current state.
registerSkill({
  name: 'toggle_outline_view',
  description: 'Toggle Illustrator-style Outline view (thin wireframe rendering of every object). Pass { on: true|false } to set explicitly, or omit `on` to flip the current state.',
  input_schema: {
    type: 'object',
    properties: { on: { type: 'boolean' } },
  },
  handler: ({ on }) => {
    const next = typeof on === 'boolean' ? on : !isOutlineMode();
    setOutlineMode(next);
    return `outline view ${next ? 'on' : 'off'}`;
  },
});

// Stroke alignment — Illustrator/Figma "inside / center / outside" stroke
// placement. Visual approximation on top of Fabric (see src/lib/strokeAlign.ts
// for caveats).
registerSkill({
  name: 'set_stroke_align',
  description: 'Set stroke alignment on the current selection: center (default Fabric behaviour), inside (clipPath trick), or outside (width-doubled approximation).',
  input_schema: {
    type: 'object',
    properties: { align: { type: 'string', enum: ['center', 'inside', 'outside'] } },
    required: ['align'],
  },
  handler: ({ align }) => {
    if (align !== 'center' && align !== 'inside' && align !== 'outside') {
      throw new Error('align must be center | inside | outside');
    }
    const c = getCanvas();
    if (!c) return 'no canvas';
    if (!c.getActiveObjects().length) return 'no selection';
    applyStrokeAlign(align as StrokeAlign);
    return `stroke align: ${align}`;
  },
});

/**
 * Skeleton for the delay-mounted LayersPanel — same header shape as the real
 * panel (panel-header + count chip) plus pulsing rows, so the swap reads as
 * continuous fill rather than a late-appearing panel. Decorative only:
 * aria-hidden because it carries no information (the real panel announces
 * itself on mount); the global prefers-reduced-motion rule neutralises the
 * pulse for users who opted out.
 */
function LayersSkeleton() {
  const t = useT();
  return (
    <section aria-hidden="true">
      <div className="panel-header"><h3 className="contents">{t('Layers')}</h3><span className="panel-count">&nbsp;</span></div>
      <div className="px-2 pb-2 space-y-1.5 animate-pulse">
        {[12, 16, 10, 14].map((w, i) => (
          <div key={i} className="h-4 rounded bg-panel3" style={{ width: `${w * 6}%` }} />
        ))}
      </div>
    </section>
  );
}

/**
 * Skeleton for the lazy MenuBar — same root element and class string as the
 * real bar (<header class="topbar h-11 flex items-center px-2 min-[1400px]:px-3
 * gap-1 min-[1400px]:gap-2 text-xs">) so the swap at chunk-load reads as a
 * recolour of the same strip, not a layout shift: identical height (h-11 =
 * 44px), gradient, and bottom border come free from .topbar. Placeholder
 * blocks approximate the left cluster (logo + separator + the nine menu
 * labels) plus one trailing right-side chip, and follow the bar's narrow-window
 * steps: the logo block is mark-width below 1100px (no wordmark there) and
 * full width from 1100px up. Decorative only: aria-hidden, plain divs/spans —
 * no banner landmark, no buttons or inputs, so nothing joins the tab order or
 * the accessibility tree while the chunk streams in (same contract as
 * PlotterChipSkeleton / LayersSkeleton). Exported for the menubarLazy test,
 * which pins the same-shape contract against the real MenuBar's root classes.
 */
export function MenuBarSkeleton() {
  return (
    <header className="topbar h-11 flex items-center px-2 min-[1400px]:px-3 gap-1 min-[1400px]:gap-2 text-xs" aria-hidden="true">
      <div className="h-4 w-8 min-[1100px]:w-[112px] rounded bg-panel3 animate-pulse" />
      <span className="topbar-sep" />
      <div className="flex items-center gap-1 min-[1400px]:gap-2 animate-pulse">
        {[36, 36, 52, 44, 56, 76, 44, 48, 44].map((w, i) => (
          <div key={i} className="h-3 rounded bg-panel3" style={{ width: `${w}px` }} />
        ))}
      </div>
      <div className="ml-auto h-4 w-14 rounded bg-panel3 animate-pulse" />
    </header>
  );
}

/**
 * Skeleton for the lazy PropertiesPanel — same root element and class string
 * as the real panel (<div class="flex flex-col text-xs overflow-y-auto h-full">)
 * so the swap at chunk-load reads as the rows filling in, not a
 * late-appearing panel: identical scroll container, section dividers and
 * padding (.panel-section p-3), and the field-label rhythm all come free from
 * the shared classes. Placeholder blocks approximate the no-selection first
 * screen (an "Appearance"-style section header plus fill/stroke rows, then a
 * second section — the real panel skips the Selection section when nothing
 * is selected). Decorative only: aria-hidden, plain divs — no landmark, no
 * buttons or inputs, so nothing joins the tab order or the accessibility
 * tree while the chunk streams in (same contract as MenuBarSkeleton /
 * LayersSkeleton; the global prefers-reduced-motion rule neutralises the
 * pulse). Exported for the propertiesLazy test, which pins the same-shape
 * contract against the real panel's root classes.
 */
export function PropertiesSkeleton() {
  return (
    <div className="flex flex-col text-xs overflow-y-auto h-full" aria-hidden="true">
      {[0, 1].map((section) => (
        <div key={section} className="panel-section p-3 space-y-1.5">
          <div className="h-2.5 w-20 rounded bg-panel3 animate-pulse" />
          <div className="h-5 rounded bg-panel3 animate-pulse" style={{ width: '100%' }} />
          <div className="h-5 rounded bg-panel3 animate-pulse" style={{ width: '70%' }} />
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const t = useT();
  const lang = useI18n((s) => s.lang);
  // Cold-boot flash guard: a persisted-zh user must not see one English
  // frame while the lazy zh dictionary chunk loads. English is always
  // ready; the gate only ever holds for the dictionary's fetch window.
  const i18nReady = useI18nReady();

  // Keep <html lang> in sync with the active locale — screen readers, browser
  // spell-check, and Google's "Translate this page" prompt all consult it.
  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  }, [lang]);

  const [showAI, setShowAI] = useState(false);
  const [showDebug, setShowDebug] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(() => !hasOnboarded());
  // Crash-recovery modal: the autosave entry being offered (null = closed).
  // Its chunk only loads when a crash really left unsaved work behind.
  const [recoveryEntry, setRecoveryEntry] = useState<AutoSaveEntry | null>(null);
  // LayersPanel mounts one beat after boot — first canvas paint stays
  // unblocked while the panel + layerOps chunk streams in behind a skeleton.
  const [layersMounted, setLayersMounted] = useState(false);
  const [mobileAsideOpen, setMobileAsideOpen] = useState(false);

  // Right sidebar width. Drag the strip on its left edge to widen/narrow;
  // value persists to localStorage so a wider panel survives reloads.
  // Clamp: 240 (Properties' minimum readable width) … 560 (anything more
  // eats the canvas on a standard 1440-wide window).
  const {
    width: rightPanelWidth,
    onMouseDown: onRightPanelResizeStart,
    reset: resetRightPanelWidth,
  } = useResizableWidth({
    storageKey: 'vs:right-panel-w',
    edge: 'left',
    min: 240,
    max: 560,
    initial: 288, // matches the previous static w-72
  });
  const setTool = useEditor(s => s.setTool);
  const setModal = useEditor(s => s.setModal);
  const showPlotter = useEditor(s => s.showPlotter);
  const showEpsonMaint = useEditor(s => s.showEpsonMaint);
  const showCutContour = useEditor(s => s.showCutContour);
  const showPrint = useEditor(s => s.showPrint);
  const showPrinterManager = useEditor(s => s.showPrinterManager);
  const showPrinterStatus = useEditor(s => s.showPrinterStatus);
  const showDocSettings = useEditor(s => s.showDocSettings);
  const showTemplates = useEditor(s => s.showTemplates);
  const showRepeat = useEditor(s => s.showRepeat);
  const showTilePrint = useEditor(s => s.showTilePrint);
  const showOutline = useEditor(s => s.showOutline);
  const showRecolor = useEditor(s => s.showRecolor);
  const showVariableData = useEditor(s => s.showVariableData);
  const showRhinestone = useEditor(s => s.showRhinestone);
  const showSimplify = useEditor(s => s.showSimplify);
  const showTransform = useEditor(s => s.showTransform);
  const showRoundCorners = useEditor(s => s.showRoundCorners);
  const showOffsetPath = useEditor(s => s.showOffsetPath);
  const showBlend = useEditor(s => s.showBlend);
  const showRoughen = useEditor(s => s.showRoughen);
  const showZigzag = useEditor(s => s.showZigzag);
  const showPucker = useEditor(s => s.showPucker);
  const showTwist = useEditor(s => s.showTwist);
  const showFreeDistort = useEditor(s => s.showFreeDistort);
  const showStar = useEditor(s => s.showStar);
  const showFindReplace = useEditor(s => s.showFindReplace);
  const showSingleLineText = useEditor(s => s.showSingleLineText);
  const showFreeformGradient = useEditor(s => s.showFreeformGradient);
  const showSaturate = useEditor(s => s.showSaturate);
  const showHue = useEditor(s => s.showHue);
  const showSplitGrid = useEditor(s => s.showSplitGrid);
  const showResize = useEditor(s => s.showResize);
  const showBrightness = useEditor(s => s.showBrightness);
  const showShear = useEditor(s => s.showShear);
  const showWarp = useEditor(s => s.showWarp);
  const showGrommets = useEditor(s => s.showGrommets);
  const showMakeSticker = useEditor(s => s.showMakeSticker);
  const showProductionPreview = useEditor(s => s.showProductionPreview);
  const showGangSheet = useEditor(s => s.showGangSheet);
  const showTraceArt = useEditor(s => s.showTraceArt);
  const showSurfaceWrap = useEditor(s => s.showSurfaceWrap);
  const showMarginGuides = useEditor(s => s.showMarginGuides);
  const showSeparations = useEditor(s => s.showSeparations);
  const showPreferences = useEditor(s => s.showPreferences);
  const showKeymapEditor = useEditor(s => s.showKeymapEditor);
  const showCommandPalette = useEditor(s => s.showCommandPalette);
  const highContrast = useEditor(s => s.highContrast);
  const liveRef = useRef<HTMLDivElement>(null);
  // Hidden file inputs driven by the command palette (the menu bar has its
  // own copies for menu-driven flows). Mirrors MenuBar's onFile/onImage.
  const paletteOpenRef = useRef<HTMLInputElement>(null);
  const paletteImageRef = useRef<HTMLInputElement>(null);

  // Register the aria-live region with the global a11y helper.
  useEffect(() => {
    setLiveRegion(liveRef.current);
    return () => setLiveRegion(null);
  }, []);

  // Kick off the in-app updater workflow once per app mount. No-ops in
  // the PWA build (handled inside initUpdaterOnBoot via isTauri()).
  // Loaded dynamically — this was the only static import pinning the
  // updater module into the eager entry chunk.
  useEffect(() => { void import('./lib/updater').then((m) => m.initUpdaterOnBoot()); }, []);

  // Capture the browser's beforeinstallprompt event so Help → Install can
  // offer an in-app install entry. StrictMode-safe (listeners removed on
  // cleanup); no-ops on platforms that never fire the event.
  useEffect(() => armPwaInstall(), []);

  // Apply high-contrast theme via a data attribute on <html> and persist the
  // choice to localStorage so subsequent loads honour the user's selection
  // (the boot script reads `vs:hc` for the splash paint). Mirrors the theme
  // useEffect pattern so direct `setState` calls also persist.
  useEffect(() => {
    document.documentElement.setAttribute('data-high-contrast', highContrast ? 'true' : 'false');
    try { window.localStorage.setItem('vs:hc', highContrast ? 'true' : 'false'); }
    catch { /* localStorage may be blocked — ignore */ }
    announce(t(highContrast ? 'High contrast enabled' : 'High contrast disabled'));
  }, [highContrast, t]);

  // Light / dark theme — applied via `data-theme` on <html>; persisted to
  // localStorage so the choice survives reloads. High-contrast still wins
  // visually thanks to the `!important` overrides in index.css.
  const theme = useEditor(s => s.theme);
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { window.localStorage.setItem('vs:theme', theme); }
    catch { /* localStorage may be blocked (private mode, file://) — ignore */ }
    announce(t(theme === 'light' ? 'Light theme enabled' : 'Dark theme enabled'));
  }, [t, theme]);

  // Toggle a body class to drive the mobile slide-over CSS.
  useEffect(() => {
    document.body.classList.toggle('aside-mobile-open', mobileAsideOpen);
    return () => document.body.classList.remove('aside-mobile-open');
  }, [mobileAsideOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      const cmd = e.ctrlKey || e.metaKey;
      // Resolve a shortcut id against the user's customised keymap.
      // Keeps each branch's shape identical to the original hardcoded ifs.
      const match = (id: string) => comboMatchesEvent(getKeyBinding(id), e);
      if (e.key === 'Escape' && isIsolationMode()) { e.preventDefault(); exitIsolationMode(); announce(t('Isolation Mode off')); return; }
      // Cmd/Ctrl+K — toggle the global command palette. Checked early so it
      // wins over single-letter tool shortcuts that share the same key.
      if (match('window.commandPalette')) {
        e.preventDefault();
        const { showCommandPalette, setModal: m } = useEditor.getState();
        m('showCommandPalette', !showCommandPalette);
        return;
      }
      // Preferences — Mac convention Cmd+, , registered in the keymap so users
      // can rebind it via Customize Shortcuts.
      if (match('window.preferences')) {
        e.preventDefault();
        const { showPreferences, setModal: m } = useEditor.getState();
        m('showPreferences', !showPreferences);
        return;
      }
      // Cut Contour — fast access to the offset/trace/regmark dialog. Bound
      // to Ctrl+Shift+C; plain Ctrl+C stays as the canvas Copy action.
      if (match('window.cutContour')) {
        e.preventDefault();
        const { showCutContour, setModal: m } = useEditor.getState();
        m('showCutContour', !showCutContour);
        return;
      }
      // Make Sticker — Ctrl+Alt+K (plain Ctrl+K is the command palette).
      // The dialog itself guards for a selection on open, so an empty-canvas
      // press toasts "Select something first." and re-closes.
      if (match('document.makeSticker')) {
        e.preventDefault();
        const { showMakeSticker, setModal: m } = useEditor.getState();
        m('showMakeSticker', !showMakeSticker);
        return;
      }
      // Legacy Ctrl+Z block also routes Ctrl+Shift+Z → Redo; we keep that
      // fork by checking the dedicated redo-shift binding before plain undo.
      if (match('edit.redoShift')) { e.preventDefault(); redo(); announce(t('Redo')); return; }
      if (match('edit.undo')) { e.preventDefault(); undo(); announce(t('Undo')); return; }
      // Ctrl/Cmd+Alt+Y toggles Outline View. We deliberately don't claim plain
      // Ctrl+Y (Illustrator's mac shortcut) because Ctrl+Y is Redo on
      // Windows/Linux and we don't want to fight the existing Redo binding.
      if (match('view.outline')) {
        e.preventDefault();
        const next = !isOutlineMode();
        setOutlineMode(next);
        announce(t(next ? 'Outline View on' : 'Outline View off'));
        return;
      }
      if (match('edit.redo')) { e.preventDefault(); redo(); announce(t('Redo')); return; }
      if (match('edit.duplicate')) { e.preventDefault(); duplicateSelection(); announce(t('Duplicate')); return; }
      if (match('edit.transformAgain')) { e.preventDefault(); repeatTransform().then((ok) => { if (ok) announce(t('Transform Again')); }); return; }
      if (match('object.isolation')) { e.preventDefault(); if (toggleIsolationMode()) announce(t(isIsolationMode() ? 'Isolation Mode on' : 'Isolation Mode off')); return; }
      if (match('path.averageAnchors')) { e.preventDefault(); const n = averageSelectedAnchors('both'); announce(n ? t('Average Anchor Points') : t('Shift-click two or more path anchors first.')); return; }
      // Clipboard: copy/cut/paste go through the in-app clipboard exported by
      // CanvasContextMenu — the system clipboard can't carry Fabric objects.
      if (match('edit.copy')) { e.preventDefault(); if (copySelection()) announce(t('Copy')); return; }
      if (match('edit.cut')) { e.preventDefault(); if (cutSelection()) announce(t('Cut')); return; }
      if (match('edit.pasteInPlace')) { e.preventDefault(); pasteFromClipboard(undefined, true).then((ok) => { if (ok) announce(t('Paste in Place')); }); return; }
      if (match('edit.pasteInFront')) { e.preventDefault(); pasteFromClipboard(undefined, true, 'front').then((ok) => { if (ok) announce(t('Paste in Front')); }); return; }
      if (match('edit.pasteInBack')) { e.preventDefault(); pasteFromClipboard(undefined, true, 'back').then((ok) => { if (ok) announce(t('Paste in Back')); }); return; }
      if (match('edit.paste')) { e.preventDefault(); pasteFromClipboard().then((ok) => { if (ok) announce(t('Paste')); }); return; }
      // Cmd+Shift+G must be checked before plain Cmd+G so the shift modifier
      // routes to ungroup. Both bypass the lowercase tool map (which requires
      // !cmd) so we don't collide with the "g" polygon-tool shortcut.
      if (match('edit.ungroup')) { e.preventDefault(); ungroupSelection(); pushHistory(); announce(t('Ungroup')); return; }
      if (match('edit.group')) { e.preventDefault(); groupSelection(); pushHistory(); announce(t('Group')); return; }
      if (match('edit.clipMask')) { e.preventDefault(); if (applyClipMask()) { pushHistory(); announce(t('Make Clipping Mask')); } else toast.warn(t('Select 2 or more objects first.')); return; }
      if (match('edit.releaseClip')) { e.preventDefault(); if (releaseClipMask()) { pushHistory(); announce(t('Release Clipping Mask')); } else toast.warn(t('Select a clipping group first.')); return; }
      if (match('edit.compoundPath')) { e.preventDefault(); if (makeCompoundPath()) announce(t('Make Compound Path')); else toast.warn(t('Select 2 or more objects first.')); return; }
      if (match('edit.releaseCompound')) { e.preventDefault(); if (releaseCompoundPath()) announce(t('Release Compound Path')); else toast.warn(t('Select a compound path first.')); return; }
      if (match('view.zoomIn')) { e.preventDefault(); zoomBy(1.25); announce(t('Zoom In')); return; }
      if (match('view.zoomOut')) { e.preventDefault(); zoomBy(1 / 1.25); announce(t('Zoom Out')); return; }
      if (match('view.zoomFit')) { e.preventDefault(); zoomFit(); announce(t('Fit to Page')); return; }
      if (match('view.toggleGuides')) { e.preventDefault(); const s = useEditor.getState(); s.setGuidesVisible(!s.guidesVisible); announce(t('Show Guides')); return; }
      if (match('view.actualSize')) {
        e.preventDefault();
        const c = getCanvas();
        if (c) zoomToPoint(c.getWidth() / 2, c.getHeight() / 2, 1);
        announce(t('Actual Size'));
        return;
      }
      if (match('view.zoomSelection')) {
        e.preventDefault();
        announce(zoomToSelection() ? t('Zoom to Selection') : t('Fit to Page'));
        return;
      }
      if (match('window.plotter')) {
        e.preventDefault();
        const { showPlotter, setModal: m } = useEditor.getState();
        m('showPlotter', !showPlotter);
        return;
      }
      if (match('file.new')) {
        e.preventDefault();
        void showConfirm({ title: t('New document'), message: t('Clear canvas?'), confirmLabel: t('Clear'), danger: true }).then(ok => {
          if (ok) discardSessionAndReload();
        });
        announce(t('New'));
        return;
      }
      if (match('file.newFromTemplate')) {
        e.preventDefault();
        setModal('showTemplates', true);
        announce(t('New from Template…'));
        return;
      }
      if (match('file.openProject')) {
        e.preventDefault();
        void withProjectFile(m => m.openProjectFromFile());
        announce(t('Open Project…'));
        return;
      }
      if (match('file.saveProject')) {
        e.preventDefault();
        void withProjectFile(m => m.saveProjectQuick());
        announce(t('Save Project'));
        return;
      }
      if (match('file.saveProjectAs')) {
        e.preventDefault();
        void withProjectFile(m => m.saveProjectToFile());
        announce(t('Save Project As…'));
        return;
      }
      if (match('view.toggleTheme')) {
        e.preventDefault();
        const s = useEditor.getState();
        s.setTheme(s.theme === 'light' ? 'dark' : 'light');
        announce(t('Toggle Theme'));
        return;
      }
      if (match('file.open')) {
        e.preventDefault();
        paletteOpenRef.current?.click();
        announce(t('Open SVG / JSON…'));
        return;
      }
      if (match('file.importImage')) {
        e.preventDefault();
        paletteImageRef.current?.click();
        announce(t('Import Image…'));
        return;
      }
      if (match('file.exportSvg')) {
        e.preventDefault();
        // Routes through the format registry — same path as the File menu and
        // CommandPalette's Export SVG entry. Toast + error surfacing kept at
        // the call site because the keyboard shortcut wants the toast to fire
        // *and* the screen-reader announcement, while the registry handler
        // alone doesn't carry the announcement.
        try { void getFormat('svg')?.export?.(); toast.success(`${t('Exported')} SVG`); }
        catch (err) { toast.error((err as Error).message); }
        announce(t('Export SVG'));
        return;
      }
      if (match('file.print')) {
        e.preventDefault();
        setModal('showPrint', true);
        announce(t('Print'));
        return;
      }
      if (match('file.tilePrint')) {
        e.preventDefault();
        setModal('showTilePrint', true);
        announce(t('Tile Print…'));
        return;
      }
      if (match('arrange.forwardFront')) {
        e.preventDefault();
        if (e.shiftKey) { bringToFront(); announce(t('Bring to Front')); }
        else { bringForward(); announce(t('Bring Forward')); }
        return;
      }
      if (match('arrange.backwardBack')) {
        e.preventDefault();
        if (e.shiftKey) { sendToBack(); announce(t('Send to Back')); }
        else { sendBackward(); announce(t('Send Backward')); }
        return;
      }
      const runAlignShortcut = (action: () => void, minSelection: number, label: string) => {
        e.preventDefault();
        if ((getCanvas()?.getActiveObjects().length ?? 0) < minSelection) {
          toast.warn(t(minSelection === 3 ? 'Select 3 or more objects first.' : 'Select 2 or more objects first.'));
          return;
        }
        action();
        announce(t(label));
      };
      if (match('align.left')) { runAlignShortcut(() => alignSelection('left'), 2, 'Align left'); return; }
      if (match('align.centerH')) { runAlignShortcut(() => alignSelection('centerH'), 2, 'Align center horizontally'); return; }
      if (match('align.right')) { runAlignShortcut(() => alignSelection('right'), 2, 'Align right'); return; }
      if (match('align.top')) { runAlignShortcut(() => alignSelection('top'), 2, 'Align top'); return; }
      if (match('align.centerV')) { runAlignShortcut(() => alignSelection('centerV'), 2, 'Align center vertically'); return; }
      if (match('align.bottom')) { runAlignShortcut(() => alignSelection('bottom'), 2, 'Align bottom'); return; }
      if (match('distribute.horizontal')) { runAlignShortcut(() => distributeSelection('horizontal'), 3, 'Distribute horizontally (equal spacing)'); return; }
      if (match('distribute.vertical')) { runAlignShortcut(() => distributeSelection('vertical'), 3, 'Distribute vertically (equal spacing)'); return; }
      if (match('edit.flipH')) { e.preventDefault(); flipSelection('x'); announce(t('Flip Horizontal')); return; }
      if (match('edit.flipV')) { e.preventDefault(); flipSelection('y'); announce(t('Flip Vertical')); return; }
      if (match('edit.join')) { e.preventDefault(); if (joinSelection()) announce(t('Join Paths')); else toast.warn(t('Select 1 open path to close, or 2 to join.')); return; }
      if (match('edit.swapFillStroke')) { e.preventDefault(); if (swapFillStroke()) announce(t('Swap Fill / Stroke')); return; }
      if (match('edit.defaultColors')) { e.preventDefault(); defaultColors(); announce(t('Default Fill / Stroke')); return; }
      if (match('appearance.noFill')) { e.preventDefault(); if ((getCanvas()?.getActiveObjects().length ?? 0) < 1) toast.warn(t('Select something first.')); else { applyStyleToSelection({ fill: '' }); announce(t('No Fill')); } return; }
      if (match('appearance.noStroke')) { e.preventDefault(); if ((getCanvas()?.getActiveObjects().length ?? 0) < 1) toast.warn(t('Select something first.')); else { applyStyleToSelection({ stroke: '', strokeWidth: 0 }); announce(t('No Stroke')); } return; }
      if (match('edit.selectAll')) {
        e.preventDefault();
        const c = getCanvas();
        if (c) {
          const objs = c.getObjects().filter((o) => !(o as { excludeFromExport?: boolean }).excludeFromExport);
          if (objs.length) {
            c.discardActiveObject();
            const sel = new fabric.ActiveSelection(objs, { canvas: c });
            c.setActiveObject(sel);
            c.requestRenderAll();
            announce(t('Select All'));
          }
        }
        return;
      }
      if (match('edit.lockSelection')) { e.preventDefault(); const n = lockSelection(); if (n) announce(t('Lock Selection')); else toast.warn(t('Select something first.')); return; }
      if (match('edit.unlockAll')) { e.preventDefault(); const n = unlockAll(); if (n) announce(t('Unlock All')); else toast.warn(t('No locked objects.')); return; }
      if (match('edit.hideSelection')) { e.preventDefault(); if (hideSelection()) announce(t('Hide Selection')); return; }
      if (match('edit.showAll')) { e.preventDefault(); const n = showAll(); if (n) announce(t('Show All')); return; }
      if (match('text.createOutlines')) {
        e.preventDefault();
        void createOutlinesFromText().then(ok => {
          if (ok) { toast.success(t('Text converted to outlines')); announce(t('Create Outlines')); }
          else toast.warn(t('Select a single text object to enable'));
        });
        return;
      }
      if (match('text.splitLines')) {
        e.preventDefault();
        const n = splitTextToLines();
        if (n) { toast.success(`${n} ${t('lines created')}`); announce(t('Break Text into Lines')); }
        else toast.warn(t('Select multi-line text first.'));
        return;
      }
      if (match('text.splitLetters')) {
        e.preventDefault();
        const n = splitTextToLetters();
        if (n) { toast.success(`${n} ${t('letters created')}`); announce(t('Break Text into Letters')); }
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.arcDown')) {
        e.preventDefault();
        if (applyTextOnArc(true)) announce(t('Text on Arc (Down)'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.arcUp')) {
        e.preventDefault();
        if (applyTextOnArc(false)) announce(t('Text on Arc (Up)'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.smartPunctuation')) {
        e.preventDefault();
        const n = smartPunctuationSelection();
        if (n) { toast.success(`${n} ${t('text objects updated')}`); announce(t('Smart Punctuation')); }
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.caseSentence')) {
        e.preventDefault();
        if (changeCaseSelection('sentence')) announce(t('Sentence case'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.caseTitle')) {
        e.preventDefault();
        if (changeCaseSelection('title')) announce(t('Title Case'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.caseLower')) {
        e.preventDefault();
        if (changeCaseSelection('lower')) announce(t('lowercase'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.caseUpper')) {
        e.preventDefault();
        if (changeCaseSelection('upper')) announce(t('UPPERCASE'));
        else toast.warn(t('Select a text object first.'));
        return;
      }
      if (match('text.singleLine')) {
        e.preventDefault();
        setModal('showSingleLineText', true);
        announce(t('Single-line Text…'));
        return;
      }
      if (match('text.findReplace')) {
        e.preventDefault();
        setModal('showFindReplace', true);
        announce(t('Find & Replace…'));
        return;
      }
      if (match('text.variableData')) {
        e.preventDefault();
        if ((getCanvas()?.getActiveObjects().length ?? 0) < 1) toast.warn(t('Select something first.'));
        else { setModal('showVariableData', true); announce(t('Variable Data…')); }
        return;
      }
      if (match('text.fontSizeUp')) { e.preventDefault(); if (adjustFontSize(2)) announce(t('Increase Font Size')); return; }
      if (match('text.fontSizeDown')) { e.preventDefault(); if (adjustFontSize(-2)) announce(t('Decrease Font Size')); return; }
      if (match('text.trackingUp')) { e.preventDefault(); if (adjustTracking(25)) { announce(t('Tracking')); return; } if (!e.key.startsWith('Arrow')) { toast.warn(t('Select a text object first.')); return; } }
      if (match('text.trackingDown')) { e.preventDefault(); if (adjustTracking(-25)) { announce(t('Tracking')); return; } if (!e.key.startsWith('Arrow')) { toast.warn(t('Select a text object first.')); return; } }
      if (match('text.leadingUp')) { e.preventDefault(); if (adjustLeading(0.05)) { announce(t('Leading')); return; } if (!e.key.startsWith('Arrow')) { toast.warn(t('Select a text object first.')); return; } }
      if (match('text.leadingDown')) { e.preventDefault(); if (adjustLeading(-0.05)) { announce(t('Leading')); return; } if (!e.key.startsWith('Arrow')) { toast.warn(t('Select a text object first.')); return; } }
      if (match('edit.selectInverse')) { e.preventDefault(); const n = selectInverse(); if (n) announce(t('Select Inverse')); return; }
      if (match('edit.selectNextAbove')) { e.preventDefault(); if (selectObjectInStack('up')) announce(t('Select Next Object Above')); return; }
      if (match('edit.selectNextBelow')) { e.preventDefault(); if (selectObjectInStack('down')) announce(t('Select Next Object Below')); return; }
      if (match('edit.deselectAll')) {
        e.preventDefault();
        const c = getCanvas();
        if (c && c.getActiveObjects().length > 0) {
          c.discardActiveObject();
          c.requestRenderAll();
          announce(t('Deselect'));
        }
        return;
      }
      // Excluded from BINDINGS: Delete/Backspace are two equivalent keys for
      // one action — a single combo can't model that alias cleanly.
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); announce(t('Delete')); return; }
      // Pen tool first crack at Esc / Enter — Esc finishes an open bezier
      // path, Enter closes it. Both no-op when the pen has nothing in
      // flight so the existing Escape-deselect / Enter-default-button
      // semantics keep working.
      if (e.key === 'Escape' && useEditor.getState().tool === 'pen') {
        if (penEscape()) { e.preventDefault(); announce(t('Finish path')); return; }
      }
      if (e.key === 'Enter' && useEditor.getState().tool === 'pen' && !e.isComposing) {
        if (penEnter()) { e.preventDefault(); announce(t('Close path')); return; }
      }
      // Measure tool: Enter pins the live measurement as a dimension annotation.
      if (e.key === 'Enter' && useEditor.getState().tool === 'measure' && !e.isComposing) {
        if (commitDimensionCache) {
          if (commitDimensionCache()) { e.preventDefault(); announce(t('Dimension added')); return; }
        } else {
          // Cold press before the idle warm-up lands — reserve the keypress
          // and pin the dimension the moment the module resolves.
          e.preventDefault();
          void loadCommitDimension().then(() => { if (commitDimensionCache?.()) announce(t('Dimension added')); });
          return;
        }
      }
      // Excluded from BINDINGS: Escape has conditional preventDefault so dialog
      // close handlers still see the key when nothing is selected.
      if (e.key === 'Escape') {
        const c = getCanvas();
        if (c && c.getActiveObjects().length > 0) {
          e.preventDefault();
          c.discardActiveObject();
          c.requestRenderAll();
          announce(t('Deselect'));
          return;
        }
        // No selection — fall through (don't preventDefault) so dialogs / inline
        // editors that listen for Escape can still close themselves.
      }
      if (match('help.shortcuts')) { e.preventDefault(); setModal('showShortcuts', true); return; }
      // F1 toggles the in-app Help Center — additive; everything else stays
      // untouched. Skipped while typing in inputs (the early-return above).
      if (match('help.helpCenter')) {
        e.preventDefault();
        const { showHelpCenter, setModal: m } = useEditor.getState();
        m('showHelpCenter', !showHelpCenter);
        return;
      }
      // Ctrl+Shift+D — hidden developer affordance. Same toggle the Help
      // submenu "Debug Panel" entry uses; the chord matches every browser /
      // editor's dev-tools convention so power users discover it naturally.
      if (match('help.debugPanel')) {
        e.preventDefault();
        setShowDebug(v => !v);
        return;
      }
      // Excluded from BINDINGS: arrow nudge — four keys + Shift multiplier
      // can't be expressed as a single rebindable combo. Text tracking/leading
      // Alt+arrows live above as rebindable Type shortcuts.
      const arrowMap: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      // `defaultPrevented`: roving toolbars, menus and listboxes handle the
      // arrow keys themselves and call preventDefault(). This window-level
      // handler runs after them, and without the check it nudged the selected
      // objects by 1px on every arrow press made anywhere in the UI.
      if (arrowMap[e.key] && !e.defaultPrevented) {
        e.preventDefault();
        const [dx, dy] = arrowMap[e.key];
        const inc = getKeyboardIncrement(); const step = e.shiftKey ? inc * 10 : inc; nudgeSelection(dx * step, dy * step); return;
      }
      // Tool shortcuts — each is its own binding so users can rebind them.
      // Wrapped in !cmd to preserve the original "letter tool requires no
      // modifier" rule (otherwise Ctrl+S etc. would also hit 's').
      if (!cmd) {
        // Single-key tool shortcuts (V/R/E/L/G/P/B/X/T/H/Z) — iterate the
        // registry so adding a new toolbar tool registers its shortcut here
        // for free. `match` checks the current keybinding for `tool.<id>`;
        // bindings live in keymap.ts and are user-customisable.
        for (const h of listTools()) {
          if (!h.icon) continue; // skip non-toolbar tools (directSelect)
          if (match(`tool.${h.id}`)) {
            setTool(h.id);
            announce(t(h.label));
            return;
          }
        }
      }
    };
    // Spacebar = temporary Hand tool (Photoshop/Illustrator/Figma convention).
    // Holds the previous tool ID and restores it on key-up so users can pan
    // momentarily without losing their selection / pen / brush context.
    let spaceHeld = false;
    let prevTool: ReturnType<typeof useEditor.getState>['tool'] | null = null;
    const onSpaceDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || spaceHeld) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      const currentTool = useEditor.getState().tool;
      if (currentTool === 'hand') return; // already panning
      e.preventDefault();
      spaceHeld = true;
      prevTool = currentTool;
      setTool('hand');
    };
    const onSpaceUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !spaceHeld) return;
      e.preventDefault();
      spaceHeld = false;
      if (prevTool) { setTool(prevTool); prevTool = null; }
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onSpaceDown);
    window.addEventListener('keyup', onSpaceUp);
    logger.info('app', 'Anchorworks ready. Press V/R/E/L/G/P/B/X/T/H/Z/M to switch tools. Hold Space to pan.');
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onSpaceDown);
      window.removeEventListener('keyup', onSpaceUp);
    };
  }, [setTool, setModal, t]);

  // Avoid duplicate fabric noise
  useEffect(() => { fabric.config.NUM_FRACTION_DIGITS = 3; }, []);

  // Auto-save canvas to localStorage on a fixed interval.
  useEffect(() => {
    startAutoSave();
    return () => stopAutoSave();
  }, []);

  // Session exit mark. Boot arms `vector.sessionExit` as "not clean"; every
  // normal-exit path (page unload, Tauri window-close request) clears it.
  // Only a mark that was never cleared turns unsaved work into the blocking
  // recovery modal — that is what tells a crash from an ordinary close.
  // Both calls are idempotent, so the StrictMode double-invoke is a no-op.
  useEffect(() => {
    beginSession();
    return installSessionExitTracking();
  }, []);

  // Sync document.title with autosave dirty state + open project name.
  // VSCode-style "●" prefix when there are unsaved changes; project name
  // (when one is open) is prepended so users browsing tabs / window list
  // can tell which design they're looking at.
  useEffect(() => {
    const APP = 'Anchorworks';
    // Strip `.vstudio.json` (or any trailing `.ext`/`.ext.ext`) for display.
    // Browser tabs are width-constrained; the filename without machine-
    // readable extension is what users actually recognise.
    const stripExt = (n: string) => n.replace(/\.vstudio(\.json)?$|\.[^./]+$/i, '');
    let dirty = false;
    let projectName: string | null = null;
    const update = () => {
      const base = projectName ? `${stripExt(projectName)} — ${APP}` : APP;
      const title = dirty ? `● ${base}` : base;
      document.title = title;
      // Under Tauri, also push to the OS window title — without this the
      // native window stays on its statically-configured tauri.conf.json
      // "Anchorworks" label even after the user opens / edits a project.
      void setNativeWindowTitle(title);
    };
    const unsubA = subscribeAutoSaveStatus((s) => { dirty = s.dirty; update(); });
    // projectFile lives in a lazy chunk (see loadProjectFile above), so the
    // subscription lands once that import resolves. StrictMode-safe cleanup:
    // if the effect tears down before the import lands, `cancelled` skips
    // subscribing entirely (no leaked listener); if it already subscribed,
    // `unsubB` detaches it as before.
    let cancelled = false;
    let unsubB: (() => void) | null = null;
    void loadProjectFile().then((m) => {
      if (cancelled) return;
      unsubB = m.subscribeCurrentProjectName((n) => { projectName = n; update(); });
    }).catch((e) => console.warn('projectFile chunk failed to load — document title sync disabled', e));
    return () => {
      cancelled = true;
      unsubA();
      unsubB?.();
    };
  }, []);

  // Session-restore decision, once per page load, after the canvas has had a
  // chance to initialise (same beat the old dialog used to mount at):
  //   modal — the last session crashed with unsaved work (RecoveryDialog),
  //   quiet — it closed normally with unsaved work (non-blocking toast),
  //   none  — nothing to offer (an empty leftover entry is dropped).
  useEffect(() => {
    let cancelled = false;
    const id = window.setTimeout(() => {
      // Liveness probe first (a second tab / window must not read the first
      // one's armed exit mark as a crash); it resolves in a microtask or two
      // and never rejects.
      void probeInstanceLiveness().then(() => {
        if (cancelled) return;
        const { offer, entry } = resolveSessionOffer(isCanvasEmpty());
        if (offer === 'modal' && entry) setRecoveryEntry(entry);
        else if (offer === 'quiet' && entry) showQuietSessionOffer(entry);
      });
    }, 550);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, []);

  // LayersPanel mounts one beat after boot — visible chrome, but later than
  // first paint so canvas boot never waits on the panel chunk.
  useEffect(() => {
    const id = window.setTimeout(() => setLayersMounted(true), 400);
    return () => window.clearTimeout(id);
  }, []);

  // Warm the command-palette chunk a few seconds after boot (after the
  // critical path has settled) so the first Ctrl+K opens instantly while the
  // palette code still stays out of the eagerly-parsed entry chunk. The
  // measure module warms here too so the measure tool's first Enter-pin is
  // served from the cache above.
  useEffect(() => {
    const id = window.setTimeout(() => {
      void import('./components/CommandPalette');
      void loadCommitDimension();
    }, 5000);
    return () => window.clearTimeout(id);
  }, []);

  // Under Tauri, hook up the native menu listener so File / Edit / View
  // picks dispatch to the same handlers as the DOM MenuBar. No-op in PWA.
  // Dynamic import keeps the tauriMenu module (and its canvasEngine /
  // fabric / outlineView dependencies) out of the PWA entry chunk.
  useEffect(() => {
    void import('./lib/tauriMenu')
      .then(m => m.installNativeMenuListener())
      .catch((e) => console.warn('tauriMenu chunk failed to load — native menu events disabled', e));
  }, []);

  // Hold first paint (after all hooks) until the locale is renderable.
  if (!i18nReady) {
    return <Loading overlay label="…" />;
  }

  return (
    <div className="h-full w-full flex flex-col bg-[rgb(var(--color-app-bg))] relative">
      {/* Skip-to-canvas link: invisible until keyboard-focused. */}
      <a
        href="#main-canvas"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          const el = document.getElementById('main-canvas');
          if (el) {
            el.focus();
            el.scrollIntoView({ block: 'nearest' });
          }
        }}
      >
        {t('Skip to canvas')}
      </a>

      {/* Polite aria-live region populated by announce() helper. */}
      <div
        ref={liveRef}
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />

      {/* MenuBar lazy chunk: the import fires at this first render (see the
          lazy() declaration at the top) — the skeleton below holds the exact
          bar shape (same .topbar/.h-11 classes) until it resolves. */}
      <Suspense fallback={<MenuBarSkeleton />}>
        <MenuBar
          onToggleAI={() => setShowAI(v => !v)}
          onToggleDebug={() => setShowDebug(v => !v)}
          onShowOnboarding={() => setShowOnboarding(true)}
        />
      </Suspense>
      <div className="flex-1 flex overflow-hidden">
        {/* Named section = landmark wrapper: the toolbar itself is only
            role="toolbar" (not a landmark), which axe's `region` rule flags
            as page content outside landmarks. display:contents keeps the
            flex layout untouched. */}
        <section aria-label={t('Tools')} className="contents">
          <Toolbar />
        </section>
        {/* min-w keeps the canvas alive in the flex row: the toolbar, drag
            handle and side panels are all shrink-0, so without a floor the
            canvas is the only flexible item and collapses to 0px once the
            fixed siblings add up to the window width. 320 is the smallest
            width at which the canvas + rulers stay usable. The row itself
            is overflow-hidden, so an impossible combination (e.g. AI panel
            open on a tiny window) clips the panels, not the canvas. */}
        <main className="flex-1 flex flex-col relative min-w-[320px]" aria-label={t('Canvas workspace')}>
          <CanvasView />
          <QuickHelp />
          <StatusBar />
          {showDebug && (
            <Suspense fallback={null}>
              <DebugPanel onClose={() => setShowDebug(false)} />
            </Suspense>
          )}
        </main>
        {/* Drag handle: a 4px-wide hit strip on the LEFT edge of the right
            aside. CSS positions it as a sibling so the cursor + hover tint
            don't bleed into the aside content. Hidden on mobile (≤ 900px)
            where the slide-over takes over. Focusable separators are window
            splitters in ARIA terms, so they must expose their value range
            (axe aria-required-attr) — the px width matches the aside below.
            The named section is a landmark wrapper (axe `region`); display:
            contents preserves the sibling positioning. */}
        <section aria-label={t('Resize right panel')} className="contents">
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Resize right panel')}
            aria-valuemin={240}
            aria-valuemax={560}
            aria-valuenow={rightPanelWidth}
            tabIndex={-1}
            className="aside-resize-handle"
            onMouseDown={onRightPanelResizeStart}
            onDoubleClick={resetRightPanelWidth}
            title={t('Drag to resize · double-click to reset')}
          />
        </section>
        <aside
          className="aside-right shrink-0 bg-panel border-l border-border overflow-y-auto flex flex-col"
          style={{ width: `${rightPanelWidth}px` }}
          aria-label={t('Properties and panels')}
        >
          {/* PropertiesPanel lazy chunk: the import fires at this first render
              (see the lazy() declaration at the top) — the skeleton below
              holds the panel's exact root shape (same scroll-container
              classes) until it resolves. */}
          <Suspense fallback={<PropertiesSkeleton />}>
            <PropertiesPanel />
          </Suspense>
          <AlignPanel />
          <ArtboardsPanel />
          <SymbolsPanel />
          {layersMounted ? (
            <Suspense fallback={<LayersSkeleton />}>
              <LayersPanel />
            </Suspense>
          ) : (
            <LayersSkeleton />
          )}
          <InspectPanel />
          <AssetsPanel />
        </aside>
        {showAI && (
          <Suspense fallback={<Loading overlay label={t('Loading AI…')} />}>
            <AIPanel onClose={() => setShowAI(false)} />
          </Suspense>
        )}
      </div>

      {/* Mobile / tablet: floating button toggles the right sidebar slide-over.
          The CSS rule sets `position: fixed` only at ≤ 900px; outside that
          range we hide it inline via the .aside-mobile-toggle styles. */}
      <button
        type="button"
        className="aside-mobile-toggle"
        aria-label={t('Panels')}
        aria-expanded={mobileAsideOpen}
        onClick={() => setMobileAsideOpen(v => !v)}
      >
        {t('Panels')}
      </button>
      {showPlotter && (
        <Suspense fallback={null}>
          <PlotterDialog />
        </Suspense>
      )}
      {showEpsonMaint && (
        <Suspense fallback={null}>
          <EpsonMaintDialog />
        </Suspense>
      )}
      {showCutContour && (
        <Suspense fallback={null}>
          <CutContourDialog />
        </Suspense>
      )}
      {showPrint && (
        <Suspense fallback={null}>
          <PrintDialog />
        </Suspense>
      )}
      {showPrinterManager && (
        <Suspense fallback={null}>
          <PrinterManagerDialog />
        </Suspense>
      )}
      {showPrinterStatus && (
        <Suspense fallback={null}>
          <PrinterStatusDialog />
        </Suspense>
      )}
      {showDocSettings && (
        <Suspense fallback={null}>
          <DocSettingsDialog />
        </Suspense>
      )}
      {showTemplates && (
        <Suspense fallback={null}>
          <TemplatesDialog />
        </Suspense>
      )}
      {showRepeat && (
        <Suspense fallback={null}>
          <RepeatDialog />
        </Suspense>
      )}
      {showTilePrint && (
        <Suspense fallback={null}>
          <TilePrintDialog />
        </Suspense>
      )}
      {showOutline && (
        <Suspense fallback={null}>
          <OutlineEffectDialog />
        </Suspense>
      )}
      {showRecolor && (
        <Suspense fallback={null}>
          <RecolorDialog />
        </Suspense>
      )}
      {showVariableData && (
        <Suspense fallback={null}>
          <VariableDataDialog />
        </Suspense>
      )}
      {showRhinestone && (
        <Suspense fallback={null}>
          <RhinestoneDialog />
        </Suspense>
      )}
      {showSimplify && (
        <Suspense fallback={null}>
          <SimplifyDialog />
        </Suspense>
      )}
      {showTransform && (
        <Suspense fallback={null}>
          <TransformDialog />
        </Suspense>
      )}
      {showRoundCorners && (
        <Suspense fallback={null}>
          <RoundCornersDialog />
        </Suspense>
      )}
      {showOffsetPath && (
        <Suspense fallback={null}>
          <OffsetPathDialog />
        </Suspense>
      )}
      {showBlend && (
        <Suspense fallback={null}>
          <BlendDialog />
        </Suspense>
      )}
      {showRoughen && (
        <Suspense fallback={null}>
          <RoughenDialog />
        </Suspense>
      )}
      {showZigzag && (
        <Suspense fallback={null}>
          <ZigzagDialog />
        </Suspense>
      )}
      {showPucker && (
        <Suspense fallback={null}>
          <PuckerDialog />
        </Suspense>
      )}
      {showTwist && (
        <Suspense fallback={null}>
          <TwistDialog />
        </Suspense>
      )}
      {showFreeDistort && (
        <Suspense fallback={null}>
          <FreeDistortDialog />
        </Suspense>
      )}
      {showStar && (
        <Suspense fallback={null}>
          <StarDialog />
        </Suspense>
      )}
      {showFindReplace && (
        <Suspense fallback={null}>
          <FindReplaceDialog />
        </Suspense>
      )}
      {showSingleLineText && (
        <Suspense fallback={null}>
          <SingleLineTextDialog />
        </Suspense>
      )}
      {showFreeformGradient && (
        <Suspense fallback={null}>
          <FreeformGradientDialog />
        </Suspense>
      )}
      {showSaturate && (
        <Suspense fallback={null}>
          <SaturateDialog />
        </Suspense>
      )}
      {showHue && (
        <Suspense fallback={null}>
          <HueDialog />
        </Suspense>
      )}
      {showSplitGrid && (
        <Suspense fallback={null}>
          <SplitGridDialog />
        </Suspense>
      )}
      {showResize && (
        <Suspense fallback={null}>
          <ResizeDialog />
        </Suspense>
      )}
      {showBrightness && (
        <Suspense fallback={null}>
          <BrightnessDialog />
        </Suspense>
      )}
      {showShear && (
        <Suspense fallback={null}>
          <ShearDialog />
        </Suspense>
      )}
      {showWarp && (
        <Suspense fallback={null}>
          <WarpDialog />
        </Suspense>
      )}
      {showGrommets && (
        <Suspense fallback={null}>
          <GrommetsDialog />
        </Suspense>
      )}
      {showMakeSticker && (
        <Suspense fallback={null}>
          <MakeStickerDialog />
        </Suspense>
      )}
      {showProductionPreview && (
        <Suspense fallback={null}>
          <ProductionPreviewDialog />
        </Suspense>
      )}
      {showGangSheet && (
        <Suspense fallback={null}>
          <GangSheetDialog />
        </Suspense>
      )}
      {showTraceArt && (
        <Suspense fallback={null}>
          <TraceArtDialog />
        </Suspense>
      )}
      {showSurfaceWrap && (
        <Suspense fallback={null}>
          <WrapDialog />
        </Suspense>
      )}
      {showMarginGuides && (
        <Suspense fallback={null}>
          <MarginGuidesDialog />
        </Suspense>
      )}
      {showSeparations && (
        <Suspense fallback={null}>
          <SeparationsDialog />
        </Suspense>
      )}
      {showPreferences && (
        <Suspense fallback={null}>
          <PreferencesDialog />
        </Suspense>
      )}
      {showKeymapEditor && (
        <Suspense fallback={null}>
          <KeymapEditor />
        </Suspense>
      )}
      {recoveryEntry && (
        <Suspense fallback={null}>
          <RecoveryDialog entry={recoveryEntry} onDone={() => setRecoveryEntry(null)} />
        </Suspense>
      )}
      <Suspense fallback={null}>
        <ShortcutsDialog />
      </Suspense>
      <Suspense fallback={useEditor.getState().showHelpCenter ? <Loading overlay label={t('Loading Help Center…')} /> : null}>
        <HelpCenter />
      </Suspense>
      <Onboarding open={showOnboarding} onClose={() => setShowOnboarding(false)} />
      <ToastHost />
      <TooltipHost />
      <ConfirmHost />
      {/* Self-managed visibility (errorLog module flag) so the ErrorBoundary
          fallback, MenuBar and DebugPanel can open it without prop drilling
          through App — same reason ConfirmHost mounts prop-less. */}
      <ErrorLogDialog />
      <OfflineBanner />
      <IsolationBadge />
      <LazyCanvasContextMenu
        onNewDocument={async () => {
          if (await showConfirm({ title: t('New document'), message: t('Clear canvas?'), confirmLabel: t('Clear'), danger: true })) {
            discardSessionAndReload();
          }
        }}
        onOpenFile={() => paletteOpenRef.current?.click()}
        onImportImage={() => paletteImageRef.current?.click()}
        onToggleDebug={() => setShowDebug(v => !v)}
      />
      {showCommandPalette && (
        <Suspense fallback={null}>
          <CommandPalette
            onToggleAI={() => setShowAI(v => !v)}
            onToggleDebug={() => setShowDebug(v => !v)}
            onShowOnboarding={() => setShowOnboarding(true)}
            onNewDocument={async () => {
              if (await showConfirm({ title: t('New document'), message: t('Clear canvas?'), confirmLabel: t('Clear'), danger: true })) {
                discardSessionAndReload();
              }
            }}
            onOpenFile={() => paletteOpenRef.current?.click()}
            onImportImage={() => paletteImageRef.current?.click()}
          />
        </Suspense>
      )}
      <input
        ref={paletteOpenRef}
        type="file"
        accept=".svg,.json,.vstudio.json,.zip"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          const ext = f.name.split('.').pop()?.toLowerCase();
          try {
            if (ext === 'zip') {
              // A print-cut package (印切包) — same importer as drag-drop and
              // the File menu; it places itself and opens the Print dialog.
              await import('./lib/printCutPackageImport').then((m) => m.importPrintCutPackageFiles([f]));
            } else if (ext === 'svg') {
              // Routes through the format registry — same smart-import +
              // warning-toast surface as the File-menu picker and drag-drop.
              await getFormat('svg')?.import?.(f);
            } else if (ext === 'json') {
              // Sniff for a `.vstudio.json` project envelope; fall back to raw
              // Fabric canvas JSON. This lets Cmd+O open both formats without
              // requiring the user to find the dedicated "Open Project…" menu.
              const text = await f.text();
              const parsed = JSON.parse(text);
              if (parsed && parsed.kind === 'anchorworks-project') {
                const { applyProject } = await loadProjectFile();
                await applyProject(parsed);
                // Past-tense + filename to match the other Open/Save toasts
                // (`Opened MyDesign.vstudio.json`). The previous toast echoed
                // the imperative menu label `Open Project…` (with ellipsis),
                // which reads as "still waiting for input" rather than "done".
                toast.success(`${t('Opened')} ${f.name}`);
              } else {
                const c = getCanvas();
                if (c) { await c.loadFromJSON(parsed); c.renderAll(); pushHistory(); }
              }
            }
          } catch (err) {
            toast.error((err as Error).message);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={paletteImageRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.gif"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          // io3 (image import + asset registry) lives in a lazy chunk — the
          // shell's only direct use is this picker, and the module is warmed
          // at mount by CanvasView's drag-drop effect and AssetsPanel's
          // registry refresh, so this dynamic import is a cache hit.
          await import('./lib/io3')
            .then((m) => m.importImageFile(f))
            .catch((err) => console.warn(`image import failed: ${f.name}`, err));
          e.target.value = '';
        }}
      />
    </div>
  );
}
