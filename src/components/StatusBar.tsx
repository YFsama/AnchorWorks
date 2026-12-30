import { lazy, Suspense, useEffect, useState } from 'react';
import { MousePointer2, Move, Hash, Magnet, Crosshair, Target, Maximize2, ChevronLeft, ChevronRight, ChevronUp, Scissors, Usb, Printer } from 'lucide-react';
import { useEditor } from '../store/editor';
import { useT } from '../lib/i18n';
import { zoomToArtboard, zoomToPercent } from '../lib/canvasEngine';
import { getTool } from '../lib/tools/types';
import { toast } from '../lib/toast';
import { makeRovingKeys, type RovingEvent } from './ui/useRovingActions';

// The plotter chip is always-visible chrome, but its code isn't free: it
// drags the whole plotter toolchain (plotterLink, plotterDiag,
// plotterRecords, hpglDebug) with it. Keep that ~90 kB out of the entry
// chunk by lazy-loading it behind a same-shape skeleton (see
// PlotterChipSkeleton + plotterMounted below — same delay-mount pattern as
// LayersPanel in App.tsx). The 250 ms mount timer doubles as the idle-warm:
// the import fires then, so the chip is live a beat after first paint and
// the link.subscribe stream starts as early as it usefully can.
const PlotterStatusChip = lazy(() => import('./PlotterStatusChip').then(m => ({ default: m.PlotterStatusChip })));
// The printer chip (ink levels, errors, quick fixes) rides the same
// delay-mount + skeleton pattern: it pulls the status monitor, the error
// knowledge base and the Epson protocol layer with it.
const PrinterStatusChip = lazy(() => import('./PrinterStatusChip').then(m => ({ default: m.PrinterStatusChip })));

export function StatusBar() {
  const t = useT();
  const tool = useEditor(s => s.tool);
  const cursorX = useEditor(s => s.cursorX);
  const cursorY = useEditor(s => s.cursorY);
  const zoom = useEditor(s => s.zoom);
  const objectCount = useEditor(s => s.objectCount);
  const selectionIds = useEditor(s => s.selectionIds);
  const summary = useEditor(s => s.selectionSummary);
  const dimUnit = useEditor(s => s.dimUnit);
  const gridVisible = useEditor(s => s.gridVisible);
  const snapEnabled = useEditor(s => s.snapEnabled);
  const smartGuides = useEditor(s => s.smartGuidesEnabled);
  const anchorSnap = useEditor(s => s.anchorSnapEnabled);
  const artboards = useEditor(s => s.artboards);
  const cutPathCount = useEditor(s => s.cutPaths.length);
  const setModal = useEditor(s => s.setModal);
  const clearCutPaths = useEditor(s => s.clearCutPaths);
  const setGridVisible = useEditor(s => s.setGridVisible);
  const setSnapEnabled = useEditor(s => s.setSnapEnabled);
  const setSmartGuidesEnabled = useEditor(s => s.setSmartGuidesEnabled);
  const setAnchorSnapEnabled = useEditor(s => s.setAnchorSnapEnabled);
  // Index of the artboard the user is "on". Independent of any store flag —
  // tracks the cycle of the prev/next buttons. Stays stable across re-renders
  // unless the artboards list itself changes length.
  const [activeIdx, setActiveIdxLocal] = useState(0);
  // PlotterStatusChip mounts one beat after the bar itself (250 ms — the
  // RecoveryDialog cadence) so the plotter chunk streams in behind the
  // skeleton instead of blocking the status bar's first paint. Self-contained
  // timer: cleared on unmount, no App-level coordination.
  const [plotterMounted, setPlotterMounted] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setPlotterMounted(true), 250);
    return () => window.clearTimeout(id);
  }, []);
  const visibleIdx = artboards.length === 0 ? 0 : Math.min(activeIdx, artboards.length - 1);
  const focusArtboard = (idx: number) => {
    if (artboards.length === 0) return;
    const next = ((idx % artboards.length) + artboards.length) % artboards.length;
    setActiveIdxLocal(next);
    const a = artboards[next];
    zoomToArtboard({ x: a.x, y: a.y, width: a.width, height: a.height });
  };

  // Status-action roving — HEAD semantics (verified against git HEAD):
  // ArrowLeft/Right/Home/End over the [data-status-action] buttons inside
  // the listening container (disabled ones skipped), arrows WRAP, Home/End
  // jump absolutely, focus moves synchronously, and no key outside the
  // roving set is prevented. makeRovingKeys covers all of that; the wrapper
  // keeps HEAD's defaultPrevented guard because the artboard-nav span and
  // the toolbar div BOTH listen for the same bubbled keydown — without the
  // guard the outer pass would move focus a second time. The bar has no
  // review announcer, so the kit's required setReview publisher is a no-op
  // (the PropertiesPanel no-review precedent); guardEmpty is likewise
  // carried for parity with HEAD's empty-collection bail (unreachable in
  // practice — both containers always render enabled action buttons).
  const statusActionKeys = makeRovingKeys({
    selector: '[data-status-action]',
    wrap: true,
    skipDisabled: true,
    guardEmpty: true,
    setReview: () => {},
  });
  const handleStatusActionKeys = (event: RovingEvent) => {
    if (event.defaultPrevented) return;
    statusActionKeys(event);
  };

  // Tool label + icon flow from the registry descriptor (registerTools.ts)
  // so adding a new tool doesn't require updating a parallel map here. Falls
  // through to the raw id + the default mouse-pointer icon when a tool isn't
  // registered — should never happen but keeps the status bar legible.
  const toolHandler = getTool(tool);
  const toolLabel = t(toolHandler?.label ?? tool);
  const ToolIcon = toolHandler?.icon ?? MousePointer2;

  // Selection dimensions follow the inspector's mm/px unit (shared store flag).
  const dim = (px: number) => (dimUnit === 'mm' ? Math.round((px / 3.7795) * 100) / 100 : px);

  const handleCutPathStatusClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.metaKey) {
      clearCutPaths();
      toast.success(t('Cut paths cleared'), { title: t('Cut prep') });
      return;
    }
    setModal(event.shiftKey || event.altKey ? 'showCutContour' : 'showPlotter', true);
  };

  return (
    // The status bar is a landmark (`contentinfo`-like) — labelled but NOT a
    // live region. With role="status" the whole bar would default to
    // aria-live="polite", and the cursor X/Y span re-renders on every mouse
    // move, which screen readers would announce continuously and drown
    // everything else out. Each child below carries its own role="status"
    // only on values that change meaningfully (zoom, object count, selection).
    // The cursor coords are aria-hidden — sighted users see them update live
    // but screen readers don't get a chatter stream.
    <div
      className="statusbar h-7 flex items-center px-3 gap-3 text-[10px] text-muted select-none"
      role="group"
      aria-label={t('Editor status')}
    >
      <span className="flex items-center gap-1 text-ink" aria-label={`${t('Active tool')}: ${toolLabel}`}>
        <ToolIcon size={11} aria-hidden="true" />
        <span>{toolLabel}</span>
      </span>
      <Sep />
      <span className="flex items-center gap-1 tabular-nums" aria-hidden="true">
        <Move size={11} aria-hidden="true" />
        X <span className="text-ink">{dim(cursorX)}</span>
        <span className="ml-1">Y</span> <span className="text-ink">{dim(cursorY)}</span>
        <span className="ml-0.5">{dimUnit}</span>
      </span>
      <Sep />
      <ZoomField zoom={zoom} label={t('Zoom')} />
      <Sep />
      {/* role="status" (implicit polite live region) per the comment above —
          the counts are the values screen readers should hear change. The
          zoom chip stays a plain button: it's interactive, so a live-region
          role would mask its button semantics; its label already carries
          the current percentage. */}
      <span className="tabular-nums" role="status" aria-label={`${t('Objects')} ${objectCount}`}>{t('Objects')} <span className="text-ink">{objectCount}</span></span>
      <Sep />
      <span className="tabular-nums" role="status" aria-label={`${t('Selected')} ${selectionIds.length}`}>{t('Selected')} <span className="text-ink">{selectionIds.length}</span></span>
      {summary && selectionIds.length === 1 && (
        <>
          <Sep />
          <span className="flex items-center gap-1 tabular-nums" aria-label={`${t('Width')} ${dim(summary.width)} ${dimUnit}, ${t('Height')} ${dim(summary.height)} ${dimUnit}${summary.angle !== 0 ? `, ${t('Angle')} ${summary.angle}°` : ''}`} title={`${dim(summary.width)} × ${dim(summary.height)} ${dimUnit} @ ${dim(summary.left)}, ${dim(summary.top)}`}>
            <Maximize2 size={11} aria-hidden="true" />
            <span className="text-ink">{dim(summary.width)}</span>
            <span className="text-muted" aria-hidden="true">×</span>
            <span className="text-ink">{dim(summary.height)}</span>
            <span className="text-muted ml-1" aria-hidden="true">{dimUnit}</span>
            {summary.angle !== 0 && (
              <>
                <span className="text-muted ml-2" aria-hidden="true">∠</span>
                <span className="text-ink" aria-hidden="true">{summary.angle}°</span>
              </>
            )}
          </span>
        </>
      )}

      <div
        className="ml-auto flex items-center gap-3"
        role="toolbar"
        aria-label={t('Status actions')}
        title={t('Use arrow keys to review status actions')}
        onKeyDown={handleStatusActionKeys}
      >
        {artboards.length > 1 && (
          <span
            className="flex items-center gap-0.5 px-1 rounded bg-panel2 border border-border"
            role="navigation"
            aria-label={t('Artboard navigation')}
            title={t('Use arrow keys to review status actions')}
            onKeyDown={handleStatusActionKeys}
          >
            <button
              type="button"
              data-status-action
              onClick={() => focusArtboard(visibleIdx - 1)}
              className="p-1 rounded text-muted hover:text-ink hover:bg-panel3 transition-colors"
              aria-label={t('Previous artboard')}
              title={t('Previous artboard')}
            >
              <ChevronLeft size={11} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-status-action
              onClick={() => focusArtboard(visibleIdx)}
              className="px-1 rounded text-[10px] tabular-nums text-ink hover:bg-panel3 transition-colors"
              title={artboards[visibleIdx]?.name ?? ''}
              aria-label={`${artboards[visibleIdx]?.name ?? ''} (${visibleIdx + 1} ${t('of')} ${artboards.length})`}
            >
              {visibleIdx + 1}/{artboards.length}
            </button>
            <button
              type="button"
              data-status-action
              onClick={() => focusArtboard(visibleIdx + 1)}
              className="p-1 rounded text-muted hover:text-ink hover:bg-panel3 transition-colors"
              aria-label={t('Next artboard')}
              title={t('Next artboard')}
            >
              <ChevronRight size={11} aria-hidden="true" />
            </button>
          </span>
        )}
        {cutPathCount > 0 && (
          <button
            type="button"
            data-status-action
            onClick={handleCutPathStatusClick}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] hover:bg-panel2 transition-colors"
            style={{ color: '#ff2e9a' }}
            title={t('Open Send to Plotter (Shift-click: Cut Contour, Ctrl-click: Clear cut paths)')}
            aria-label={`${cutPathCount} ${t('cut paths')} — ${t('Open Send to Plotter')}. ${t('Ctrl-click: Clear cut paths')}`}
          >
            <Scissors size={11} aria-hidden="true" />
            <span className="tabular-nums">{cutPathCount}</span>
          </button>
        )}
        {plotterMounted ? (
          <Suspense fallback={<PlotterChipSkeleton />}>
            <PlotterStatusChip />
          </Suspense>
        ) : (
          <PlotterChipSkeleton />
        )}
        {plotterMounted ? (
          <Suspense fallback={<PrinterChipSkeleton />}>
            <PrinterStatusChip />
          </Suspense>
        ) : (
          <PrinterChipSkeleton />
        )}
        <Badge active={gridVisible} icon={<Hash size={11} aria-hidden="true" />} label={t('GRID')} onToggle={() => setGridVisible(!gridVisible)} />
        <Badge active={snapEnabled} icon={<Magnet size={11} aria-hidden="true" />} label={t('SNAP')} onToggle={() => setSnapEnabled(!snapEnabled)} />
        <Badge active={smartGuides} icon={<Crosshair size={11} aria-hidden="true" />} label={t('GUIDES')} onToggle={() => setSmartGuidesEnabled(!smartGuides)} />
        <Badge active={anchorSnap} icon={<Target size={11} aria-hidden="true" />} label={t('ANCHOR')} onToggle={() => setAnchorSnapEnabled(!anchorSnap)} />
        <Sep />
        {/* Always-visible build version — opens the Help Center (About is a
            MenuBar-local dialog, not in the editor's modal store, so the
            version chip routes to the Help Center instead). */}
        <button
          type="button"
          data-status-action
          onClick={() => useEditor.getState().setModal('showHelpCenter', true)}
          className="tabular-nums text-muted hover:text-ink transition-colors"
          title={`Anchorworks v${__APP_VERSION__}`}
          aria-label={`Anchorworks ${t('Version')} v${__APP_VERSION__}`}
        >
          v{__APP_VERSION__}
        </button>
      </div>
    </div>
  );
}

function Sep() { return <span className="statusbar-sep" aria-hidden="true" />; }

/** Skeleton for the delay-mounted PlotterStatusChip — mirrors the real
 *  chip's idle shape exactly (same wrapper, flex/padding/gap classes, dot +
 *  USB glyph + label + chevron, all muted) so the swap at mount reads as a
 *  recolour, not a layout shift. Decorative only: aria-hidden and a plain
 *  span — no button semantics, no data-status-action, so it never joins the
 *  toolbar's arrow-key roving focus while the chunk streams in. */
function PlotterChipSkeleton() {
  const t = useT();
  return (
    <span className="relative" aria-hidden="true">
      <span className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] tabular-nums">
        <span className="inline-block h-2 w-2 rounded-full bg-muted" />
        <Usb size={11} aria-hidden="true" className="text-muted" />
        <span className="text-muted">{t('Plotter')}</span>
        <ChevronUp size={10} aria-hidden="true" className="text-muted" />
      </span>
    </span>
  );
}

/** Skeleton for the delay-mounted PrinterStatusChip — same idea as
 *  PlotterChipSkeleton: the real chip's idle shape (dot + printer glyph +
 *  label + chevron, all muted), decorative only so it never joins the
 *  toolbar's arrow-key roving focus while the chunk streams in. */
function PrinterChipSkeleton() {
  const t = useT();
  return (
    <span className="relative" aria-hidden="true">
      <span className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] tabular-nums">
        <span className="inline-block h-2 w-2 rounded-full bg-muted" />
        <Printer size={11} aria-hidden="true" className="text-muted" />
        <span className="text-muted">{t('Printer')}</span>
        <ChevronUp size={10} aria-hidden="true" className="text-muted" />
      </span>
    </span>
  );
}

/** Click-to-edit zoom percentage — type a number + Enter to jump to that zoom
 *  (Illustrator / SignMaster status-bar zoom field), centred on the viewport. */
function ZoomField({ zoom, label }: { zoom: number; label: string }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const pct = Math.round(zoom * 100);

  const commit = () => {
    const v = parseFloat(draft);
    if (Number.isFinite(v) && v > 0) zoomToPercent(v);
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        type="text"
        inputMode="numeric"
        autoFocus
        defaultValue={String(pct)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => { setDraft(String(pct)); e.target.select(); }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          else if (e.key === 'Escape') { e.preventDefault(); setEditing(false); }
        }}
        className="w-12 px-1 text-[10px] tabular-nums text-ink bg-panel2 border border-accent rounded outline-hidden"
        aria-label={t('Set zoom percentage')}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="tabular-nums hover:text-ink transition-colors"
      title={t('Set zoom percentage')}
      // Distinct from MenuBar's ZoomChip ("Zoom 97%") — two controls
      // announcing the identical name is its own a11y problem, so this one
      // leads with its action. The visible "Zoom" label stays untouched.
      aria-label={`${t('Set zoom percentage')} — ${label} ${pct}%`}
    >
      {label} <span className="text-ink">{pct}%</span>
    </button>
  );
}

function Badge({ active, icon, label, onToggle }: { active: boolean; icon: React.ReactNode; label: string; onToggle?: () => void }) {
  const t = useT();
  // axe color-contrast: bare `text-accent2` (#5ac8d8) on the panel surface
  // falls to ~1.8:1 in light theme, and `text-muted opacity-60` lands at
  // ~2.4:1. Use `badge-active` / `badge-inactive` so we can drive the colour
  // via index.css (which already knows the active theme).
  const state = t(active ? 'on' : 'off');
  const className = `flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors ${active ? 'badge-active' : 'badge-inactive'}`;
  if (onToggle) {
    return (
      <button
        type="button"
        data-status-action
        onClick={onToggle}
        className={`${className} hover:bg-panel2`}
        title={`${label} ${state} — ${t('Toggle')}`}
        aria-label={`${label} ${state}`}
        aria-pressed={active}
      >
        {icon}
        {label}
      </button>
    );
  }
  return (
    <span
      className={className}
      title={`${label} ${state}`}
      role="status"
      aria-label={`${label} ${state}`}
    >
      {icon}
      {label}
    </span>
  );
}
