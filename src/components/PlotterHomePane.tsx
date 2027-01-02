/**
 * The main line of the Send-to-Plotter dialog: connect (the machine bar
 * above), SEE where it will cut, pick a material, start.
 *
 * Before 0.22 the dialog opened on a page of ~40 controls (code views,
 * colour toggles, weed grids, bridges) and the connection lived three tabs
 * away. This pane is what an operator needs for an ordinary job and nothing
 * else; everything that was there still is, one tab to the right. Each
 * control here writes the same PlotterOptions the advanced tabs edit.
 */

import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { FlaskConical, Move, Layers, ChevronRight, Scissors, RotateCcw, LayoutGrid } from 'lucide-react';
import { useT } from '../lib/i18n';
import { usePlotterConnect } from '../lib/plotterConnectSession';
import { fitArray, previewGeometry } from '../lib/cutPreview';
import type { CutRecord } from '../lib/plotterRecords';
import type { PlotterOptions } from '../lib/plotter';
import type { LibraryMaterial } from '../lib/userMaterials';
import type { CutPath } from '../store/editor';
import { PlotterCutRecords } from './PlotterCutRecords';
import { PlotterPlacement } from './PlotterPlacement';
import { PLACEMENT_OPTIONS, ORIGIN_OPTIONS } from './plotterHomeOptions';

export type HomeTab = 'output' | 'cut' | 'calibrate' | 'machine';

interface PlotterHomePaneProps {
  opts: PlotterOptions;
  setOpts: Dispatch<SetStateAction<PlotterOptions>>;
  format: 'gcode' | 'hpgl';
  /** The job's cut paths in document mm (the dialog's `previewPaths`). */
  previewPaths: CutPath[];
  /** Page / material length from the origin line (mm), already resolved. */
  paperHeightMm: number;
  materialWidthMm: number | null;
  docHeightMm: number;
  /** The page's width (mm): the placement picture's right-edge distance. */
  docWidthMm: number;
  /** Job stats the footer and the summary read: path count, cut time. */
  stats: { paths: number; seconds: number; physicsSeconds?: number };
  canSend: boolean;
  busy: boolean;
  showOnCanvas: boolean;
  setShowOnCanvas: (on: boolean) => void;
  onOpenTab: (tab: HomeTab) => void;
  /** Nothing to cut yet → open the Cut Contour dialog in this one's place. */
  onOpenCutContour: () => void;
  onTestCut: () => void;
  /** Move the head / set the origin: the Machine tab's positioning card. */
  onMoveHead: () => void;
  materialLibrary: LibraryMaterial[];
  materialId: string;
  applyMaterial: (id: string) => void;
  /** Cut records (the last sends with their bytes) and what the dialog does with one. */
  recordsVersion: number;
  onRecutRecord: (record: CutRecord) => void;
  onResumeRecord: (record: CutRecord, from: number) => void;
  onDeleteRecord: (id: string) => void;
  onClearRecords: () => void;
}

/** Speed / force chips for a vinyl cutter: the two numbers a shop dials. */
const SPEED_CHIPS = [10, 20, 30, 50];
const FORCE_CHIPS = [40, 60, 80, 120, 170];

export function PlotterHomePane({
  opts, setOpts, format, previewPaths, paperHeightMm, materialWidthMm, docHeightMm, docWidthMm, stats, canSend, busy,
  showOnCanvas, setShowOnCanvas, onOpenTab, onOpenCutContour, onTestCut, onMoveHead, materialLibrary, materialId, applyMaterial,
  recordsVersion, onRecutRecord, onResumeRecord, onDeleteRecord, onClearRecords,
}: PlotterHomePaneProps) {
  const t = useT();
  const conn = usePlotterConnect();
  const unit = opts.unit;
  const placement = opts.placement ?? 'job';
  const copies = Math.max(1, Math.round(opts.copies ?? 1));
  const copyGap = opts.copyGapUnits ?? 5;
  const rows = Math.max(1, Math.round(opts.rows ?? 1));
  const rowGap = opts.rowGapUnits ?? copyGap;
  const hasPaths = previewPaths.length > 0;
  const copyGapMm = unit === 'mm' ? copyGap : copyGap * 25.4;
  const rowGapMm = unit === 'mm' ? rowGap : rowGap * 25.4;
  // What "Fill the material" would set: copies and rows at the generator's
  // own pitch, from the job's far edges to the material's — the same
  // geometry the picture draws, so the number it names is the one cut.
  const farEdges = useMemo(() => previewGeometry({
    paths: previewPaths, originBottomLeft: opts.originBottomLeft, paperHeightMm, mirror: !!opts.mirror, placement, materialWidthMm,
    copies, copyGapMm, rows, rowGapMm,
  }).machineBboxMm, [previewPaths, opts.originBottomLeft, paperHeightMm, opts.mirror, placement, materialWidthMm, copies, copyGapMm, rows, rowGapMm]);
  const fill = farEdges ? fitArray({ x1: farEdges.x1, y1: farEdges.y1 }, copyGapMm, rowGapMm, materialWidthMm, paperHeightMm) : null;
  // Sending is possible from "open" too: the job itself proves the link.
  const linkUp = conn.phase === 'open' || conn.phase === 'verified';
  // Roland / Graphtec dialects carry force and speed in the job header; the
  // bare HP-GL of pen plotters has no such commands, and no Chinese DM/PL
  // board is documented to take them (panel-only).
  const panelOnly = format === 'gcode' || opts.dialect === 'bare' || opts.dialect === 'dmpl';
  const materialLengthInUnit = unit === 'mm' ? paperHeightMm : paperHeightMm / 25.4;
  const chip = (active: boolean) => `rounded border px-2 py-0.5 text-[11px] transition ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:border-accent2/60'}`;

  return (
    <div className="px-4 py-3 text-xs" data-testid="plotter-home">
      <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-x-4 gap-y-3 max-[1000px]:grid-cols-1">
        {/* ---- Left: where it will cut. ---- */}
        <section aria-label={t('Placement')} className="min-w-0">
          <div className="field-label mb-1">{t('Where it will cut')}</div>
          {/* Shorter picture on a narrow window (one column there): the
              settings should still start on the first screen at 960×600. The
              box holds the picture AND the two lines under it — the note and
              what to do on the panel — so they can never slide under the
              buttons below. */}
          <div className="h-[170px] min-[1000px]:h-[290px] rounded border border-border bg-panel px-2 pt-2 pb-1 flex flex-col">
            {hasPaths ? (
              <PlotterPlacement
                className="min-h-0 flex-1"
                paths={previewPaths}
                originBottomLeft={opts.originBottomLeft}
                mirror={!!opts.mirror}
                materialLengthMm={paperHeightMm}
                materialWidthMm={materialWidthMm}
                placement={placement}
                copies={copies}
                copyGapMm={copyGapMm}
                rows={rows}
                rowGapMm={rowGapMm}
                pageWidthMm={docWidthMm}
                pageHeightMm={docHeightMm}
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center" data-testid="plotter-home-empty">
                <Scissors size={20} aria-hidden="true" className="text-[#ff2e9a]" />
                <div className="text-ink">{t('Nothing to cut yet — the design has no cut outline.')}</div>
                <div className="text-muted">{t('Select the artwork and generate an outline; it becomes the line the blade follows.')}</div>
                <button type="button" className="btn-primary py-1! px-2.5! text-xs!" onClick={onOpenCutContour} data-testid="plotter-home-contour">
                  {t('Generate a cut outline…')}
                </button>
              </div>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="btn py-1! px-2! text-xs! flex items-center gap-1"
              onClick={onTestCut}
              disabled={busy}
              title={t('Cut a small pattern on scrap to check the blade pressure before the real job.')}
              data-testid="plotter-home-test-cut"
            >
              <FlaskConical size={12} aria-hidden="true" />{t('Test cut')}
            </button>
            <button
              type="button"
              className="btn py-1! px-2! text-xs! flex items-center gap-1"
              onClick={onMoveHead}
              title={t('Move the carriage with the blade up and set the origin.')}
            >
              <Move size={12} aria-hidden="true" />{t('Move head / set origin')}
            </button>
            <button
              type="button"
              className={`${chip(showOnCanvas)} flex items-center gap-1`}
              aria-pressed={showOnCanvas}
              onClick={() => setShowOnCanvas(!showOnCanvas)}
              title={t('Draw the cut lines, start point and material on the main canvas. Stays on after the dialog closes, so you can see it behind the design.')}
              data-testid="plotter-home-show-on-canvas"
            >
              <Layers size={12} aria-hidden="true" />{t('Show on canvas')}
            </button>
            <div className="flex-1" />
            <span className="text-[11px] text-muted tabular-nums" data-testid="plotter-home-summary">
              {hasPaths
                ? `${stats.paths} ${t('paths')} · ~${Math.round(stats.seconds)} s`
                : t('Nothing to cut yet')}
            </span>
          </div>
        </section>

        {/* ---- Right: the few settings an ordinary job needs. ---- */}
        <section aria-label={t('Cut settings')} className="flex flex-col gap-y-2.5">
          <label className="block">
            <span className="field-label mb-1">{t('Material')}</span>
            <select
              className="input text-xs"
              value={materialId}
              onChange={(e) => applyMaterial(e.target.value)}
              aria-label={t('Material')}
              data-testid="plotter-home-material"
            >
              <option value="">{t('Custom / manual')}</option>
              {materialLibrary.map(m => (
                <option key={m.id} value={m.id}>{t(m.label)}</option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-2 gap-x-2">
            <label className="block">
              <span className="field-label mb-1">{t('Speed (cm/s)')}</span>
              <input
                type="number"
                min={0}
                max={200}
                className="input-num"
                value={opts.graphtecSpeed}
                onChange={(e) => setOpts(o => ({ ...o, graphtecSpeed: Math.max(0, Math.min(200, +e.target.value)) }))}
                aria-label={t('Speed (cm/s)')}
                data-testid="plotter-home-speed"
              />
            </label>
            <label className="block">
              <span className="field-label mb-1">{t('Blade force (gf)')}</span>
              <input
                type="number"
                min={0}
                max={500}
                className="input-num"
                value={opts.graphtecForce}
                onChange={(e) => setOpts(o => ({ ...o, graphtecForce: Math.max(0, Math.min(500, +e.target.value)) }))}
                aria-label={t('Blade force (gf)')}
                data-testid="plotter-home-force"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1 -mt-1">
            <span className="flex flex-wrap gap-0.5" role="group" aria-label={t('Speed presets')}>
              {SPEED_CHIPS.map(v => (
                <button key={v} type="button" className={chip(opts.graphtecSpeed === v)} onClick={() => setOpts(o => ({ ...o, graphtecSpeed: v }))} aria-pressed={opts.graphtecSpeed === v}>{v}</button>
              ))}
            </span>
            <span className="text-muted">·</span>
            <span className="flex flex-wrap gap-0.5" role="group" aria-label={t('Blade force presets')}>
              {FORCE_CHIPS.map(v => (
                <button key={v} type="button" className={chip(opts.graphtecForce === v)} onClick={() => setOpts(o => ({ ...o, graphtecForce: v }))} aria-pressed={opts.graphtecForce === v}>{v}</button>
              ))}
            </span>
          </div>
          <div className="text-[10px] text-muted -mt-1">
            {panelOnly
              ? t('This machine sets speed and force on its own panel — the numbers above only shape the time estimate.')
              : t('0 = leave it to the machine panel.')}
          </div>

          <div>
            <div className="field-label mb-1">{t('Start point')}</div>
            <div className="grid grid-cols-1 gap-1" role="radiogroup" aria-label={t('Start point')}>
              {PLACEMENT_OPTIONS.map(option => {
                const active = placement === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-value={option.value}
                    className={`rounded border px-2 py-1 text-left text-[11px] leading-snug transition ${active ? 'border-accent2 bg-accent2/10 text-ink' : 'border-border text-muted hover:text-ink hover:border-accent2/60'}`}
                    onClick={() => setOpts(o => ({ ...o, placement: option.value }))}
                    title={t(option.title)}
                    data-testid={`plotter-home-placement-${option.value}`}
                  >
                    {t(option.label)}
                  </button>
                );
              })}
            </div>
            {/* Optical registration reads marks where they were printed:
                a job moved onto the blade no longer sits under them. */}
            {opts.arms && placement === 'job' && (
              <div className="text-[10px] text-warning" data-testid="plotter-home-arms-note">
                {t('Registration marks (ARMS) expect the job at its page position.')}{' '}
                <button type="button" className="underline underline-offset-2 hover:text-ink" onClick={() => setOpts(o => ({ ...o, placement: 'page' }))}>
                  {t('Use the page position')}
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="field-label">{t('The head points at the design’s')}</span>
            <span className="flex gap-0.5" role="group" aria-label={t('Origin')}>
              {ORIGIN_OPTIONS.map(option => {
                const active = opts.originBottomLeft === option.bottomLeft;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={chip(active)}
                    aria-pressed={active}
                    onClick={() => setOpts(o => ({ ...o, originBottomLeft: option.bottomLeft }))}
                    title={t(option.title)}
                    data-testid={`plotter-home-origin-${option.value}`}
                  >
                    {t(option.label)}
                  </button>
                );
              })}
            </span>
          </div>

          <div className="grid grid-cols-[auto_1fr_1fr_1fr_1fr] items-end gap-x-2">
            <label className="flex items-center gap-1.5 pb-1 text-ink" title={t('Mirror output horizontally — required for heat-transfer vinyl (HTV).')}>
              <input
                type="checkbox"
                checked={!!opts.mirror}
                onChange={(e) => setOpts(o => ({ ...o, mirror: e.target.checked }))}
                aria-label={t('Mirror (HTV)')}
                data-testid="plotter-home-mirror"
              />
              {t('Mirror (HTV)')}
            </label>
            <label className="block">
              <span className="field-label mb-1">{t('Copies')}</span>
              <input
                type="number"
                min={1}
                max={50}
                className="input-num"
                value={copies}
                onChange={(e) => setOpts(o => ({ ...o, copies: Math.max(1, Math.min(50, Math.round(+e.target.value) || 1)) }))}
                aria-label={t('Copies across, in a row')}
                data-testid="plotter-home-copies"
              />
            </label>
            <label className="block">
              <span className="field-label mb-1" title={`${t('Gap between copies')} (${unit})`}>{t('Gap X')}</span>
              <input
                type="number"
                min={0}
                max={1000}
                step={0.5}
                className="input-num"
                value={copyGap}
                onChange={(e) => setOpts(o => ({ ...o, copyGapUnits: Math.max(0, +e.target.value) }))}
                aria-label={t('Gap between copies')}
                data-testid="plotter-home-gap-x"
              />
            </label>
            <label className="block">
              <span className="field-label mb-1" title={t('Rows of copies')}>{t('Rows')}</span>
              <input
                type="number"
                min={1}
                max={50}
                className="input-num"
                value={rows}
                onChange={(e) => setOpts(o => ({ ...o, rows: Math.max(1, Math.min(50, Math.round(+e.target.value) || 1)) }))}
                aria-label={t('Rows along the feed direction — copies × rows pieces in one job')}
                data-testid="plotter-home-rows"
              />
            </label>
            <label className="block">
              <span className="field-label mb-1" title={`${t('Gap between rows')} (${unit})`}>{t('Gap Y')}</span>
              <input
                type="number"
                min={0}
                max={1000}
                step={0.5}
                className="input-num"
                value={rowGap}
                onChange={(e) => setOpts(o => ({ ...o, rowGapUnits: Math.max(0, +e.target.value) }))}
                aria-label={t('Gap between rows')}
                data-testid="plotter-home-gap-y"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-x-2">
            <label className="block" title={t('Width of the loaded roll or sheet. Known, a job that runs off it is flagged before it is sent. 0 = not told.')}>
              <span className="field-label mb-1">{t('Material width')} ({unit})</span>
              <input
                type="number"
                min={0}
                className="input-num"
                value={opts.materialWidthUnits ?? 0}
                onChange={(e) => setOpts(o => ({ ...o, materialWidthUnits: Math.max(0, +e.target.value) }))}
                aria-label={t('Material width')}
                data-testid="plotter-home-material-width"
              />
            </label>
            <label className="block">
              <span className="field-label mb-1 flex items-center justify-between">
                {t('Material length')} ({unit})
                {opts.paperHeightManual && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-0.5 text-[10px] text-accent2 hover:underline"
                    onClick={() => setOpts(o => ({ ...o, paperHeightManual: false }))}
                    title={t('Follow the document height again ({n} mm).').replace('{n}', String(Math.round(docHeightMm)))}
                  >
                    <RotateCcw size={10} aria-hidden="true" />{t('document')}
                  </button>
                )}
              </span>
              <input
                type="number"
                min={1}
                className="input-num"
                value={Math.round(materialLengthInUnit * 10) / 10}
                onChange={(e) => setOpts(o => ({ ...o, paperHeightUnits: Math.max(1, +e.target.value), paperHeightManual: true }))}
                aria-label={t('Material length')}
                data-testid="plotter-home-material-length"
              />
            </label>
          </div>

          {/* AIDCut's 自动复制: the array a known piece of material takes. */}
          <div className="-mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
            <button
              type="button"
              className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-0.5"
              disabled={!fill || !hasPaths || materialWidthMm === null || (fill.copies === copies && fill.rows === rows)}
              onClick={() => { if (fill) setOpts(o => ({ ...o, copies: fill.copies, rows: fill.rows })); }}
              title={t('Sets copies and rows to what fits the material width and length, at the gaps above.')}
              data-testid="plotter-home-fill"
            >
              <LayoutGrid size={11} aria-hidden="true" />{t('Fill the material')}
            </button>
            <span className="text-muted tabular-nums" data-testid="plotter-home-fill-note">
              {!hasPaths
                ? t('Copies and rows that fit the material, once there is a design.')
                : materialWidthMm === null
                  ? t('Tell the material width first — copies and rows then follow from it and the length.')
                  : fill && t('{c} across × {r} rows = {n} pieces on {w} × {l} mm')
                      .replace('{c}', String(fill.copies)).replace('{r}', String(fill.rows)).replace('{n}', String(fill.copies * fill.rows))
                      .replace('{w}', String(Math.round(materialWidthMm))).replace('{l}', String(Math.round(paperHeightMm)))}
            </span>
          </div>
        </section>
      </div>

      {/* The rest, one click away. */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border pt-2 text-[11px]">
        <span className="text-muted">{t('More')}:</span>
        {([['cut', t('Cut settings')], ['output', t('Job & output')], ['calibrate', t('Calibrate & test')], ['machine', t('Machine & debug')]] as Array<[HomeTab, string]>).map(([tab, label]) => (
          <button key={tab} type="button" className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-0.5" onClick={() => onOpenTab(tab)} data-testid={`plotter-home-open-${tab}`}>
            {label}<ChevronRight size={11} aria-hidden="true" />
          </button>
        ))}
        {!canSend && <span className="text-warning">{t('Direct USB sending needs the desktop app or Chrome/Edge — Save File works everywhere.')}</span>}
        {canSend && !linkUp && <span className="text-muted">· {t('Connect the cutter above — Start cut will also connect by itself.')}</span>}
      </div>
      {/* The last sends with their bytes: cut one again, resume one that
          stopped. Collapsed — an ordinary job never opens it. */}
      <div className="mt-1.5">
        <PlotterCutRecords
          version={recordsVersion}
          busy={busy}
          onRecut={onRecutRecord}
          onResume={onResumeRecord}
          onDelete={onDeleteRecord}
          onClear={onClearRecords}
        />
      </div>
    </div>
  );
}
