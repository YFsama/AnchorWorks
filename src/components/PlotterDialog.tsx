import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { X, Download, Loader2, Scissors, Crosshair, Code2, Eye, Image as ImageIcon, Usb, HardDriveDownload, FlipHorizontal2, Route, SquareDashed, Clock, Ruler, FlaskConical, Search, Play, FolderOpen, ChevronDown, Layers, Network, Save, Trash2, Upload, ScanSearch, Zap, SlidersHorizontal, RotateCcw } from 'lucide-react';
import { useEditor, type CutPath } from '../store/editor';
import { buildForceTest, buildPlotterOutput, buildTestCut, defaultPlotterOptions, HPGL_DIALECT_LABEL, listSerialPorts, placeJob, replicateJob, loadPlotterPrefs, savePlotterPrefs, svgToPolylines, applyDriftToPolylines, type HpglDialect, type NativeSerialPort, type PlotterOptions } from '../lib/plotter';
import { driftPreviewAt } from '../lib/cutDrift';
import { addUserMaterial, allMaterials, deleteUserMaterial, exportUserMaterialsJson, importUserMaterialsJson, loadUserMaterials, saveUserMaterials, type UserMaterial } from '../lib/userMaterials';
import { recordLibError } from '../lib/errorLog';
import { getSharedPlotterLink, toLinkOpenError, type FlowControl } from '../lib/plotterLink';
import { connectDataLink, dataLinkHandshake, validateJobName, type DataLinkHandle } from '../lib/dataLink';
import { buildAbortSnippet, buildCornerTour, buildLaserTest, lintJob, simulateMachineCode, sniffFormat, type LintResult, type MachineRun } from '../lib/hpglDebug';
import { snippetLang } from '../lib/dmpl';
import { runAutoSetup, type AutoSetupResult } from '../lib/plotterAutoSetup';
import { MACHINE_PROFILES, getMachineProfile, profileConnectInit, profileForceSpeed } from '../lib/machineProfiles';
import {
  addCutRecord, addJobLog, clearCutRecords, currentDocumentName, deleteCutRecord, listCutRecords, updateCutRecord,
  type CutLang, type CutRecord, type MachineDraft, type MachineRecord,
} from '../lib/plotterRecords';
import { estimateEtaSeconds, estimateTransferSeconds } from '../lib/plotterDiag';
import { addPlotterBridges, addPlotterRegistrationMarks, addPlotterWeedBorder, clearPlotterBridges, clearPlotterRegistrationMarks, clearPlotterWeedBorders } from '../lib/cutPrepActions';
import type { RegMarkStyle } from '../lib/cutContour';
import { optimizeOrder, cutStats, estimateSeconds, estimateJobSeconds, formatDuration, applyOvercut, applyBladeOffset, type PolyLite } from '../lib/cutOptimize';
import { weedCheck, WEED_PROFILES, type WeedIssueKind, type WeedProfileId, type WeedReport } from '../lib/weedCheck';
import { buildVinylLayers, type VinylLayer } from '../lib/layerJobs';
import { applyLayerTrap } from '../lib/layerTrap';
import { cutPathsToDxf } from '../lib/io2';
import { showConfirm } from '../lib/confirm';
import { getCanvas } from '../lib/canvasEngine';
import { download, exportSVG } from '../lib/io';
import { isTauri } from '../lib/runtime';
import { t as tStatic, tf, useT } from '../lib/i18n';
import { buildPrintCutSheet, paperHeightForMarkRect, placementOf, type PrintCutSheet } from '../lib/printCutHandoff';
import { getPrintJob, latestPrintJob, pendingCutJobs, updatePrintJob } from '../lib/printJobs';
import { toast } from '../lib/toast';
import { useEscapeClose } from '../lib/hooks/useEscapeClose';
import { useFocusRestore } from '../lib/hooks/useFocusRestore';
import { CutPreview } from './CutPreview';
import { PlotterConsole } from './PlotterConsole';
import { AnnotatedCode, MachineSim } from './PlotterCodeViews';
import { computeCanvasCutPreview, cutPathBBox, isCanvasPreviewWanted, paperHeightToMm, previewGeometry, setCanvasPreviewWanted, toCanvasCutPreview } from '../lib/cutPreview';
import { DryRunUnsafeError, buildDryRun } from '../lib/plotterCalibration';
import { PlotterCalibration } from './PlotterCalibration';
import { PlotterJobProgress } from './PlotterStatusChip';
import { plotterJobMonitor, usePlotterJob } from '../lib/plotterJobMonitor';
import { getLastJob, rememberJob, type LastPlotterJob } from '../lib/plotterLastJob';
import { pathOffsets, resumeFromPath } from '../lib/plotterResume';
import { connectCutter, disconnectCutter, reconnectAtBaud, usePlotterConnect } from '../lib/plotterConnectSession';
import { chooseConnectPort, defaultBaudFor, initialBaud, suggestProfileForPort } from '../lib/plotterConnect';
import { loadLastLink } from '../lib/plotterScan';
import { describeLinkGate, type PlotterLinkGate } from '../lib/plotterGate';
import { PlotterLinkStrip } from './PlotterLinkStrip';
import { PlotterHomePane } from './PlotterHomePane';
import { ORIGIN_OPTIONS } from './plotterHomeOptions';

const OVERCUT_PRESETS_MM = [0, 0.1, 0.2, 0.3, 0.5, 1];
const BLADE_OFFSET_PRESETS_MM = [0, 0.25, 0.5];
/** Default ARMS block (open-graphtec-server defaults): 20 mm arms, type-2
 *  square marks, expecting a 200 × 150 mm mark rectangle until Auto-filled. */
const DEFAULT_ARMS: NonNullable<PlotterOptions['arms']> = { armMm: 20, type: 2, rectW: 200, rectH: 150 };
const FEED_RATE_PRESETS = [200, 400, 800, 1200];
const TRAVEL_RATE_PRESETS = [800, 1200, 2000, 3000];
const CURVE_TOLERANCE_PRESETS_PX = [0.25, 0.5, 1, 2];
const OUTPUT_FORMAT_OPTIONS = [
  { value: 'hpgl', label: 'HP-GL / PLT (vinyl cutter)' },
  { value: 'gcode', label: 'G-code (CNC / pen plotter)' },
] as const;
const OUTPUT_UNIT_OPTIONS = [
  { value: 'mm', label: 'mm', pxPerUnit: 3.7795 },
  { value: 'in', label: 'inches', pxPerUnit: 96 },
] as const;
const HPGL_DIALECT_OPTIONS: Array<{ value: HpglDialect; label: string }> = [
  { value: 'bare', label: 'Bare HP-GL (generic)' },
  { value: 'roland-camm', label: 'Roland CAMM (TB / CT / !PG)' },
  { value: 'graphtec-fc', label: 'Graphtec FC (FS / VS)' },
  { value: 'dmpl', label: 'DM-PL (Refine RH360 / Vevor KH-870)' },
];
const BRIDGE_PRESETS = [
  { value: 'none', label: 'None', count: 0, gap: 1 },
  { value: 'light', label: 'Light', count: 2, gap: 0.6 },
  { value: 'standard', label: 'Standard', count: 4, gap: 1 },
  { value: 'heavy', label: 'Heavy', count: 6, gap: 1.5 },
] as const;
const WEED_GRID_PRESETS = [
  { value: 'none', label: 'None', rows: 0, cols: 0 },
  { value: 'rows', label: 'Weed rows', rows: 2, cols: 0 },
  { value: 'columns', label: 'Weed columns', rows: 0, cols: 2 },
  { value: '2x2', label: '2×2', rows: 2, cols: 2 },
  { value: '3x2', label: '3×2', rows: 3, cols: 2 },
] as const;
/** Material weeding profiles for the Weed check panel (weedCheck.ts) — the
 *  four WEED_PROFILES ids with their operator-facing labels. */
const WEED_PROFILE_OPTIONS: Array<{ value: WeedProfileId; label: string }> = [
  { value: 'vinyl', label: 'Vinyl' },
  { value: 'htv', label: 'HTV' },
  { value: 'glitter-htv', label: 'Glitter HTV' },
  { value: 'sticker-paper', label: 'Sticker paper' },
];
/** Weed issue kinds → display labels (t()'d at render). */
const WEED_ISSUE_LABELS: Record<WeedIssueKind, string> = {
  'thin-feature': 'Thin feature',
  'narrow-gap': 'Narrow gap',
  'small-island': 'Small island',
};
const CUT_STRATEGY_OPTIONS = [
  { key: 'mirror', label: 'Mirror (HTV)', title: 'Mirror output horizontally — required for heat-transfer vinyl (HTV).', icon: FlipHorizontal2 },
  { key: 'optimize', label: 'Optimize order', title: 'Reorder paths to minimise wasted travel between cuts.', icon: Route },
  { key: 'reverse', label: 'Reverse direction', title: 'Reverse the blade-travel direction of every path.', icon: FlipHorizontal2 },
  { key: 'insideFirst', label: 'Inner contours first', title: 'Cut contours nested inside others before the outer ones (print-and-cut).', icon: Scissors },
] as const;
const PREVIEW_MODES = ['outline', 'code'] as const;
type PreviewMode = typeof PREVIEW_MODES[number];
/** Dialog sections. Array order is display order AND the tablist's arrow-key
 *  roaming order. Since 0.22 the first tab is the operator's main line —
 *  Cut (connect → see where it cuts → start) — and the former four pages
 *  follow as the advanced surfaces: Output (job and preview), Cut settings,
 *  Calibrate & test, Machine (connection / positioning / setup /
 *  diagnostics). Ids (`plotter-tab-<id>`) are stable hooks for tests and
 *  helpers; one pane mounts at a time. */
const PLOTTER_TABS = ['home', 'output', 'cut', 'calibrate', 'machine'] as const;
type PlotterTab = typeof PLOTTER_TABS[number];
/** The newest whole job kept as a cut record, as "Cut again" wants it — the
 *  dialog's fallback when this session has sent nothing yet. Test cuts are
 *  not: the button is for the design. */
function lastJobFromRecords(): LastPlotterJob | null {
  const rec = listCutRecords().find(r => r.kind === 'job' && r.payload !== '');
  return rec
    ? { payload: rec.payload, lang: rec.lang, name: rec.name, shape: { copies: rec.copies, rows: rec.rows, widthMm: rec.widthMm, heightMm: rec.heightMm } }
    : null;
}

/** What a send is beyond its bytes: the language a re-sent record is written
 *  in (the abort snippet follows it), the name and shape its cut record
 *  lists, and — for a resumed send — the whole job "Cut again" re-sends. */
type StreamMeta = {
  lang?: CutLang;
  name?: string;
  copies?: number;
  rows?: number;
  widthMm?: number;
  heightMm?: number;
  again?: LastPlotterJob;
};
/** The tab every open lands on, connected or not: the main line. */
const LANDING_TAB: PlotterTab = 'home';
/** Code-tab sub-views: raw text / per-statement explanation / animated
 *  replay of the machine code itself (see PlotterCodeViews.tsx). */
const CODE_VIEW_OPTIONS = [
  { value: 'raw', label: 'Raw', title: 'The raw machine text exactly as it ships.' },
  { value: 'annotated', label: 'Annotated', title: 'Every statement explained: position, pen state, distances.' },
  { value: 'sim', label: 'Replay', title: 'Animated replay of the parsed machine code — cut vs travel, with a scrubbable playhead.' },
] as const;
type CodeViewMode = typeof CODE_VIEW_OPTIONS[number]['value'];
/** Shared empty run so the annotated/sim views can render before code exists. */
const EMPTY_RUN: MachineRun = { steps: [], cuts: [], travels: [], segs: [], bbox: null, cutLen: 0, travelLen: 0, penDownMoves: 0 };

/** Timestamp helper kept at module scope — the React compiler purity rule
 *  flags direct `nowMs()` calls inside component-scope functions. */
const nowMs = (): number => Date.now();

/* ---- Connect-on-demand guard ----
 * One place decides whether the cutter link is up and, when it is not, what
 * the operator sees (plotterGate.ts, shared with the status-bar chip). Every
 * send (job, test cut, force / corner / laser test, per-layer job) funnels
 * through the dialog's streamJob → ensureLink, so no button carries its own
 * "is it connected?" branch. */

export function PlotterDialog() {
  const t = useT();
  const open = useEditor(s => s.showPlotter);
  const close = useCallback(() => useEditor.getState().setModal('showPlotter', false), []);
  // Machine settings hydrate from localStorage (see savePlotterPrefs) so a
  // dialled-in cutter setup survives dialog reopens and app restarts.
  const savedPrefs = useMemo(() => loadPlotterPrefs(), []);
  // Print → cut hand-off (printCutHandoff): a printed sheet's cut paths,
  // re-based on the registration marks the printer drew, stand in for the
  // canvas's while one is loaded. The Print dialog / the print queue ask
  // for a sheet by id right before this dialog opens; the request is
  // consumed once on mount and nothing below ever touches the store's own
  // cut paths — detaching simply goes back to them.
  const initialSheet = useMemo(() => loadPrintSheet(useEditor.getState().plotterPrintJobId), []);
  const [opts, setOpts] = useState<PlotterOptions>(() => withPrintSheet(savedPrefs.opts ?? defaultPlotterOptions, initialSheet?.sheet));
  const [format, setFormat] = useState<'gcode' | 'hpgl'>(savedPrefs.format ?? 'hpgl');
  const [code, setCode] = useState('');
  // Filename when the code tab shows a loaded third-party file ('' = generated).
  const [codeSource, setCodeSource] = useState('');
  // Preflight dry-run result for the Code tab (see lintJob in hpglDebug).
  const [lint, setLint] = useState<LintResult | null>(null);
  // Code-tab sub-view: raw text / annotated statements / animated replay.
  const [codeView, setCodeView] = useState<CodeViewMode>('raw');
  const [busy, setBusy] = useState(false);
  // The last job that went out (this session) — what "Cut again" re-sends.
  // Remembered outside the component (plotterLastJob): the dialog unmounts
  // when it closes, and the spoiled sheet is noticed with it closed.
  // This session's last job, else the newest cut record kept from an earlier
  // one — "Cut again" needs no open document.
  const [lastJob, setLastJob] = useState<LastPlotterJob | null>(() => getLastJob() ?? lastJobFromRecords());
  const [recordsVersion, setRecordsVersion] = useState(0);
  // Only to know whether the job card is already offering "Cut again" (its
  // `done` phase), so the footer does not say it twice.
  const jobPhase = usePlotterJob().phase;
  // Shared persistent serial link — kept open across dialog reopens so the
  // console log, connection, and jog state survive a close/reopen cycle.
  const link = getSharedPlotterLink();
  // Baud: a rate the operator picked is kept; one an older build saved as
  // its blanket default (115200) is not — see initialBaud. Follows the
  // format / profile until the operator sets it themselves.
  const [baud, setBaudState] = useState(() => initialBaud(savedPrefs.baud, { format: savedPrefs.format ?? 'hpgl', profileId: savedPrefs.profileId, manual: savedPrefs.baudManual }));
  const [baudManual, setBaudManual] = useState(!!savedPrefs.baudManual);
  const [flow, setFlow] = useState<FlowControl>(savedPrefs.flowControl ?? 'none');
  // Reconnect to the last machine when the dialog opens (default on).
  const [autoConnect, setAutoConnect] = useState(savedPrefs.autoConnect !== false);
  // Slow, compatible sending (default off) — for boards whose buffer overflows at wire rate.
  const [slowLink, setSlowLink] = useState(savedPrefs.slowLink === true);
  useEffect(() => {
    getSharedPlotterLink().slow = slowLink;
  }, [slowLink]);
  const connectState = usePlotterConnect();
  const [jobProgress, setJobProgress] = useState<{ sent: number; total: number; eta: number | null } | null>(null);
  // True while the operator paused the running job stream (see togglePauseJob).
  const [jobPaused, setJobPaused] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  /** The cut record of the send the job card describes — its resume control
   *  continues THAT payload, whatever the design has done since. */
  const lastRecordRef = useRef<CutRecord | null>(null);
  const [, linkTick] = useReducer((x: number) => x + 1, 0);
  // Preview mode: 'outline' = graphical SVG of the cut geometry (default —
  // it's what a cutter operator actually wants to verify), 'code' = the
  // raw G-code / HP-GL text for the machine.
  const [previewMode, setPreviewMode] = useState<PreviewMode>('outline');
  // Active dialog section — see PLOTTER_TABS / LANDING_TAB. Decided when the
  // dialog opens: by the initializer below under today's conditional mount,
  // and by the open-transition reconciliation further down otherwise.
  const [tab, setTab] = useState<PlotterTab>(LANDING_TAB);
  const [showPrint, setShowPrint] = useState(true);
  const [showOrder, setShowOrder] = useState(false);
  // Animated cut simulation replaying the optimized job order.
  const [simulate, setSimulate] = useState(false);
  // Preview annotations: START marker on the first blade touch-down and a
  // W×H dimension frame around the job (see CutPreview).
  const [showStart, setShowStart] = useState(false);
  const [showDims, setShowDims] = useState(false);
  // "Show on canvas": mirror the cut preview onto the main canvas (store
  // canvasCutPreview, drawn by CutPathLayer). Unlike before 0.22 it stays
  // after the dialog closes — the modal covers the canvas while it is open —
  // and is cleared only when the switch goes off (here or on the canvas's
  // own badge). The switch is cutPreview.ts's flag, so both agree.
  const [showOnCanvas, setShowOnCanvasState] = useState(isCanvasPreviewWanted);
  const setShowOnCanvas = (on: boolean) => {
    setCanvasPreviewWanted(on);
    setShowOnCanvasState(on);
    if (!on) useEditor.getState().setCanvasCutPreview(null);
  };
  // Registration-mark recipe: shape + arm/shape size in mm (cutContour).
  const [markStyle, setMarkStyle] = useState<RegMarkStyle>('L');
  const [markArm, setMarkArm] = useState(10);
  // How far the marks stand off the artwork (AIDCut's 水平 / 垂直偏移值).
  const [markGapX, setMarkGapX] = useState(0);
  const [markGapY, setMarkGapY] = useState(0);
  // ARMS registration emit toggle. The values live in opts.arms (so they
  // persist with the prefs blob); the toggle gates whether buildOut actually
  // passes the block — only valid with the Graphtec FC dialect (see plotter.ts).
  const [armsEnabled, setArmsEnabled] = useState(() => !!savedPrefs.opts?.arms || !!initialSheet?.sheet.arms);
  const [materialId, setMaterialId] = useState(savedPrefs.materialId ?? '');
  const [materialQuery, setMaterialQuery] = useState('');
  // User material library (userMaterials.ts) — saved cards loaded once per
  // mount and mirrored in state; every mutation round-trips through the lib's
  // own persistence so localStorage stays the source of truth.
  const [userMaterials, setUserMaterials] = useState<UserMaterial[]>(() => loadUserMaterials());
  // Name input for the "Save as material" action (PlotterConsole machine-name pattern).
  const [newMaterialName, setNewMaterialName] = useState('');
  // Cut-by-colour: which source swatches are muted (excluded from this job).
  const [mutedColors, setMutedColors] = useState<Set<string>>(() => new Set());
  // Per-layer mirror overrides (keyed by layer colour). Seeded empty — an
  // untouched layer follows the global opts.mirror; once a row's toggle is
  // clicked its colour sticks to that choice for the session (like
  // mutedColors, intentionally not reset when the layer set changes).
  const [layerMirrorOverrides, setLayerMirrorOverrides] = useState<Record<string, boolean>>({});
  // Trap overlap for the Layers section's "Trap layers" action (mm).
  const [trapMm, setTrapMm] = useState(0.5);
  // Weed grid dividers (0 = border only).
  const [weedRows, setWeedRows] = useState(0);
  const [bridgeCount, setBridgeCount] = useState(4);
  const [bridgeGap, setBridgeGap] = useState(1);
  const [weedCols, setWeedCols] = useState(0);
  const [reviewedFeedPreset, setReviewedFeedPreset] = useState('');
  const [reviewedTravelPreset, setReviewedTravelPreset] = useState('');
  const [reviewedTolerancePreset, setReviewedTolerancePreset] = useState('');
  const [reviewedOvercutPreset, setReviewedOvercutPreset] = useState('');
  const [reviewedBladeOffsetPreset, setReviewedBladeOffsetPreset] = useState('');
  const [reviewedCutStrategy, setReviewedCutStrategy] = useState('');
  const [reviewedPreviewToggle, setReviewedPreviewToggle] = useState('');
  const [reviewedColorAction, setReviewedColorAction] = useState('');
  const [reviewedOutputAction, setReviewedOutputAction] = useState('');
  const [reviewedWeedPreset, setReviewedWeedPreset] = useState('');
  const [reviewedBridgePreset, setReviewedBridgePreset] = useState('');
  const [reviewedPrepAction, setReviewedPrepAction] = useState('');
  const [nativePorts, setNativePorts] = useState<NativeSerialPort[]>([]);
  const [selectedPort, setSelectedPort] = useState(savedPrefs.lastPort ?? '');
  // Mirrors the console's port choice: the virtual plotter is selected there.
  const [simSelected, setSimSelected] = useState(false);
  const [portsLoading, setPortsLoading] = useState(false);
  const [portsError, setPortsError] = useState('');
  // Selected brand profile (see machineProfiles.ts) — loads dialect/baud/
  // flow/force defaults + operator notes for the physical cutter in front
  // of the operator. '' = generic / manual.
  const [profileId, setProfileId] = useState(savedPrefs.profileId ?? '');
  const profile = getMachineProfile(profileId);
  // One-click auto-detect (plotterAutoSetup.ts): scan state + the result
  // panel shown under the machine settings, + the machine-name prefill
  // handed to the console's saved-machine row.
  const [autoDetecting, setAutoDetecting] = useState(false);
  const [autoDetectResult, setAutoDetectResult] = useState<AutoSetupResult | null>(null);
  const [machineNameHint, setMachineNameHint] = useState('');
  // Bumped after every job-log entry so the console's history list refetches.
  const [jobLogVersion, setJobLogVersion] = useState(0);
  // Data-Link (network cutter, dataLink.ts): collapsed by default, native
  // runtime only. The host and job name persist in DEDICATED localStorage
  // keys ('vector.datalink.host' / 'vector.datalink.job') — NOT the plotter
  // prefs blob in plotter.ts (sibling-owned file; additive fields there are
  // the integrator's call). The job name defaults to the link info of the
  // most recent print (the barcode band printed on that sheet), so a
  // networked Graphtec recalls the job that matches the sheet in hand —
  // no shared store was needed, the print log (printJobs.ts) is the source.
  const [dataLinkOpen, setDataLinkOpen] = useState(false);
  const [dlHost, setDlHost] = useState(() => window.localStorage.getItem('vector.datalink.host') ?? '');
  const [dlPort, setDlPort] = useState(9100);
  const [dlJobName, setDlJobName] = useState(() => {
    const stored = window.localStorage.getItem('vector.datalink.job');
    if (stored) return stored;
    const lastPrint = latestPrintJob();
    return (lastPrint && (lastPrint.linkInfo || lastPrint.jobCode)) || 'ANCHOR01';
  });
  const [dlBusy, setDlBusy] = useState(false);
  const [dlLog, setDlLog] = useState<string[]>([]);
  // Open Data-Link handle — closed when the dialog goes away (a Graphtec
  // accepts ONE connection at a time, so unlike the serial link this must
  // not survive a close/reopen cycle holding the cutter's only slot).
  const dlHandleRef = useRef<DataLinkHandle | null>(null);

  useEffect(() => {
    if (open) return;
    dlHandleRef.current?.close();
    dlHandleRef.current = null;
  }, [open]);
  useEffect(() => () => { dlHandleRef.current?.close(); }, []);

  // Round-trip the machine settings whenever any of them change.
  useEffect(() => {
    savePlotterPrefs({ opts, format, materialId, baud, flowControl: flow, lastPort: selectedPort, profileId, baudManual, autoConnect, slowLink });
  }, [opts, format, materialId, baud, flow, selectedPort, profileId, baudManual, autoConnect, slowLink]);

  /** Baud chosen by the operator: kept from then on, whatever it is. */
  const setBaud = (value: number) => { setBaudManual(true); setBaudState(value); };
  /** A baud the dialog chose for the operator (profile default, a probe's
   *  finding): not theirs, so a later profile / format may still move it. */
  const setBaudAuto = (value: number) => { setBaudManual(false); setBaudState(value); };

  // Open-time landing tab: always Output (LANDING_TAB) — the preview is why
  // the dialog gets opened, link or no link; connecting is one click away on
  // the status strip. App.tsx mounts the dialog conditionally
  // (`{showPlotter && …}`), so each open is a fresh mount and the tab's
  // useState initializer above already lands correctly — this
  // reconciliation is the codebase's open-transition idiom
  // (PreferencesDialog et al.) for an always-mounted future. Not an effect:
  // the set-state-in-effect rule forbids that form.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) setTab(LANDING_TAB);
  }

  // Apply a brand profile: dialect + serial knobs + force/speed starting
  // points. Every field stays manually overridable afterwards — a profile
  // is a starting point, not a lock. Profiles without a dialect are
  // grbl (G-code) machines: they keep the Z-pen options untouched and
  // switch the output format; HP-GL profiles switch it back.
  const applyProfile = (id: string) => {
    setProfileId(id);
    const p = getMachineProfile(id);
    if (!p) return;
    setOpts(o => ({
      ...o,
      ...(p.dialect ? { dialect: p.dialect } : {}),
      ...(p.panelOnly ? {} : { graphtecForce: p.defaultForce, graphtecSpeed: p.defaultSpeed }),
      // Keep an existing spindle block's laser tag in sync with the profile.
      ...(o.spindle && !p.dialect
        ? { spindle: { ...o.spindle, ...(id === 'grbl-laser' ? { laserMode: true } : { laserMode: false }) } }
        : {}),
    }));
    setBaudAuto(p.baud);
    setFlow(p.flowControl);
    setFormat(p.dialect ? 'hpgl' : 'gcode');
  };

  /** Format chosen by hand: a baud the operator never set follows it
   *  (HP-GL cutters 9600, grbl 115200 — or the profile's own rate). */
  const changeFormat = (next: 'gcode' | 'hpgl') => {
    setFormat(next);
    if (!baudManual) setBaudAuto(defaultBaudFor(next, profileId));
  };

  // Snapshot / restore the full cutter setup — backs the console's saved
  // machine rows (one record per physical cutter).
  const snapshotConfig = (): MachineDraft => ({
    name: '',
    profileId,
    format,
    opts,
    materialId,
    baud,
    flowControl: flow,
    portPath: selectedPort,
    notes: '',
  });
  const applyConfig = (rec: MachineRecord) => {
    setProfileId(rec.profileId);
    setFormat(rec.format);
    setOpts(rec.opts);
    setArmsEnabled(!!rec.opts.arms);
    setMaterialId(rec.materialId);
    setBaud(rec.baud);
    setFlow(rec.flowControl);
    if (rec.portPath) setSelectedPort(rec.portPath);
  };

  // Re-render on link status transitions so the Send button / hints reflect
  // connects and disconnects made from the console.
  useEffect(() => link.subscribe(ev => {
    if (ev.type === 'status' || ev.type === 'done') linkTick();
  }), [link]);

  const cutPaths = useEditor(s => s.cutPaths);
  const clearCutPaths = useEditor(s => s.clearCutPaths);
  // The loaded printed sheet (null = the canvas's own cut paths).
  const [printSheet, setPrintSheet] = useState<LoadedPrintSheet | null>(() => initialSheet
    ? { ...initialSheet, prev: { placement: savedPrefs.opts?.placement ?? 'job', paperHeightUnits: savedPrefs.opts?.paperHeightUnits ?? defaultPlotterOptions.paperHeightUnits, paperHeightManual: savedPrefs.opts?.paperHeightManual, originBottomLeft: savedPrefs.opts?.originBottomLeft ?? defaultPlotterOptions.originBottomLeft } }
    : null);
  // Printed sheets still owing a cut — bumped after every change so the
  // offer card below the preview stays current.
  const [pendingSheets, setPendingSheets] = useState(() => pendingCutJobs());
  const refreshPending = () => setPendingSheets(pendingCutJobs());
  useEffect(() => {
    // The hand-off request has been read (initialSheet) — let it go.
    useEditor.getState().setPlotterPrintJobId(null);
  }, []);
  useEffect(() => {
    if (initialSheet) toast.info(sheetNotice(initialSheet), { title: tStatic('Print then cut'), duration: 9000 });
  }, [initialSheet]);
  const baseCuts = printSheet ? printSheet.sheet.cuts : cutPaths;
  const cutPathCount = baseCuts.length;
  const cutPathCounts = useMemo(() => ({
    outline: baseCuts.filter(p => p.kind === 'outline').length,
    trace: baseCuts.filter(p => p.kind === 'trace').length,
    regmark: baseCuts.filter(p => p.kind === 'regmark').length,
  }), [baseCuts]);
  const hasRegmarks = cutPathCounts.regmark > 0;
  const activeWeedGridPreset = WEED_GRID_PRESETS.find((preset) => weedRows === preset.rows && weedCols === preset.cols)?.value ?? '';
  const activeBridgePreset = BRIDGE_PRESETS.find((preset) => bridgeCount === preset.count && Math.abs(bridgeGap - preset.gap) < 0.001)?.value ?? '';

  // Distinct source colours present, for the separation swatch row.
  const colors = useMemo(() => {
    const set = new Set<string>();
    for (const p of baseCuts) if (p.color) set.add(p.color);
    return [...set];
  }, [baseCuts]);

  const normalizedMaterialQuery = materialQuery.trim().toLowerCase();
  // Merged library: the read-only built-ins first, the user's saved cards
  // after (userMaterials.ts — LightBurn-style material library). User cards
  // carry userMaterial=true so the list can badge them and offer delete.
  const materialLibrary = useMemo(() => allMaterials(userMaterials), [userMaterials]);
  const filteredMaterials = useMemo(() => {
    if (!normalizedMaterialQuery) return materialLibrary;
    return materialLibrary.filter((material) => [
      material.label,
      t(material.label),
      material.id,
      `${material.feedRate}`,
      `${material.force}`,
      `${material.speed}`,
      `${material.overcut}`,
      material.mirror ? 'htv mirror heat transfer' : '',
      material.note ?? '',
    ].some((value) => value.toLowerCase().includes(normalizedMaterialQuery)));
  }, [normalizedMaterialQuery, t, materialLibrary]);
  const currentMaterial = materialId ? materialLibrary.find((material) => material.id === materialId) ?? null : null;
  const selectedMaterialHidden = materialId && !filteredMaterials.some((material) => material.id === materialId);
  const selectedMaterial = selectedMaterialHidden ? currentMaterial : null;
  const reviewedMaterial = materialId && filteredMaterials.some((material) => material.id === materialId)
    ? filteredMaterials.find((material) => material.id === materialId)
    : filteredMaterials[0];
  const reviewedMaterialIndex = reviewedMaterial ? filteredMaterials.findIndex((material) => material.id === reviewedMaterial.id) : -1;

  // The job that will actually ship: colour-muted outlines drop out, but
  // colourless paths (reg marks, weed borders) always cut.
  const activePaths = useMemo(
    () => baseCuts.filter(p => !p.color || !mutedColors.has(p.color)),
    [baseCuts, mutedColors],
  );

  // Layered-vinyl split of the FULL job (muting is the manual cut-by-colour
  // workflow; layers manage their own per-colour subsets). The Layers
  // section only appears when this yields ≥2 colours to stack — otherwise
  // there is nothing multi-colour to cut and we render nothing at all.
  const layers = useMemo(() => buildVinylLayers(baseCuts), [baseCuts]);

  // Trap dry-run preview: how many paths the Trap button would offset at
  // the current trap mm for the CURRENT layer set — recomputed when the mm
  // input or the layers change. applyLayerTrap(dryRun) reads the store
  // read-only (no write, no history, no toast); the real click applies.
  const trapPreviewCount = useMemo(
    () => (layers.length >= 2 ? applyLayerTrap(t, trapMm, { dryRun: true }) : 0),
    [layers, trapMm, t],
  );

  // What the preview + stats draw. With cut paths present, that's the active
  // (colour-filtered) set. With NONE, the plotter flattens the exported
  // canvas SVG itself — so preview runs the SAME flattener over the SAME
  // SVG (canonical mm, top-left document space): the path count and geometry
  // then match what ships, and objects the pipeline does not cut (text,
  // images) no longer draw a rectangle. Polylines with non-finite
  // coordinates (e.g. the canvas background rect) are dropped.
  const previewPaths = useMemo(() => {
    if (cutPathCount > 0) return activePaths;
    if (!getCanvas()) return [];
    try {
      const canon: PlotterOptions = { ...defaultPlotterOptions, curveTolerance: opts.curveTolerance, unit: 'mm', pxPerUnit: 3.7795, originBottomLeft: false };
      let polys = svgToPolylines(toCssTransforms(exportSVG()), canon);
      if (opts.drift) polys = applyDriftToPolylines(polys, opts.drift, canon);
      return polys
        .filter(p => p.points.length >= 2 && p.points.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)))
        .map((p, i): CutPath => ({ id: `canvas-${i}`, points: p.points, closed: p.closed, kind: 'outline' }));
    } catch {
      return []; // no DOMMatrix (non-browser environment) — nothing to preview
    }
  }, [cutPathCount, activePaths, opts.curveTolerance, opts.drift]);

  // Canvas cut-preview overlay: written from an effect (never during
  // render), recomputed when the preview geometry or one of the document →
  // machine mapping settings changes. It is NOT cleared on unmount: the
  // overlay stays on the canvas after the dialog closes (see setShowOnCanvas).
  const setCanvasCutPreview = useEditor(s => s.setCanvasCutPreview);
  // Page / material length: the document's height until the operator types
  // their own. Derived, never an effect: the generator, the lint context,
  // the calibration patterns and this overlay all read the same number.
  const doc = useEditor(s => s.doc);
  const docHeightMm = useMemo(() => {
    const h = Number(doc.height);
    if (!Number.isFinite(h) || h <= 0) return paperHeightToMm(opts.paperHeightUnits, opts.unit);
    if (doc.unit === 'mm') return h;
    if (doc.unit === 'in') return h * 25.4;
    return h / (Number(doc.dpi) > 0 ? Number(doc.dpi) : 96) * 25.4;
    // opts is deliberately not a dep: only a manual length reads it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);
  // The page's width the same way: the placement picture's right-edge distance.
  const docWidthMm = useMemo(() => {
    const w = Number(doc.width);
    if (!Number.isFinite(w) || w <= 0) return 0;
    if (doc.unit === 'mm') return w;
    if (doc.unit === 'in') return w * 25.4;
    return w / (Number(doc.dpi) > 0 ? Number(doc.dpi) : 96) * 25.4;
  }, [doc]);
  const canvasPaperHeightMm = opts.paperHeightManual
    ? paperHeightToMm(opts.paperHeightUnits, opts.unit)
    : Math.max(1, Math.round(docHeightMm * 10) / 10);
  const materialWidthMm = opts.materialWidthUnits && opts.materialWidthUnits > 0
    ? (opts.unit === 'mm' ? opts.materialWidthUnits : opts.materialWidthUnits * 25.4)
    : null;
  // Copies as the generator lays them out: a row at `copyGapUnits`, rows at
  // `rowGapUnits` (the copy gap unless told), in mm for the pictures.
  const copies = Math.max(1, Math.round(opts.copies ?? 1));
  const copyGapMm = (opts.copyGapUnits ?? 5) * (opts.unit === 'mm' ? 1 : 25.4);
  const rows = Math.max(1, Math.round(opts.rows ?? 1));
  const rowGapMm = (opts.rowGapUnits ?? opts.copyGapUnits ?? 5) * (opts.unit === 'mm' ? 1 : 25.4);
  useEffect(() => {
    if (!showOnCanvas) return;
    setCanvasCutPreview(toCanvasCutPreview(
      computeCanvasCutPreview({ mutedColors, curveTolerance: opts.curveTolerance, drift: opts.drift }),
      {
        originBottomLeft: opts.originBottomLeft, paperHeightMm: canvasPaperHeightMm, mirror: opts.mirror,
        placement: opts.placement ?? 'job', materialWidthMm, copies, copyGapMm, rows, rowGapMm,
      },
    ));
  }, [open, showOnCanvas, setCanvasCutPreview, previewPaths, mutedColors, opts.curveTolerance, opts.drift, opts.originBottomLeft, canvasPaperHeightMm, materialWidthMm, opts.placement, opts.mirror, copies, copyGapMm, rows, rowGapMm]);

  // Live job estimate — the numbers a sign shop checks before feeding a
  // metre of vinyl. Built in mm-space from the cut paths (passes expanded),
  // ordered the same way the output will be so travel/time are honest.
  const native = isTauri();
  const webSerial = typeof navigator !== 'undefined' && 'serial' in navigator;
  const canSend = native || webSerial;

  const refreshSerialPorts = useCallback(async () => {
    if (!native) return;
    setPortsLoading(true);
    setPortsError('');
    try {
      const ports = (await listSerialPorts()) ?? [];
      setNativePorts(ports);
      setSelectedPort((current) => {
        if (current && ports.some((port) => port.path === current)) return current;
        if (ports.length === 1) return ports[0].path;
        return ports.find((port) => port.kind === 'usb')?.path ?? '';
      });
    } catch (error) {
      setNativePorts([]);
      setSelectedPort('');
      setPortsError((error as Error).message);
    } finally {
      setPortsLoading(false);
    }
  }, [native, setSelectedPort]);

  useEffect(() => {
    if (!open || !native) return;
    const timer = window.setTimeout(() => { void refreshSerialPorts(); }, 0);
    return () => window.clearTimeout(timer);
  }, [open, native, refreshSerialPorts]);

  const stats = useMemo(() => {
    let polys: PolyLite[] = [];
    for (const c of previewPaths) {
      const passes = Math.max(1, c.passes ?? 1);
      for (let i = 0; i < passes; i++) polys.push({ points: c.points, closed: c.closed });
    }
    if (opts.optimize) polys = optimizeOrder(polys);
    // Corner count is taken BEFORE the blade-offset adjustment: the corner
    // loops themselves add ≥15° vertices (their overshoot/retrace vertices turn
    // 70–110°), so counting on the adjusted geometry would inflate the
    // corner-swing term 2–5×. LENGTHS, however, must come from the adjusted
    // geometry — the same postProcess order plotter.ts applies to the shipped
    // job (overcut retrace first, then blade-offset loops) so cut length and
    // travel include them instead of under-reporting.
    const overcutMm = opts.overcutMm ?? 0;
    const bladeOffset = opts.bladeOffsetMm ?? 0;
    const pathCount = polys.length;
    const preStats = cutStats(polys);
    if (overcutMm > 0) polys = applyOvercut(polys, overcutMm);
    if (bladeOffset > 0) polys = applyBladeOffset(polys, bladeOffset);
    // Copies × rows — the pipeline's last two steps, in its order (placeJob,
    // then replicateJob): cut length, travel and the time estimate scale with
    // the whole array. The countdown a machine that reports nothing is judged
    // by must not be one copy's.
    const mmPerUnit = opts.unit === 'mm' ? 1 : 25.4;
    const array = replicateJob(
      placeJob(polys, opts.placement ?? 'job'),
      opts.copies ?? 1, (opts.copyGapUnits ?? 0) * mmPerUnit, opts.rows ?? 1, (opts.rowGapUnits ?? opts.copyGapUnits ?? 0) * mmPerUnit,
    );
    const copies = Math.max(1, Math.round(array.length / Math.max(1, polys.length)));
    const s = cutStats(array);
    const feedMmMin = opts.unit === 'mm' ? opts.feedRate : opts.feedRate * 25.4;
    const travelMmMin = opts.unit === 'mm' ? opts.travelRate : opts.travelRate * 25.4;
    // Physics twin (trapezoidal model, cutOptimize.estimateJobSeconds): the
    // SAME post-overcut/blade-offset geometry, but charged through per-
    // segment accel/cruise/decel profiles with corner junction slowdowns.
    // The loops and retrace are already in the coordinates, and the per-
    // vertex slowdowns model the corner-swing cost — so estimateSeconds'
    // overcut/corner extras are deliberately NOT stacked on this number.
    const accelMmS2 = currentMaterial?.accelMmS2;
    const physicsSeconds = accelMmS2 && feedMmMin > 0 && travelMmMin > 0
      ? estimateJobSeconds(array, [0, 0], {
          feedMmMin,
          travelMmMin,
          accelMmS2,
          headUpS: currentMaterial?.headUpS,
          cornerSlow: true,
        })
      : undefined;
    // Adjustments are strictly 1:1 per path (loops/overcut add vertices,
    // never paths), so `paths` is the pre-adjustment count by construction —
    // keep it from the captured count regardless, so a future adjustment
    // that ever dropped a path can't wobble the displayed count. Every
    // per-path number scales with the copies.
    return {
      ...s,
      paths: array.length === pathCount * copies ? s.paths : pathCount * copies,
      corners: preStats.corners * copies,
      closedPaths: preStats.closedPaths * copies,
      seconds: estimateSeconds(
        { ...s, corners: preStats.corners * copies, closedPaths: preStats.closedPaths * copies },
        feedMmMin,
        travelMmMin,
        { bladeOffsetMm: bladeOffset, overcutMm },
      ),
      physicsSeconds,
    };
    // Sim-timeline divergence: CutPreview rebuilds its own polys from the
    // `cutPaths` prop (passes → optimizeOrder → buildSimTimeline) and takes
    // CutPath[] — not adjusted polys — so the animated replay's ETA excludes
    // the overcut/corner-loop extras this estimate includes. CutPreview is
    // deliberately left untouched here (its props can't take adjusted polys
    // without refactoring); the numbers agree when both offsets are 0.
  }, [previewPaths, opts.optimize, opts.feedRate, opts.travelRate, opts.unit, opts.overcutMm, opts.bladeOffsetMm, currentMaterial, opts.placement, opts.copies, opts.copyGapUnits, opts.rows, opts.rowGapUnits]);

  // Opening the dialog reconnects to the last machine by itself — on the
  // desktop, and in the browser only for a port it is already authorized
  // for (no chooser may appear unasked). Quietly: the session opens the
  // line and asks one question, nothing more. Once per open; a port that is
  // not there any more is not an error, just "not connected".
  // (Hooks: must stay above the `if (!open) return null` early return.)
  const autoTriedRef = useRef(false);
  useEffect(() => { if (!open) autoTriedRef.current = false; }, [open]);
  useEffect(() => {
    if (!open || !autoConnect || simSelected || autoTriedRef.current) return;
    if (link.status === 'connected' || link.status === 'connecting') return;
    const last = loadLastLink();
    if (!last) return;
    if (native && nativePorts.length === 0) return; // not listed yet, or nothing plugged in
    autoTriedRef.current = true;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          if (native) {
            if (!nativePorts.some(p => p.path === last.port)) return;
          } else {
            const serial = (navigator as Navigator & { serial?: { getPorts?: () => Promise<unknown[]> } }).serial;
            const granted = (await serial?.getPorts?.().catch(() => [])) ?? [];
            if (granted.length !== 1) return;
          }
          await connectCutter({
            format, dialect: opts.dialect, baud: baudManual ? baud : last.baud, flowControl: flow, unit: opts.unit, paperHeightMm: canvasPaperHeightMm,
            portPath: native ? last.port : undefined, auto: true,
          });
        } catch {
          /* an automatic attempt never complains — the bar says "not connected" */
        }
      })();
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, autoConnect, simSelected, native, nativePorts.length, link.status]);

  // Escape close — capture phase, consistent with other dialogs.
  useEscapeClose(open, close);
  useFocusRestore(open);

  // Parsed carriage-run of the generated machine code — powers the
  // Annotated and Replay sub-views. Only computed while the code tab
  // could be visible.
  const codeRun = useMemo<MachineRun | null>(
    () => (previewMode === 'code' && code ? simulateMachineCode(format, code, opts.unit) : null),
    [previewMode, code, format, opts.unit],
  );
  if (!open) return null;

  // Two independent capabilities decide what the user can do:
  //   • native (Tauri) talks to the OS serial layer directly — works in
  //     the packaged desktop app on ANY platform, no Chrome involved.
  //   • web Serial is Chromium-only (Chrome/Edge over HTTPS/localhost).
  // EITHER one enables the direct "Send via USB" path; when neither is
  // present we steer the user to "Save File", which works literally
  // everywhere and is the normal cutter-software workflow anyway.

  // In cut-path mode, ship the colour-filtered set; otherwise let
  // buildPlotterOutput fall back to the canvas SVG.
  const outputBlocked = cutPathCount > 0 && activePaths.length === 0;
  const outputBlockedReason = outputBlocked ? t('No active cut paths — enable at least one color before saving or sending.') : '';
  const overrideCuts = cutPathCount > 0 ? activePaths : undefined;
  // ARMS is only emittable on the Graphtec FC dialect (generateHPGL throws
  // otherwise) — the section stays visible but disabled elsewhere so the
  // feature remains discoverable.
  const armsAvailable = format === 'hpgl' && opts.dialect === 'graphtec-fc';
  // The language the snippets (nudge, jog, move-to, abort, corner tour) are
  // written in: DM/PL when the machine command type is DM-PL.
  const lang = snippetLang(format, opts.dialect);
  const armsActive = armsEnabled && !!opts.arms && armsAvailable;
  // Spindle / laser power lives in `opts.spindle` directly: the field
  // writes it (tagged laserMode under the grbl-laser profile) and the
  // prefs blob round-trips it. Only generateGCode reads it — the HP-GL
  // generator never does — so no stripping is needed here. The ARMS
  // block below is the only thing effectiveOpts conditionally removes,
  // so a stale prefs blob or a format switch to G-code can never claim
  // ARMS it isn't sending.
  // What actually goes to the machine: the operator's options with the page
  // length resolved (the document's height until they type their own) and
  // ARMS stripped when it cannot apply — a stale prefs blob or a format
  // switch to G-code can then never claim ARMS it isn't sending.
  const effectiveOpts: PlotterOptions = {
    ...opts,
    paperHeightUnits: opts.unit === 'mm' ? canvasPaperHeightMm : canvasPaperHeightMm / 25.4,
    ...(armsActive ? {} : { arms: undefined }),
  };
  const buildOut = () => buildPlotterOutput(format, effectiveOpts, overrideCuts);
  /** GenerateHPGL throws when ARMS is armed against a non-Graphtec dialect —
   *  surface the message and return null so the caller skips the action. */
  const safeGenerate = (build: () => string): string | null => {
    try {
      return build();
    } catch (e) {
      toast.error((e as Error).message);
      return null;
    }
  };
  // Preflight dry-run of the machine code — lintJob is pure, so it can run
  // on every generate/preview refresh without touching the machine.
  const lintContext = {
    unit: opts.unit,
    originBottomLeft: opts.originBottomLeft,
    paperHeightUnits: effectiveOpts.paperHeightUnits,
    penDownZ: opts.penDownZ,
    penUpZ: opts.penUpZ,
  };
  const runPreflight = (source?: string) => {
    if (outputBlocked) return;
    const src = source ?? (code || safeGenerate(buildOut));
    if (!src) return;
    setLint(lintJob(format, src, lintContext));
  };
  const generate = () => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    const out = safeGenerate(buildOut);
    if (out === null) return;
    setCode(out);
    setCodeSource('');
    setLint(lintJob(format, out, lintContext));
  };
  /** Load a third-party .plt / .hpgl / .gcode file into the code tab for
   *  preflight / annotated / replay analysis — nothing is sent. The
   *  format tab auto-switches to the sniffed format so the parsers match. */
  const loadCodeFile = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.plt,.hpgl,.gcode,.nc,.ngc,.gcode.txt,.txt';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        if (!text.trim()) { toast.warn(t('The file is empty.')); return; }
        const sniffed = sniffFormat(text);
        if (sniffed !== format) setFormat(sniffed);
        setCode(text);
        setCodeSource(file.name);
        setLint(lintJob(sniffed, text, lintContext));
        setPreviewMode('code');
        toast.success(`${t('Loaded file')}: ${file.name}${sniffed !== format ? ` (${sniffed === 'gcode' ? 'G-code' : 'HP-GL'})` : ''}`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    };
    input.click();
  };
  const setPreview = (mode: PreviewMode) => {
    setPreviewMode(mode);
    if (mode === 'code' && !code) {
      const out = safeGenerate(buildOut);
      if (out === null) return;
      setCode(out);
      setLint(lintJob(format, out, lintContext));
    }
  };
  const focusPreviewTab = (mode: PreviewMode) => {
    setPreview(mode);
    requestAnimationFrame(() => document.getElementById(`plotter-preview-tab-${mode}`)?.focus());
  };
  const handlePreviewTabsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = PREVIEW_MODES.indexOf(previewMode);
    if (event.key === 'Home') { focusPreviewTab(PREVIEW_MODES[0]); return; }
    if (event.key === 'End') { focusPreviewTab(PREVIEW_MODES[PREVIEW_MODES.length - 1]); return; }
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    focusPreviewTab(PREVIEW_MODES[(index + delta + PREVIEW_MODES.length) % PREVIEW_MODES.length]);
  };

  // Roving focus for the Machine / Cut / Output section tabs — the same
  // CutContourDialog / RepeatDialog tablist idiom (Left/Right/Home/End).
  const focusPlotterTab = (next: PlotterTab) => {
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`plotter-tab-${next}`)?.focus());
  };
  const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = PLOTTER_TABS.indexOf(tab);
    if (event.key === 'Home') { focusPlotterTab(PLOTTER_TABS[0]); return; }
    if (event.key === 'End') { focusPlotterTab(PLOTTER_TABS[PLOTTER_TABS.length - 1]); return; }
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    focusPlotterTab(PLOTTER_TABS[(index + delta + PLOTTER_TABS.length) % PLOTTER_TABS.length]);
  };

  const handleSegmentKeys = <T extends string>(
    event: React.KeyboardEvent<HTMLElement>,
    values: readonly T[],
    current: T,
    apply: (value: T) => void,
    onReview?: (value: T, button?: HTMLButtonElement | null) => void,
  ) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const group = event.currentTarget;
    const index = values.indexOf(current);
    const baseIndex = index >= 0 ? index : event.key === 'ArrowLeft' ? 0 : -1;
    const nextValue = event.key === 'Home'
      ? values[0]
      : event.key === 'End'
        ? values[values.length - 1]
        : values[(baseIndex + (event.key === 'ArrowRight' ? 1 : -1) + values.length) % values.length];
    apply(nextValue);
    requestAnimationFrame(() => {
      const button = group.querySelector<HTMLButtonElement>(`[data-value="${nextValue}"]`);
      onReview?.(nextValue, button);
      button?.focus();
    });
  };

  const handleMaterialPresetKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-material-option]'));
    if (buttons.length === 0) return;
    event.preventDefault();
    const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const selectedIndex = filteredMaterials.findIndex((material) => material.id === materialId);
    const currentIndex = activeIndex >= 0 ? activeIndex : Math.max(0, selectedIndex);
    const columns = 2;
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, currentIndex + (event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns : event.key === 'ArrowRight' ? 1 : -1)));
    const nextMaterial = filteredMaterials[nextIndex];
    if (!nextMaterial) return;
    applyMaterial(nextMaterial.id);
    requestAnimationFrame(() => buttons[nextIndex]?.focus());
  };
  const handleMaterialSearchActionKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const actions = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-material-search-action]'))
      .filter((button) => !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    if (actions.length === 0) return;
    const activeIndex = Math.max(0, actions.findIndex((button) => button === document.activeElement));
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? actions.length - 1
        : event.key === 'ArrowRight'
          ? (activeIndex + 1) % actions.length
          : (activeIndex - 1 + actions.length) % actions.length;
    event.preventDefault();
    actions[nextIndex]?.focus();
  };

  /** Roving arrows over the user-material actions (Save as / Import / Export)
   *  — same convention as the material search actions toolbar. */
  const handleMaterialManageKeys = (event: React.KeyboardEvent<HTMLSpanElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const actions = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-material-manage-action]'))
      .filter((button) => !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    if (actions.length === 0) return;
    const activeIndex = Math.max(0, actions.findIndex((button) => button === document.activeElement));
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? actions.length - 1
        : event.key === 'ArrowRight'
          ? (activeIndex + 1) % actions.length
          : (activeIndex - 1 + actions.length) % actions.length;
    event.preventDefault();
    actions[nextIndex]?.focus();
  };

  const handlePrepActionKeys = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const actions = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-plotter-prep-action]'))
      .filter((button) => !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    if (actions.length === 0) return;
    const activeIndex = Math.max(0, actions.findIndex((button) => button === document.activeElement));
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? actions.length - 1
        : Math.max(0, Math.min(actions.length - 1, activeIndex + (event.key === 'ArrowRight' ? 1 : -1)));
    const nextAction = actions[nextIndex];
    setReviewedPrepAction(nextAction?.dataset.plotterPrepActionReview ?? nextAction?.textContent?.trim() ?? '');
    nextAction?.focus();
  };

  const getNextToolbarValue = <T extends string>(
    event: React.KeyboardEvent<HTMLElement>,
    values: readonly T[],
  ) => {
    const group = event.currentTarget;
    const activeValue = group.contains(document.activeElement)
      ? (document.activeElement as HTMLElement | null)?.dataset.value
      : undefined;
    const index = activeValue ? values.indexOf(activeValue as T) : -1;
    const baseIndex = index >= 0 ? index : event.key === 'ArrowLeft' ? 0 : -1;
    return event.key === 'Home'
      ? values[0]
      : event.key === 'End'
        ? values[values.length - 1]
        : values[(baseIndex + (event.key === 'ArrowRight' ? 1 : -1) + values.length) % values.length];
  };

  const focusToolbarValue = (group: HTMLElement, value: string, onReview?: (button?: HTMLButtonElement | null) => void) => {
    requestAnimationFrame(() => {
      const button = group.querySelector<HTMLButtonElement>(`[data-value="${value}"]`);
      onReview?.(button);
      button?.focus();
    });
  };

  const handleToolbarKeys = <T extends string>(
    event: React.KeyboardEvent<HTMLElement>,
    values: readonly T[],
    onReview?: (button?: HTMLButtonElement | null) => void,
  ) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    focusToolbarValue(event.currentTarget, getNextToolbarValue(event, values), onReview);
  };

  const handleCutStrategyKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const nextValue = getNextToolbarValue(event, CUT_STRATEGY_OPTIONS.map(option => option.key));
    setOpts({ ...opts, [nextValue]: !opts[nextValue] } as PlotterOptions);
    const button = event.currentTarget.querySelector<HTMLButtonElement>(`[data-value="${nextValue}"]`);
    setReviewedCutStrategy(button?.dataset.review ?? '');
    focusToolbarValue(event.currentTarget, nextValue);
  };

  const fileName = `design.${format === 'gcode' ? 'gcode' : (opts.dialect !== 'bare' ? 'plt' : 'hpgl')}`;
  /** Download name at click time: profile + timestamp so the operator can
   *  tell yesterday's GX job from today's clone job in the downloads
   *  folder. Built inside handlers — reading the clock during render
   *  trips the purity lint. */
  const stampedFileName = (prefix = 'design', extOverride?: string) => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const ext = extOverride ?? (format === 'gcode' ? 'gcode' : (opts.dialect !== 'bare' ? 'plt' : 'hpgl'));
    return `${profileId ? `${profileId}-` : ''}${prefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
  };
  const saveFile = () => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    const payload = code || safeGenerate(buildOut);
    if (payload === null) return;
    download(stampedFileName(), payload, 'text/plain');
  };

  /** Stream a job over the persistent link — paced writes, live progress,
   *  and a real Cancel that lifts the blade. The link is established on
   *  demand first: ensureLink below is the ONE gate every send passes
   *  (job, test cut, force / corner / laser test, per-layer job). Resolves
   *  false when nothing went out because the operator cancelled or nothing
   *  could be connected — the hint and the switch to the Machine tab's
   *  connection card already happened inside the gate. Every outcome that
   *  reached the wire lands in the job history (plotterRecords) so
   *  yesterday's working settings stay traceable. */
  const streamJob = async (
    payload: string,
    successMsg: string,
    kind: 'job' | 'test-cut' = 'job',
    meta: StreamMeta = {},
  ): Promise<boolean> => {
    if (!(await ensureLink())) return false;
    if (link.status !== 'connected') return false; // dropped between gate and send — nothing went out
    // A record re-sent keeps its own language: the abort snippet follows it.
    const jobLang: CutLang = meta.lang ?? lang;
    const bytes = new TextEncoder().encode(payload).length;
    const cuts = simulateMachineCode(format, payload, opts.unit).cuts;
    // Where each path's cut line begins: the "path k of n sent" read-out and
    // the resume point of a send that stops (plotterResume).
    const offsets = pathOffsets(payload, jobLang);
    const piece = cutPathBBox(previewPaths);
    // The cut record: this send, bytes and all — written when the bytes start
    // (a send interrupted before its verdict is still a send), given its
    // verdict in logJob. A re-cut or a resumed send is a record of its own,
    // carrying the original's name and shape rather than today's design's.
    const record = addCutRecord({
      name: meta.name ?? currentDocumentName(),
      kind,
      lang: jobLang,
      copies: meta.copies ?? (kind === 'job' ? copies : 1),
      rows: meta.rows ?? (kind === 'job' ? rows : 1),
      widthMm: meta.widthMm ?? (piece ? piece.x1 - piece.x0 : 0),
      heightMm: meta.heightMm ?? (piece ? piece.y1 - piece.y0 : 0),
      paths: cuts.length,
      bytes,
      seconds: 0,
      result: 'ok',
      stoppedAt: null,
      payload,
    });
    lastRecordRef.current = record;
    const logJob = (result: 'ok' | 'aborted' | 'error', seconds: number, target: string) => {
      addJobLog({
        kind,
        target,
        profileId,
        format,
        baud: link.baud,
        paths: kind === 'test-cut' ? 2 : previewPaths.length,
        bytes,
        seconds,
        result,
        materialId,
      });
      setJobLogVersion(v => v + 1);
      // Where a stopped send had reached — the path its record resumes from.
      updateCutRecord(record.id, { result, seconds, stoppedAt: result === 'ok' ? null : plotterJobMonitor.getSnapshot().pathSent });
      setRecordsVersion(v => v + 1);
    };
    const abort = new AbortController();
    abortRef.current = abort;
    // Fresh handle: mutating the render-scope link trips the compiler's
    // immutability lint — a handler-local reference is fine.
    getSharedPlotterLink().activeJobSignal = abort;
    setJobProgress({ sent: 0, total: bytes, eta: null });
    setJobPaused(false);
    // Shared job monitor (this dialog's progress card + the status-bar
    // chip): what is going out, and — for the "path i of n" readout — the
    // pen-down paths in cut order. It owns everything after the transfer.
    // The id it hands back tags this send, so only THIS send's completion
    // ends the transfer phase — a status query, a jog or a pause snippet on
    // the same link does not. The cut-time estimate rides along: for a
    // machine that reports nothing it is the only "how long left" there is
    // (a test cut has none).
    const jobId = plotterJobMonitor.start({
      total: bytes,
      kind,
      format,
      unit: opts.unit,
      cuts,
      pathOffsets: offsets,
      estimatedSeconds: kind === 'job' ? (stats.physicsSeconds ?? stats.seconds) : null,
    });
    if (kind === 'job') {
      // A resumed send leaves the WHOLE job as "the last job": cutting again
      // means the design, not the half that was left.
      const whole: LastPlotterJob = meta.again ?? {
        payload, lang: jobLang, name: record.name,
        shape: { copies: record.copies, rows: record.rows, widthMm: record.widthMm, heightMm: record.heightMm },
      };
      rememberJob(whole.payload, whole.lang, whole.name, whole.shape);
      setLastJob(getLastJob());
    }
    const t0 = nowMs();
    try {
      await link.send(payload, {
        jobId,
        signal: abort.signal,
        onProgress: (sent, total) => setJobProgress({ sent, total, eta: estimateEtaSeconds(sent, total, nowMs() - t0) }),
      });
      toast.success(successMsg);
      logJob('ok', (nowMs() - t0) / 1000, link.describe());
      // A loaded printed sheet is now cutting — take it off the to-cut queue.
      if (printSheet) {
        updatePrintJob(printSheet.jobId, { cut: 'sent', cutSentAt: nowMs() });
        refreshPending();
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        // Stop safely: pen up (HP-GL) / feed hold (grbl) as a best effort.
        // pauseImmune so the snippet goes out even mid-pause.
        await link.send(buildAbortSnippet(jobLang), { pauseImmune: true }).catch(() => undefined);
        // Honest about what a stop can and cannot do: whatever the machine
        // already took into its buffer it will cut; the panel is the only
        // instant halt.
        toast.warn(t('Stopped sending and raised the blade. The machine may still finish what is already in its buffer — press Pause / Stop on the panel to halt it at once.'), { title: t('Job stopped') });
        logJob('aborted', (nowMs() - t0) / 1000, link.describe());
      } else {
        toast.error((e as Error).message);
        plotterJobMonitor.fail((e as Error).message); // the link's own "done" reads like a success
        logJob('error', (nowMs() - t0) / 1000, link.describe());
      }
    } finally {
      link.resume(); // release the pause gate whatever happened
      setJobPaused(false);
      setJobProgress(null);
      abortRef.current = null;
      getSharedPlotterLink().activeJobSignal = null;
    }
    return true;
  };

  /** Take a printed sheet from the log: its cut paths, re-based on its
   *  marks, become the job and the machine options line up on them — a
   *  bottom-left origin one mark-rectangle height up, so (0, 0) is the
   *  lower-left mark, plus the ARMS block when the marks are Graphtec's.
   *  The dialect is never switched for the operator: a wrong dialect sends
   *  garbage to whatever is on the port. */
  const adoptPrintSheet = (id: string) => {
    const loaded = loadPrintSheet(id);
    if (!loaded) return;
    const prev = { placement: opts.placement ?? 'job', paperHeightUnits: opts.paperHeightUnits, paperHeightManual: opts.paperHeightManual, originBottomLeft: opts.originBottomLeft };
    setPrintSheet({ ...loaded, prev });
    setOpts((o) => withPrintSheet(o, loaded.sheet));
    if (loaded.sheet.arms) setArmsEnabled(true);
    setTab('output');
    toast.info(sheetNotice(loaded), { title: t('Print then cut'), duration: 9000 });
  };

  /** Pause the stream between chunks — the machine drains its buffer and
   *  stops. grbl machines additionally get a feed hold; resume sends the
   *  cycle-start. HP-GL machines just stop when the buffer runs dry. */
  const togglePauseJob = async () => {
    if (jobPaused) {
      link.resume();
      setJobPaused(false);
      if (format === 'gcode') await link.send('~', { pauseImmune: true }).catch(() => undefined);
    } else {
      link.pause();
      setJobPaused(true);
      if (format === 'gcode') await link.send('!', { pauseImmune: true }).catch(() => undefined);
    }
  };

  const cancelJob = () => {
    link.resume(); // unblock the sender so abort can take effect
    abortRef.current?.abort();
  };

  const send = async () => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    // Last-chance preflight gate: lintJob is pure and fast, so run it on
    // the exact bytes about to ship and confirm on ERROR-level problems.
    const payload = code || safeGenerate(buildOut);
    if (payload === null) return;
    if (!(await preflightGate(payload))) return;
    setBusy(true);
    try {
      await streamJob(payload, t('✅ Sent to plotter'));
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** The material check behind *Start cut* and *Send*: how far the job
   *  reaches across (the copies in a row) against a width the operator gave,
   *  and along the material (the rows) against its length — the same
   *  judgement the placement picture and the canvas make. Null when it fits
   *  or neither is known. */
  const materialOverflow = (): string | null => {
    if (previewPaths.length === 0) return null;
    const geo = previewGeometry({
      paths: previewPaths, originBottomLeft: opts.originBottomLeft, paperHeightMm: canvasPaperHeightMm, mirror: opts.mirror,
      placement: opts.placement ?? 'job', materialWidthMm, copies, copyGapMm, rows, rowGapMm,
    });
    if (!geo.outside.some(Boolean)) return null;
    const along = String(Math.round(geo.farEndMm));
    const length = String(Math.round(canvasPaperHeightMm));
    if (materialWidthMm !== null && geo.rowEndMm > materialWidthMm + 0.01) {
      const reach = String(Math.round(geo.rowEndMm));
      const width = String(Math.round(materialWidthMm));
      return copies > 1
        ? t('With {n} copies in a row the job reaches {a} mm; the material is {b} mm wide — the last copies run off its edge.')
            .replace('{n}', String(copies)).replace('{a}', reach).replace('{b}', width)
        : t('The job reaches {a} mm; the material is {b} mm wide — it runs off the edge.').replace('{a}', reach).replace('{b}', width);
    }
    if (geo.farEndMm > canvasPaperHeightMm + 0.01) {
      return rows > 1
        ? t('With {n} rows the job reaches {a} mm along the material; it is {b} mm long — the last rows run off its end.')
            .replace('{n}', String(rows)).replace('{a}', along).replace('{b}', length)
        : t('The job reaches {a} mm along the material; it is {b} mm long — it runs off its end.').replace('{a}', along).replace('{b}', length);
    }
    return null;
  };

  /** Preflight gate shared by every job send (Send via USB, Start, the
   *  per-layer jobs): ERROR-level lint findings on the exact bytes about to
   *  ship are shown in the app's own confirm — before 0.22 a raw
   *  window.confirm carried the linter's wording — and declining opens the
   *  annotated code so the finding can be seen in place. A job that would
   *  run off a known material width is asked about first. */
  const preflightGate = async (payload: string): Promise<boolean> => {
    const overflow = materialOverflow();
    if (overflow) {
      const fits = await showConfirm({ title: t('Outside the material'), message: overflow, confirmLabel: t('Cut anyway'), danger: true });
      if (!fits) {
        setTab('home'); // the picture that flags it is on the Cutting tab
        return false;
      }
    }
    const check = lintJob(format, payload, lintContext);
    const errors = check.issues.filter(i => i.severity === 'error');
    if (errors.length === 0) return true;
    const ok = await showConfirm({
      title: t('Check before cutting'),
      message: errors.map(e => `• ${e.message}`).join('\n'),
      confirmLabel: t('Cut anyway'),
      danger: true,
    });
    if (!ok) {
      setLint(check);
      setPreviewMode('code');
      // The code pane with the finding is on the Job & output tab — without
      // this the operator stays where they were and sees nothing change.
      setTab('output');
    }
    return ok;
  };

  /** The main line's Start: always a FRESH job from the design as it stands
   *  (never the Code tab's text, which may be stale or a loaded file), then
   *  the same gate and stream as Send via USB. */
  const startCut = async () => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    if (previewPaths.length === 0) { toast.info(t('Nothing to cut yet — add a cut outline first.'), { title: t('Start cut') }); return; }
    const payload = safeGenerate(() => buildPlotterOutput(format, effectiveOpts, overrideCuts));
    if (payload === null) return;
    if (!(await preflightGate(payload))) return;
    setBusy(true);
    try {
      await streamJob(payload, t('✅ Sent to plotter'));
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Cut the last job again — same bytes, same settings: the one-click
   *  re-cut for a spoiled sheet or a second copy. The same "nothing to
   *  output" rule as Start cut: muted colours may have emptied the design
   *  since, and the old job would bring them back. */
  const cutAgain = async () => {
    if (!lastJob || busy) return;
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    setBusy(true);
    try {
      await streamJob(lastJob.payload, t('✅ Sent to plotter'), 'job', { lang: lastJob.lang, name: lastJob.name, ...lastJob.shape });
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Cut a record again: its own bytes, in its own language — the same
   *  "nothing to output" rule as Cut again above. */
  const recutRecord = async (rec: CutRecord) => {
    if (busy) return;
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    setBusy(true);
    try {
      await streamJob(rec.payload, t('✅ Sent to plotter'), rec.kind, {
        lang: rec.lang, name: rec.name, copies: rec.copies, rows: rec.rows, widthMm: rec.widthMm, heightMm: rec.heightMm,
      });
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Send a record's paths from `from` on: a job that stopped part-way is
   *  finished without cutting what is already cut again (plotterResume). No
   *  preflight — the bytes went through it when they first went out. */
  const resumeRecord = async (rec: CutRecord, from: number) => {
    if (busy) return;
    const payload = resumeFromPath(rec.payload, rec.lang, from);
    if (payload === null) {
      toast.warn(t('This job cannot be split — resuming needs an HP-GL or DM-PL job and a path between the first and the last.'), { title: t('Resume from path') });
      return;
    }
    setBusy(true);
    try {
      const whole: LastPlotterJob = {
        payload: rec.payload, lang: rec.lang, name: rec.name,
        shape: { copies: rec.copies, rows: rec.rows, widthMm: rec.widthMm, heightMm: rec.heightMm },
      };
      await streamJob(payload, t('✅ Sent to plotter'), rec.kind, {
        lang: rec.lang, name: rec.name, copies: rec.copies, rows: rec.rows, widthMm: rec.widthMm, heightMm: rec.heightMm, again: whole,
      });
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Data-Link handoff (dataLink.ts): connect to the networked cutter on
   *  TCP 9100, run the ESC.d1–d6 barcode handoff and stream the selected
   *  job. The payload is the BARE HP-GL dialect — Data-Link speaks GP-GL /
   *  HP-GL only, and ARMS is NOT applicable to this path (machine-side
   *  registration comes from the printed barcode band + the d5 vector, not
   *  from a TB block in the payload). */
  const sendViaDataLink = async () => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return; }
    const nameErr = validateJobName(dlJobName);
    if (nameErr) { toast.error(t(nameErr), { title: t('Data-Link (network cutter)') }); return; }
    if (!dlHost.trim()) { toast.warn(t('Enter the cutter’s host or IP address first.'), { title: t('Data-Link (network cutter)') }); return; }
    const payload = safeGenerate(() => buildPlotterOutput('hpgl', { ...effectiveOpts, dialect: 'bare', arms: undefined }, overrideCuts));
    if (payload === null) return;
    const handle = await connectDataLink(dlHost.trim(), dlPort);
    if (!handle) { toast.error(t('Data-Link requires the desktop (Tauri) build.')); return; }
    dlHandleRef.current = handle;
    setDlBusy(true);
    setDlLog([]);
    window.localStorage.setItem('vector.datalink.host', dlHost.trim());
    window.localStorage.setItem('vector.datalink.job', dlJobName);
    try {
      const result = await dataLinkHandshake(handle, [{ name: dlJobName, payload }], payload, {
        pollMs: 500,
        maxPolls: 20,
        commandType: 1, // HP-GL — matches the bare-dialect payload above
        onLog: (line) => setDlLog(prev => [...prev, line]),
      });
      if (result.sent) toast.success(t('✅ Sent over Data-Link'));
      else toast.warn(t('No job selected on the cutter — scan the printed barcode band (or pick the job on the machine panel) and try again.'), { title: t('Data-Link (network cutter)') });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      // Release the cutter's single connection slot right after the handoff
      // (the machine refuses a second concurrent socket).
      handle.close();
      if (dlHandleRef.current === handle) dlHandleRef.current = null;
      setDlBusy(false);
    }
  };

  /* ---- Layered vinyl (multi-colour) ----
   * Each layer ships as its own job: that colour's paths + the shared
   * colourless geometry (regmarks, weed borders) — layerJobs' subset rule:
   * the marks cut identically into every layer, which is the layered-vinyl
   * alignment convention (stack layers by matching the same marks). Mirror
   * defaults to the global job option (opts.mirror via effectiveOpts) and
   * each row can override it per layer — HTV layers cut from the carrier
   * side need mirroring, a vinyl layer applied with transfer tape may not.
   */

  /** Effective mirror flag for a layer colour: the per-row override once
   *  touched, else the global option. */
  const layerMirror = (color: string) => layerMirrorOverrides[color] ?? opts.mirror;

  /** Build options for one layer's job — everything global, plus the
   *  layer's own mirror resolution (see layerMirror). */
  const layerOpts = (layer: VinylLayer): PlotterOptions => ({ ...effectiveOpts, mirror: layerMirror(layer.color) });

  /** Build + lint-gate one layer's job (same preflight gate as send());
   *  resolves false when the operator declined or generation failed, so
   *  batch sequences know to stop. */
  const sendLayerJob = async (layer: VinylLayer): Promise<boolean> => {
    const payload = safeGenerate(() => buildPlotterOutput(format, layerOpts(layer), layer.paths));
    if (payload === null) return false;
    return streamJob(payload, t('✅ Sent to plotter'));
  };

  const sendLayer = async (layer: VinylLayer) => {
    setBusy(true);
    try {
      await sendLayerJob(layer);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Send every layer in stacking order. Between layers the operator swaps
   *  the vinyl sheet on the cutter — showConfirm gates the swap, and
   *  declining stops the remaining layers. Every send lands in the job
   *  history via streamJob's logging. */
  const sendAllLayers = async () => {
    setBusy(true);
    try {
      let sentCount = 0;
      for (let i = 0; i < layers.length; i++) {
        if (i > 0) {
          const next = layers[i];
          const proceed = await showConfirm({
            title: t('Layered vinyl'),
            message: `${t('Layer')} ${i + 1} ${t('of')} ${layers.length} (${next.color}). ${t('Swap the vinyl, then continue.')}`,
            confirmLabel: t('Send'),
          });
          if (!proceed) {
            if (sentCount > 0 && sentCount < layers.length) {
              toast.info(`${t('Stopped after')} ${t('Layer')} ${sentCount} ${t('of')} ${layers.length}.`, { title: t('Layered vinyl') });
            }
            break;
          }
        }
        const sent = await sendLayerJob(layers[i]);
        if (!sent) break;
        sentCount = i + 1;
      }
    } finally {
      setBusy(false);
    }
  };

  /** Filesystem-safe colour token for layer filenames ('#ff0000' → 'ff0000'). */
  const layerFileToken = (color: string) => color.replace(/[\\/:*?"<>|#]/g, '').trim() || 'uncolored';

  const saveLayer = (layer: VinylLayer, index: number) => {
    const payload = safeGenerate(() => buildPlotterOutput(format, layerOpts(layer), layer.paths));
    if (payload === null) return;
    download(stampedFileName(`layer-${index + 1}-${layerFileToken(layer.color)}`), payload, 'text/plain');
  };

  /** Save one layer as a cut-path DXF (io2.cutPathsToDxf) — for lasers /
   *  CAD that eat DXF rather than HP-GL/G-code. Same stamped-name pattern
   *  as saveLayer; the file body is the DXF text itself. */
  const saveLayerDxf = (layer: VinylLayer, index: number) => {
    download(
      // DXF content under a DXF extension — laser/CAD consumers key on it.
      stampedFileName(`layer-${index + 1}-${layerFileToken(layer.color)}`, 'dxf'),
      cutPathsToDxf(layer.paths),
      'text/plain',
    );
  };

  /** Save every layer, staggered ~300 ms apart — browsers swallow bursts of
   *  downloads (same stagger pattern as separations.exportPlates; the first
   *  file goes out immediately). */
  const saveAllLayers = () => {
    layers.forEach((layer, i) => {
      if (i === 0) saveLayer(layer, i);
      else setTimeout(() => saveLayer(layer, i), i * 300);
    });
  };

  /** DXF twin of saveAllLayers — one DXF per layer, same 300 ms stagger. */
  const saveAllLayersDxf = () => {
    layers.forEach((layer, i) => {
      if (i === 0) saveLayerDxf(layer, i);
      else setTimeout(() => saveLayerDxf(layer, i), i * 300);
    });
  };

  const addRegMarks = () => addPlotterRegistrationMarks(t, markStyle, markArm, 5, markGapX, markGapY);
  const clearRegMarks = () => clearPlotterRegistrationMarks(t);

  const applyWeedGridPreset = (value: string) => {
    const preset = WEED_GRID_PRESETS.find((item) => item.value === value);
    if (!preset) return;
    setWeedRows(preset.rows);
    setWeedCols(preset.cols);
  };

  const applyBridgePreset = (value: string) => {
    const preset = BRIDGE_PRESETS.find((item) => item.value === value);
    if (!preset) return;
    setBridgeCount(preset.count);
    setBridgeGap(preset.gap);
  };

  const resetOutputSettings = () => {
    setOpts(defaultPlotterOptions);
    setArmsEnabled(false);
    setFormat('hpgl');
    setMaterialId('');
    setMaterialQuery('');
    setMutedColors(new Set());
    setLayerMirrorOverrides({});
    setWeedRows(0);
    setWeedCols(0);
    setBridgeCount(4);
    setBridgeGap(1);
    setTrapMm(0.5);
    setCode('');
    setPreviewMode('outline');
    setShowPrint(true);
    setShowOrder(false);
    setSimulate(false);
    setReviewedPrepAction(t('Reset output settings'));
    toast.success(t('Output settings reset'));
  };

  const toggleColor = (c: string) => {
    setMutedColors(prev => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c); else next.add(c);
      return next;
    });
  };

  const showAllColors = () => setMutedColors(new Set());
  const muteAllColors = () => setMutedColors(new Set(colors));
  const invertColors = () => setMutedColors(prev => new Set(colors.filter(c => !prev.has(c))));
  const soloColor = (color: string) => setMutedColors(new Set(colors.filter(c => c !== color)));
  const visibleColors = colors.filter(c => !mutedColors.has(c));
  const outputSourceLabel = cutPathCount > 0 ? t('Cut paths') : t('Canvas artwork');
  const colorSummaryLabel = colors.length > 0
    ? `${visibleColors.length}/${colors.length} ${t('colors active')}`
    : t('all colors');
  const machineSummaryLabel = [
    format === 'hpgl' ? t(HPGL_DIALECT_LABEL[opts.dialect] ?? 'Graphtec dialect') : t('G-code'),
    opts.unit,
    t(opts.originBottomLeft ? 'Bottom-left origin' : 'Top-left origin'),
    opts.mirror ? t('Mirrored') : t('Not mirrored'),
  ].join(' · ');
  const materialSummaryLabel = currentMaterial ? t(currentMaterial.label) : t('Custom material');
  const bladeOffsetMm = opts.bladeOffsetMm ?? 0;
  const driftActive = !!opts.drift;
  const speedSummaryLabel = `${t('Feed')} ${opts.feedRate} · ${t('Travel')} ${opts.travelRate} · ${t('Overcut')} ${opts.overcutMm}mm`
    + (bladeOffsetMm > 0 ? ` · ${t('blade offset')} ${bladeOffsetMm} mm` : '')
    + (driftActive ? ` · ${t('Drift compensation active')}` : '')
    + (armsActive ? ` · ${t('ARMS 4-mark')}` : '')
    + (format === 'gcode' && opts.spindle ? ` · ${t('Spindle')} S${opts.spindle.rpm}${profileId === 'grbl-laser' ? ` (${t('laser')})` : ''}` : '');
  const cutterPressureSummaryLabel = format === 'hpgl' && opts.dialect === 'graphtec-fc'
    ? ` · ${t('Force')} ${opts.graphtecForce} · ${t('Speed')} ${opts.graphtecSpeed}`
    : '';

  /* ---- Segmented drift compensation (cutDrift.ts) ----
   * Four measured offsets (top/bottom test cuts, mm). All-zero drops the
   * block entirely (sanitizeDrift round-trip parity); output-time
   * application lives in plotter.ts cutPathsToPlotterPolylines — one seam
   * for send/save/layered/code-view; test cuts route around it. */
  const drift = opts.drift ?? { topDxMm: 0, topDyMm: 0, bottomDxMm: 0, bottomDyMm: 0 };
  const setDriftField = (key: 'topDxMm' | 'topDyMm' | 'bottomDxMm' | 'bottomDyMm', raw: string) => {
    // Intermediate typing states ('', '-', '.', '-.') keep the current value —
    // collapsing them to 0 mid-keystroke would drop the whole drift block
    // (all-zero ⇒ undefined) and make typing negatives jarring.
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const v = Math.min(20, Math.max(-20, parsed));
    const next = { ...drift, [key]: v };
    const allZero = next.topDxMm === 0 && next.topDyMm === 0 && next.bottomDxMm === 0 && next.bottomDyMm === 0;
    setOpts({ ...opts, drift: allZero ? undefined : next });
  };
  // Cheap O(total points) walk, recomputed per render like the neighbouring
  // summary labels (a useMemo here would sit after the early returns above).
  const computeDriftPreview = () => {
    if (!opts.drift) return null;
    let minY = Infinity, maxY = -Infinity;
    for (const p of previewPaths) {
      if (p.kind === 'regmark') continue;
      for (const [, y] of p.points) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minY) || maxY <= minY) return null;
    return driftPreviewAt(
      { top: { dxMm: opts.drift.topDxMm, dyMm: opts.drift.topDyMm }, bottom: { dxMm: opts.drift.bottomDxMm, dyMm: opts.drift.bottomDyMm } },
      { minY, maxY },
    );
  };
  const driftPreview = computeDriftPreview();
  // Physics-estimate suffix: shown next to the classic `~` only when the
  // trapezoidal model produced a number AND it disagrees with the classic
  // estimate by more than a second — `≈` distinguishes it from `~`.
  const physicsEtaLabel = stats.physicsSeconds !== undefined && Math.abs(stats.physicsSeconds - stats.seconds) > 1
    ? ` · ≈${formatDuration(stats.physicsSeconds)} (${t('physics')})`
    : '';
  const jobSummaryLabel = `${format.toUpperCase()} · ${outputSourceLabel} · ${stats.paths} ${t('paths')} · ${colorSummaryLabel} · ${machineSummaryLabel} · ${materialSummaryLabel} · ${speedSummaryLabel}${cutterPressureSummaryLabel} · ~${formatDuration(stats.seconds)}${physicsEtaLabel}`;
  // Serial transfer preview at the current knobs — a 2 MB PLT at 9600 baud
  // is ~25 s of streaming before the blade moves; the operator should see
  // that coming. Uses the generated preview code when present.
  const transferEstimateLabel = code
    ? ` · ${t('transfer')} ~${estimateTransferSeconds(code.length, baud, flow, slowLink)}s @${baud}${slowLink ? ` ${t('slow')}` : ''}`
    : '';
  const allColorsVisible = colors.length > 0 && mutedColors.size === 0;
  const noColorsVisible = colors.length > 0 && visibleColors.length === 0;
  const activeSoloColor = visibleColors.length === 1 ? visibleColors[0] : null;
  const colorActionSummary = `${visibleColors.length}/${colors.length} ${t('colors active')}`;
  const nextColorLabel = colors.length > 0 ? colors[(activeSoloColor ? colors.indexOf(activeSoloColor) : -1) + 1 >= colors.length ? 0 : (activeSoloColor ? colors.indexOf(activeSoloColor) : -1) + 1] : '';
  const nextColor = () => {
    if (colors.length === 0) return;
    const currentIndex = activeSoloColor ? colors.indexOf(activeSoloColor) : -1;
    soloColor(colors[(currentIndex + 1) % colors.length]);
  };

  // Apply a material preset (built-in or user-saved) to the machine fields.
  // HTV is cut face-down, so selecting it auto-enables the mirror toggle —
  // one less footgun. Overcut prefers the explicit defaultOvercutMm twin when
  // research gave one, else the legacy overcut field (user cards always have
  // the twin set from their overcut).
  const applyMaterial = (id: string) => {
    setMaterialId(id);
    const m = materialLibrary.find(p => p.id === id);
    if (!m) return;
    setOpts(o => ({
      ...o,
      feedRate: m.feedRate,
      graphtecForce: m.force,
      graphtecSpeed: m.speed,
      overcutMm: m.defaultOvercutMm ?? m.overcut,
      mirror: m.mirror ? true : o.mirror,
    }));
  };

  /* ---- User material library (userMaterials.ts) ----
   * Save-the-current-setup / delete / JSON import+export — the LightBurn
   * materials-library workflow. State stays a mirror of what the lib
   * persisted (loadUserMaterials after every mutation) so localStorage
   * remains the single source of truth. */

  /** Capture the dialog's current machine fields as a named user card. */
  const saveCurrentUserMaterial = () => {
    const name = newMaterialName.trim();
    if (!name) {
      toast.warn(t('Enter a material name first.'), { title: t('Save as material') });
      return;
    }
    // Physics-estimate inheritance: a user card is usually dialled in from a
    // built-in preset, so capture the current material's accel / head-lift
    // constants too — otherwise selecting the saved card later silently
    // downgrades the job-time estimate to the simple model.
    const { record, persisted } = addUserMaterial({
      label: name,
      feedRate: opts.feedRate,
      force: opts.graphtecForce,
      speed: opts.graphtecSpeed,
      overcut: opts.overcutMm,
      mirror: opts.mirror,
      ...(currentMaterial?.accelMmS2 !== undefined ? { accelMmS2: currentMaterial.accelMmS2 } : {}),
      ...(currentMaterial?.headUpS !== undefined ? { headUpS: currentMaterial.headUpS } : {}),
    });
    setUserMaterials(loadUserMaterials());
    if (!persisted) {
      // The write failed (quota / private mode) — the card did NOT land in
      // storage and loadUserMaterials() above already reflects that. Keep
      // the typed name so the user can retry after freeing space.
      recordLibError('userMaterials.save', new Error('localStorage write failed'));
      toast.warn(t('Material was not saved — storage is full or unavailable.'), { title: t('Save as material') });
      return;
    }
    setNewMaterialName('');
    setMaterialId(record.id);
    toast.success(`${t('Material saved')}: ${record.label}`, { title: t('Save as material') });
  };

  /** Delete a user card behind a ConfirmHost confirmation (danger action). */
  const removeUserMaterial = async (id: string, label: string) => {
    const ok = await showConfirm({
      title: t('Delete material'),
      message: `${t('Delete the user material')} “${label}”?`,
      confirmLabel: t('Delete'),
      danger: true,
    });
    if (!ok) return;
    const persisted = deleteUserMaterial(id);
    setUserMaterials(loadUserMaterials());
    if (!persisted) {
      recordLibError('userMaterials.delete', new Error('localStorage write failed'));
      toast.warn(t('Material was not deleted — storage is full or unavailable.'), { title: t('Delete material') });
      return;
    }
    if (materialId === id) setMaterialId('');
    toast.success(t('Material deleted'), { title: t('Delete material') });
  };

  /** Export the user cards as the versioned JSON envelope (io.download). */
  const exportMaterials = () => {
    if (userMaterials.length === 0) {
      toast.warn(t('No user materials to export yet.'), { title: t('Export materials') });
      return;
    }
    download('anchorworks-materials.json', exportUserMaterialsJson(userMaterials), 'application/json');
  };

  /** Import cards from a JSON file (envelope or bare array — lenient parse
   *  in userMaterials.ts); the toast reports N imported / M skipped /
   *  K duplicates, and warns when the file came from a newer schema. */
  const importMaterials = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const { materials, skipped, duplicates, newerVersion } = importUserMaterialsJson(await file.text());
        if (materials.length === 0 && !duplicates) {
          toast.warn(t('No valid materials found in the file.'), { title: t('Import materials') });
          return;
        }
        const next = [...userMaterials, ...materials];
        // Toast suffix parts: invalid skips, content duplicates (already in
        // the library), and the future-schema warning each ride along.
        const parts = [
          `${t('Imported')} ${materials.length} ${t('materials')}`,
          ...(skipped > 0 ? [`${t('skipped')} ${skipped}`] : []),
          ...(duplicates ? [`${duplicates} ${t('duplicates skipped')}`] : []),
          ...(newerVersion ? [t('File is from a newer version — some fields may not be kept.')] : []),
        ];
        if (!saveUserMaterials(next)) {
          recordLibError('userMaterials.import', new Error('localStorage write failed'));
          toast.warn(t('Materials were imported for this session but could not be persisted — storage is full.'), { title: t('Import materials') });
        } else {
          toast.success(parts.join(' · '), { title: t('Import materials') });
        }
        setUserMaterials(next);
      } catch (e) {
        toast.error((e as Error).message);
      }
    };
    input.click();
  };

  /** Auto-fill the ARMS expected-mark rectangle from the job's own tight
   *  bounding box — the same previewPaths set the stats/preview draw, already
   *  in mm (CutPath space). Falls back to the 200 × 150 default when there is
   *  nothing to measure yet. */
  const fillArmsRectFromJob = () => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of previewPaths) {
      for (const [x, y] of p.points) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    const rectW = Number.isFinite(minX) ? Math.max(1, Math.round(maxX - minX)) : DEFAULT_ARMS.rectW;
    const rectH = Number.isFinite(minY) ? Math.max(1, Math.round(maxY - minY)) : DEFAULT_ARMS.rectH;
    setOpts(o => ({ ...o, arms: { ...(o.arms ?? DEFAULT_ARMS), rectW, rectH } }));
  };

  // Test cut: a tiny calibration pattern on scrap to dial in force/offset.
  // Sends when a direct path exists, otherwise saves the file. Never carries
  // the ARMS block — calibration runs on scrap, not on printed marks.
  const testCut = async () => {
    const out = safeGenerate(() => buildTestCut(format, { ...effectiveOpts, arms: undefined }));
    if (out === null) return;
    if (!canSend) { download(stampedFileName('test-cut'), out, 'text/plain'); return; }
    setBusy(true);
    try {
      await streamJob(out, t('✅ Test cut sent'), 'test-cut');
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  // Force test strip: five squares at rising blade pressure in one pass —
  // weed them left→right and the first clean lift is the force to use.
  // HP-GL only (pen plotters have no force concept). Calibration runs on
  // scrap, so the ARMS block never rides along here either.
  const forceTest = async () => {
    const out = safeGenerate(() => buildForceTest(format, { ...effectiveOpts, arms: undefined }));
    if (out === null) return;
    if (!canSend) { download(stampedFileName('force-test'), out, 'text/plain'); return; }
    setBusy(true);
    try {
      await streamJob(out, t('✅ Force test sent'), 'test-cut');
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  // Laser gradient strip (grbl laser profile): five short segments at
  // 10–50 % power — the laser twin of the force test. Runs on scrap with
  // the laser OFF between segments (see buildLaserTest).
  const laserTest = async () => {
    const out = buildLaserTest(10, { count: 5, stepPct: 10 });
    if (!canSend) { download(stampedFileName('laser-test'), out, 'text/plain'); return; }
    setBusy(true);
    try {
      await streamJob(out, t('✅ Laser test sent'), 'test-cut');
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  // Corner tour: pen-up visits of a 100×100 mm rectangle + a centre tap —
  // proves port / axis mapping before any real job (both formats).
  const cornerTour = async () => {
    const out = buildCornerTour(lang);
    if (!canSend) { download(stampedFileName('corner-tour'), out, 'text/plain'); return; }
    setBusy(true);
    try {
      await streamJob(out, t('✅ Corner tour sent'), 'test-cut');
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  /** Send one calibration / positioning test pattern (the Calibrate & test
   *  tab) — the same gated route as every other send: streamJob → ensureLink
   *  decides whether anything is connected and shows the hint when not.
   *  Without a direct path the pattern is saved to a file, like the classic
   *  tests. The patterns are built by pure, unit-tested code and never carry
   *  ARMS or eject the sheet. */
  const sendCalibration = async (payload: string, label: string): Promise<boolean> => {
    if (!canSend) { download(stampedFileName('calibration'), payload, 'text/plain'); return false; }
    setBusy(true);
    try {
      return await streamJob(payload, `${label}: ${t('✅ Sent to plotter')}`, 'test-cut');
    } catch (e) { toast.error((e as Error).message); return false; }
    finally { setBusy(false); }
  };

  /** Dry run: the REAL job's machine code with every tool-down removed, so
   *  the head walks the exact geometry, origin, mirroring and order it will
   *  cut — bounding box first. Derived from the very payload the Output page
   *  would send (the loaded file too). */
  const dryRun = async (): Promise<boolean> => {
    if (outputBlocked) { toast.warn(outputBlockedReason, { title: t('Nothing to output') }); return false; }
    const payload = code || safeGenerate(() => buildPlotterOutput(format, { ...effectiveOpts, arms: undefined }, overrideCuts));
    if (payload === null) return false;
    let safe: string;
    try {
      safe = buildDryRun(format, payload, { penUpZ: opts.penUpZ, travelRate: opts.travelRate, unit: opts.unit });
    } catch (err) {
      // The Code page is editable: a tool-down the rewrite cannot lift is refused, never sent.
      if (!(err instanceof DryRunUnsafeError)) throw err;
      toast.error(t('Dry run refused — the code lowers the tool in a form that cannot be made safe. Check the Code tab.'), { title: t('Dry run') });
      return false;
    }
    return sendCalibration(safe, t('Dry run'));
  };

  /** One-click machine auto-detect (plotterAutoSetup.ts): scan every USB
   *  port, identify the responder, apply profile + format + port + baud —
   *  but NEVER auto-connect; the operator presses Connect (and can then
   *  Save machine with the prefilled name). Native only: Web Serial
   *  cannot enumerate ports without a requestPort gesture. */
  const autoDetect = async () => {
    if (!native || autoDetecting || busy) return;
    setAutoDetecting(true);
    setAutoDetectResult(null);
    try {
      let ports = nativePorts;
      if (ports.length === 0) {
        ports = (await listSerialPorts()) ?? [];
        setNativePorts(ports);
      }
      if (ports.length === 0) {
        toast.warn(t('No serial ports detected — plug in the plotter and try again.'), { title: t('Auto-detect machine') });
        return;
      }
      const result = await runAutoSetup(link, ports, { flowControl: flow, currentFormat: format });
      setAutoDetectResult(result);
      if (result.found || result.suspectedClone) {
        if (result.profileId) applyProfile(result.profileId);
        // Format/baud straight from the detection (applyProfile just set
        // the profile's defaults — the live-detected values win).
        setFormat(result.format);
        setSelectedPort(result.port);
        setBaud(result.baud);
        setMachineNameHint(result.model || result.grblBuild || result.chip?.chip || '');
        toast.success(
          result.found
            ? t('Machine detected — profile and serial settings applied. Connect when ready, then Save machine.')
            : t('No reply — applied the Chinese-clone defaults (9600, HP-GL). Judge the link with a test cut.'),
          { title: t('Auto-detect machine') },
        );
      } else {
        toast.warn(t('No machine answered automatically — most Chinese cutters do not. Just press Connect and nudge the head to verify.'), { title: t('Auto-detect machine') });
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAutoDetecting(false);
    }
  };

  // Footer action order for arrow-key roving — grows with the conditional
  // test buttons (force test on HP-GL, laser gradient test on the grbl
  // laser profile, corner tour everywhere). Plain array (no hook): this
  // sits after the dialog's `if (!open) return null` early return.
  const outputActionValues: Array<string> = [
    'cancel', 'test-cut',
    ...(format === 'hpgl' ? ['force-test'] : []),
    ...(format === 'gcode' && profileId === 'grbl-laser' ? ['laser-test'] : []),
    'corner-tour', 'save-file', 'send-usb',
  ];

  const addWeedBorder = () => addPlotterWeedBorder(t, weedRows, weedCols);  const clearWeedBorders = () => clearPlotterWeedBorders(t);

  // Bridges — break closed cut paths with small uncut gaps so the cut-out
  // pieces stay attached to the material (stencils / no-shift weeding).
  const applyBridges = () => {
    addPlotterBridges(t, bridgeCount, bridgeGap);
  };
  /** Connection card's last row: one-click auto-detect (native) or the
   *  browser-shell guidance. Scans, identifies and applies profile / format /
   *  port / baud — it never connects by itself. */
  const machineSetupActions = (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {native ? (
          <button
            type="button"
            className="btn flex items-center gap-1 py-0.5! px-1.5! text-[10px]!"
            onClick={() => { void autoDetect(); }}
            disabled={autoDetecting || busy}
            aria-busy={autoDetecting}
            title={t('Scan every USB port for a cutter or engraver, identify it, and apply the right profile, format, baud and port. Nothing is sent — you stay in charge of connecting.')}
          >
            {autoDetecting ? <Loader2 size={11} className="animate-spin" aria-hidden="true" /> : <ScanSearch size={11} aria-hidden="true" />}
            {autoDetecting ? t('Detecting…') : t('Auto-detect machine')}
          </button>
        ) : (
          <span className="text-[10px] text-muted" title={t('Web Serial needs a user gesture per port — browsers cannot scan silently.')}>
            {t('Serial ports you have already authorized are listed here — pick one and connect; the machine is identified automatically.')}
          </span>
        )}
      </div>
              {autoDetectResult && (
                <div className="mt-1 rounded border border-border bg-panel2/60 px-2 py-1 text-[10px] leading-relaxed" role="status">
                  <div className={autoDetectResult.found ? 'text-success' : 'text-muted'}>
                    {autoDetectResult.found
                      ? `${t('Cutter found')}: ${autoDetectResult.port} @ ${autoDetectResult.baud}${autoDetectResult.model ? ` — ${autoDetectResult.model}` : autoDetectResult.grblBuild ? ` — ${autoDetectResult.grblBuild}` : ''}`
                      : autoDetectResult.suspectedClone
                        ? t('No reply — a Chinese clone is likely (they ignore queries). Connect and nudge the head to verify by motion.')
                        : t('No machine answered automatically — most Chinese cutters do not. Just press Connect and nudge the head to verify.')}
                  </div>
                  <ul className="mt-0.5 list-none space-y-0.5 text-muted">
                    {autoDetectResult.steps.map((s, i) => (
                      <li key={i}>
                        <span className={s.status === 'pass' ? 'text-success' : s.status === 'fail' ? 'text-danger' : 'text-muted'}>
                          {s.status === 'pass' ? '✓' : s.status === 'fail' ? '✕' : '·'}
                        </span>{' '}{s.label} — {s.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
    </>
  );

  /** Machine setup (brand profile, output format, dialect, units, pen /
   *  spindle, page & geometry) — slotted between the positioning card and
   *  the diagnostics card. Same controls as before the reorg. */
  const machineSettings = (
    <div className="grid grid-cols-2 gap-x-3 gap-y-3 text-xs content-start">
      <div className="col-span-2 field-label">{t('Machine setup')}</div>
          <div className="col-span-2">
            <Field label={t('Machine profile')}>
                <select
                  className="input"
                  value={profileId}
                  onChange={(e) => applyProfile(e.target.value)}
                  aria-label={t('Machine profile')}
                  title={t('Pick your machine brand — loads dialect, baud, flow control, force/speed defaults and field notes.')}
                >
                  <option value="">{t('Generic / manual')}</option>
                  {MACHINE_PROFILES.map((p) => (
                    <option key={p.id} value={p.id}>{`${t(p.brand)} — ${t(p.label)}`}</option>
                  ))}
                </select>
                {profile && (
                  <div className="mt-1 rounded border border-border bg-panel2/60 px-2 py-1 text-[10px] text-muted leading-relaxed">
                    <div className="text-ink/80">{t(profile.models)}</div>
                    <div>{t('Recommends')} {profile.baud} {t('Baud').toLowerCase()} · {t(profile.flowControl === 'none' ? 'None (paced)' : profile.flowControl === 'hardware' ? 'Hardware RTS/CTS' : 'Software XON/XOFF')}{profile.panelOnly ? ` · ${t('force/speed on the machine panel')}` : ` · FS/VS ${profile.defaultForce}g/${profile.defaultSpeed}`}</div>
                    <ul className="mt-0.5 list-none space-y-0.5">
                      {profile.quirks.map((q) => (
                        <li key={q}>· {t(q)}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </Field>
            </div>
          {/* ---- Output format group (wave-4 noise reduction): the
              format / dialect / unit segmented picks share one caption. ---- */}
          <div className="col-span-2 field-label">{t('Output format')}</div>
          <Field label={t('Format')}>
            <div
              className="grid grid-cols-2 gap-1"
              role="group"
              aria-label={t('Format')}
              title={t('Use Left/Right arrows to switch options')}
              onKeyDown={(event) => handleSegmentKeys(event, OUTPUT_FORMAT_OPTIONS.map(option => option.value), format, setFormat)}
            >
              {OUTPUT_FORMAT_OPTIONS.map((option) => {
                const active = format === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-value={option.value}
                    className={`rounded-md border px-2 py-1 text-xs transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                    onClick={() => changeFormat(option.value)}
                    title={`${t('Set output format to')} ${t(option.label)}`}
                    aria-pressed={active}
                  >
                    {t(option.label)}
                  </button>
                );
              })}
            </div>
          </Field>
          {format === 'hpgl' && (
            <Field label={t('Cutter dialect')}>
              <div
                className="grid grid-cols-2 gap-1"
                role="group"
                aria-label={t('Cutter dialect')}
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, HPGL_DIALECT_OPTIONS.map(option => option.value), opts.dialect, (value) => setOpts({ ...opts, dialect: value }))}
              >
                {HPGL_DIALECT_OPTIONS.map((option) => {
                  const active = opts.dialect === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-value={option.value}
                      className={`rounded-md border px-2 py-1 text-[11px] leading-tight transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                      onClick={() => setOpts({ ...opts, dialect: option.value })}
                      title={`${t('Set cutter dialect to')} ${t(option.label)}`}
                      aria-pressed={active}
                    >
                      {t(option.label)}
                    </button>
                  );
                })}
              </div>
              {opts.dialect === 'dmpl' && (
                <p className="mt-1 text-[11px] leading-snug text-warning" data-testid="plotter-dmpl-notice">
                  {t('DM-PL output is built from driver sources and board captures and has not run on a real board yet — make a test cut on scrap first.')}
                </p>
              )}
            </Field>
          )}
          <Field label={t('Unit')}>
            <div
              className="grid grid-cols-2 gap-1"
              role="group"
              aria-label={t('Unit')}
              title={t('Use Left/Right arrows to switch options')}
              onKeyDown={(event) => handleSegmentKeys(event, OUTPUT_UNIT_OPTIONS.map(option => option.value), opts.unit, (value) => {
                const option = OUTPUT_UNIT_OPTIONS.find(item => item.value === value);
                if (option) setOpts({ ...opts, unit: option.value, pxPerUnit: option.pxPerUnit });
              })}
            >
              {OUTPUT_UNIT_OPTIONS.map((option) => {
                const active = opts.unit === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-value={option.value}
                    className={`rounded-md border px-2 py-1 text-xs transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                    onClick={() => setOpts({ ...opts, unit: option.value, pxPerUnit: option.pxPerUnit })}
                    title={`${t('Set output unit to')} ${t(option.label)}`}
                    aria-pressed={active}
                  >
                    {t(option.label)}
                  </button>
                );
              })}
            </div>
          </Field>
          {/* ---- Pen / spindle group: G-code-only head parameters. ---- */}
          <div className="col-span-2 field-label">{t('Pen & spindle (G-code)')}</div>
          <Field label={t('Pen down Z')}>
            <input type="number" step={0.1} className="input-num" value={opts.penDownZ} onChange={(e) => setOpts({ ...opts, penDownZ: +e.target.value })} />
          </Field>
          <Field label={t('Pen up Z')}>
            <input type="number" step={0.1} className="input-num" value={opts.penUpZ} onChange={(e) => setOpts({ ...opts, penUpZ: +e.target.value })} />
          </Field>
          {format === 'gcode' && (
            <Field label={t('Spindle / laser power %')}>
              <input
                type="number"
                min={0}
                max={100}
                className="input-num"
                value={opts.spindle ? Math.round(opts.spindle.rpm / 10) : ''}
                placeholder={t('off')}
                onChange={(e) => {
                  const raw = e.target.value;
                  const pct = Number(raw);
                  setOpts(o => ({
                    ...o,
                    spindle: raw !== '' && Number.isFinite(pct) && pct > 0 && pct <= 100
                      ? { rpm: Math.round(pct * 10), ...(profileId === 'grbl-laser' ? { laserMode: true } : {}) }
                      : undefined,
                  }));
                }}
                title={t('Spindle/laser power for G-code jobs — M3 S…/M5 around the job; S = percent × 10 (grbl $30=1000). Empty = plain Z-axis pen model.')}
              />
            </Field>
          )}
          {/* ---- Page & geometry group: page size / material / origin. ---- */}
          <div className="col-span-2 field-label">{t('Page & geometry')}</div>
          <Field label={`${t('Material length')} (${opts.unit})`}>
            <span className="flex items-center gap-1" title={t('How much material there is from the origin line. Follows the document height until you type your own.')}>
              <input
                type="number"
                className="input-num"
                value={Math.round(effectiveOpts.paperHeightUnits * 10) / 10}
                onChange={(e) => setOpts({ ...opts, paperHeightUnits: +e.target.value, paperHeightManual: true })}
                aria-label={t('Material length')}
              />
              {opts.paperHeightManual && (
                <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => setOpts(o => ({ ...o, paperHeightManual: false }))} title={t('Follow the document height again.')}>
                  {t('Use document size')}
                </button>
              )}
            </span>
          </Field>
          <Field label={t('Curve tolerance (px)')}>
            <input type="number" step={0.1} className="input-num" value={opts.curveTolerance} onChange={(e) => setOpts({ ...opts, curveTolerance: +e.target.value })} />
            <div
              className="grid grid-cols-4 gap-1 mt-1"
              role="group"
              aria-label={t('Curve tolerance presets')}
              aria-describedby="plotter-tolerance-preset-review-status"
              title={t('Use Left/Right arrows to switch options')}
              onKeyDown={(event) => handleSegmentKeys(event, CURVE_TOLERANCE_PRESETS_PX.map(String), `${opts.curveTolerance}`, (value) => setOpts({ ...opts, curveTolerance: Number(value) }), (_value, button) => setReviewedTolerancePreset(button?.dataset.review ?? ''))}
            >
              <span id="plotter-tolerance-preset-review-status" className="sr-only" aria-live="polite">
                {`${t('Reviewing')} ${reviewedTolerancePreset || `${t('Curve tolerance')} ${opts.curveTolerance} px`}`}
              </span>
              {CURVE_TOLERANCE_PRESETS_PX.map((value) => {
                const active = Math.abs(opts.curveTolerance - value) < 0.001;
                const review = `${t('Curve tolerance')} ${value} px`;
                return (
                  <button
                    key={value}
                    type="button"
                    data-value={`${value}`}
                    data-review={review}
                    className={`rounded border px-1 py-0.5 text-[10px] transition-colors ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                    onFocus={(event) => setReviewedTolerancePreset(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setOpts({ ...opts, curveTolerance: value })}
                    title={`${t('Set curve tolerance to')} ${value} px`}
                    aria-pressed={active}
                  >
                    {value}
                  </button>
                );
              })}
            </div>
          </Field>
          <div className="col-span-2">
            <div className="field-label mb-1!">{t('Origin')}</div>
            <div
              className="grid grid-cols-2 gap-1"
              role="group"
              aria-label={t('Origin')}
              title={t('Use Left/Right arrows to switch options')}
              onKeyDown={(event) => handleSegmentKeys(event, ORIGIN_OPTIONS.map(option => option.value), opts.originBottomLeft ? 'bottom-left' : 'top-left', (value) => {
                const option = ORIGIN_OPTIONS.find(item => item.value === value);
                if (option) setOpts({ ...opts, originBottomLeft: option.bottomLeft });
              })}
            >
              {ORIGIN_OPTIONS.map((option) => {
                const active = opts.originBottomLeft === option.bottomLeft;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-value={option.value}
                    className={`rounded-md border px-2 py-1 text-xs transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                    onClick={() => setOpts({ ...opts, originBottomLeft: option.bottomLeft })}
                    title={t(option.title)}
                    aria-pressed={active}
                  >
                    {t(option.label)}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-1.5 text-[11px] text-ink">
              {t('Material width (0 = not told)')}
              <input
                type="number"
                min={0}
                className="input-num w-20!"
                value={opts.materialWidthUnits ?? 0}
                onChange={(e) => setOpts({ ...opts, materialWidthUnits: Math.max(0, +e.target.value) })}
                title={t('Width of the loaded roll or sheet. Known, a job that runs off it is flagged before it is sent.')}
              />
              <span className="text-muted">{opts.unit}</span>
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-ink" title={t('IN; resets an HP-GL plotter to its defaults — which can throw away the origin set on the machine’s panel. Off, the job only selects pen, mode, force and speed.')}>
              <input
                type="checkbox"
                checked={opts.initialize !== false}
                onChange={(e) => setOpts({ ...opts, initialize: e.target.checked })}
              />
              {t('Reset the machine before each job (IN;)')}
            </label>
          </div>
    </div>
  );

  /** Jump to the Machine tab and focus the first of the two ids that exists
   *  (the fallback covers a shell with no serial API, hence no Connect
   *  button). The pane mounts on the tab switch, so the focus runs after
   *  the commit. */
  const focusInMachine = (id: string, fallbackId: string) => {
    setTab('machine');
    // After the commit that mounts the pane: next frame, then one task later.
    const afterPaint = (run: () => void) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { setTimeout(run, 0); });
      else setTimeout(run, 0);
    };
    afterPaint(() => {
      (document.getElementById(id) ?? document.getElementById(fallbackId))?.focus();
    });
  };
  const goToConnect = () => focusInMachine('plotter-connect-primary', 'plotter-connect-card');

  /** Readable hint for a failed open. Every connect path reports through
   *  here; the gate below uses the same wording and additionally switches
   *  tabs. */
  const reportOpenError = (e: unknown) => {
    const hint = describeLinkGate(toLinkOpenError(e, native ? 'native' : 'web').code, (e as Error).message);
    toast[hint.kind](t(hint.message), { title: t(hint.title) });
  };

  /** The port a plain "Connect" opens on the desktop: the operator's own
   *  pick while it still exists, else the one that worked last time, else a
   *  cutter-typical USB adapter, else the only port (chooseConnectPort).
   *  Null when the list gives no single answer. */
  const smartPort = (): string | null => {
    if (!native) return null;
    const last = loadLastLink();
    return chooseConnectPort(nativePorts, selectedPort || last?.port || null)?.path ?? null;
  };

  /** Open the link through the shared session (plotterConnectSession) — the
   *  ONE way in, for the console's Connect, the ensureLink gate, the main
   *  pane and the status chip. Nothing that changes the machine goes out
   *  any more: before 0.22 the brand profile's `IN;FS;VS;` was sent here,
   *  and `IN;` can throw away the origin the operator had just set on the
   *  panel. The session opens the line quietly and asks the working area
   *  once (`OH;` / `$130`); a machine that answers is verified at once, one
   *  that stays silent is left "open" for the nudge to prove. `simulate`
   *  opens the built-in virtual plotter instead (rehearsal — no hardware);
   *  `portPath` / `baud` let the console and the troubleshoot panel override
   *  the dialog's choices. A port that could not be opened rejects with a
   *  classified LinkOpenError (plotterLink.ts). */
  const connectLink = async (connectOpts: { simulate?: boolean; portPath?: string; baud?: number; auto?: boolean } = {}): Promise<boolean> => {
    const simulate = !!connectOpts.simulate;
    const outcome = await connectCutter({
      format,
      dialect: opts.dialect,
      baud: connectOpts.baud ?? baud,
      flowControl: flow,
      portPath: simulate || !native ? undefined : (connectOpts.portPath || selectedPort || smartPort() || undefined),
      auto: connectOpts.auto,
      // Only ever passed for a rehearsal, so the real-port path is untouched.
      ...(simulate ? { simulate: true, unit: opts.unit, paperHeightMm: canvasPaperHeightMm } : {}),
    });
    if (!outcome.ok) throw outcome.error;
    return true;
  };

  /** "Connect cutter" on the main line: pick the port for the operator,
   *  recognise a cutter adapter nobody has named a machine for yet (the
   *  CH340 cable of a Chinese clone → the Roland-compatible profile), and
   *  connect. Several ports and nothing to prefer one by: the Machine tab's
   *  picker is the honest answer. */
  const connectSmart = async () => {
    if (simSelected) {
      try { await connectLink({ simulate: true }); } catch (e) { reportOpenError(e); }
      return;
    }
    if (native) {
      const port = smartPort();
      if (!port) {
        // Nothing plugged in, or too many candidates to choose from.
        if (nativePorts.length === 0) toast.warn(t('No serial ports detected'), { title: t('Not connected') });
        else toast.info(t('Several serial ports found — pick the cutter’s port.'), { title: t('Connect cutter') });
        goToConnect();
        return;
      }
      const info = nativePorts.find(p => p.path === port) ?? null;
      const guess = profileId ? null : suggestProfileForPort(info);
      if (guess) {
        applyProfile(guess);
        toast.info(t('Cutter USB adapter recognised — set up as a Roland-compatible cutter at 9600 baud.'), { title: t('Connect cutter') });
      }
      try {
        // The profile's baud explicitly: applyProfile's state has not landed yet.
        await connectLink({ portPath: port, baud: guess ? defaultBaudFor('hpgl', guess) : baud });
      } catch (e) {
        reportOpenError(e);
        goToConnect();
      }
      return;
    }
    // Web shell: the browser's chooser, or the one port it already authorized.
    try { await connectLink(); } catch (e) { reportOpenError(e); goToConnect(); }
  };

  /** The troubleshoot panel's lever: the same port at another baud, then
   *  the nudge at once — the next answer has to be seen, not read. */
  const tryBaud = async (next: number) => {
    if (busy || connectState.phase === 'connecting') return; // never reopen the port under a running stream, nor twice in a row
    setBaud(next);
    await reconnectAtBaud(next, {
      format, baud: next, flowControl: flow, unit: opts.unit, paperHeightMm: canvasPaperHeightMm,
      portPath: native ? (connectState.port || selectedPort || smartPort() || undefined) : undefined,
    });
  };

  const disconnectLink = async () => { await disconnectCutter(); linkTick(); };

  /** THE link gate (see the module note above). True when the cutter is
   *  linked — connecting it on the operator's behalf if needed: the web
   *  shell opens the browser's port chooser, the desktop shell opens the
   *  selected / best / only OS port, and the session asks the machine one
   *  question. False when nothing could be linked: one readable hint is
   *  shown and the dialog lands on the Machine tab's connection card, so
   *  the next step is on screen. */
  const ensureLink = async (): Promise<boolean> => {
    const fail = (gate: PlotterLinkGate, detail = '') => {
      const hint = describeLinkGate(gate, detail);
      toast[hint.kind](t(hint.message), { title: t(hint.title) });
      goToConnect();
      if (native) void refreshSerialPorts(); // connection card shows a current port list
      return false;
    };
    if (link.status === 'connecting') return fail('busy');
    if (simSelected) {
      // The virtual plotter is the chosen "port": an implicit connect from
      // Send / Test cut rehearses instead of reaching for a serial port — no
      // port scan, no browser chooser. It is asked for BEFORE "already
      // connected" counts: with the virtual plotter selected, a real machine
      // that happens to be linked is let go, never sent to.
      try { await connectLink({ simulate: true }); } catch { return fail('open-failed'); }
      return getSharedPlotterLink().simulated || fail('open-failed');
    }
    if (link.status === 'connected') return true;
    if (!canSend) return fail('unavailable');
    if (native && nativePorts.length === 0 && !selectedPort) {
      // Judge "is anything plugged in?" from a live scan, not stale state.
      const ports = (await listSerialPorts()) ?? [];
      if (ports.length === 0) return fail('no-port');
    }
    // Web shell: say what is about to happen before the chooser takes over.
    if (!native) toast.info(t('Select the cutter’s serial port in the browser dialog to continue.'), { title: t('Not connected') });
    try {
      await connectLink();
    } catch (e) {
      const err = toLinkOpenError(e, native ? 'native' : 'web');
      return fail(err.code, err.message);
    }
    // Fresh handle: the awaited open mutated the singleton's status, which
    // the narrowing above cannot see.
    return getSharedPlotterLink().status === 'connected' || fail('open-failed');
  };

  const clearBridges = () => clearPlotterBridges(t);

  return (
    <div
      className="absolute inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="plotter-dialog-title"
    >
      <div className="bg-panel border border-border rounded-lg w-[880px] max-w-[96%] shadow-2xl overflow-hidden max-h-[calc(100vh-4rem)] flex flex-col">
        {/* Title row — consistent with Print / Templates dialogs. */}
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-panel2 shrink-0">
          <h2 id="plotter-dialog-title" className="dialog-title flex items-center gap-2">
            <Scissors size={14} aria-hidden="true" className="text-[#ff2e9a]" />
            {t('Send to Plotter / Cutter')}
          </h2>
          <button onClick={close} className="btn-dialog-close" aria-label={t('Close')}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* The machine bar — "is my cutter connected?" answered on every
            tab, in terms an operator can act on (see PlotterLinkStrip). */}
        <div className="shrink-0 px-4 pt-1.5" data-plotter-sticky="link">
          <PlotterLinkStrip
            format={format}
            dialect={opts.dialect}
            unit={opts.unit}
            baud={baud}
            native={native}
            ports={nativePorts}
            portsLoading={portsLoading}
            machineLabel={profile ? `${t(profile.brand)} — ${t(profile.label)}` : t('Generic / manual')}
            onConnect={() => { void connectSmart(); }}
            onDisconnect={() => { void disconnectLink(); }}
            onRescan={() => { void refreshSerialPorts(); }}
            onTryBaud={(next) => { void tryBaud(next); }}
            onOpenMachine={() => setTab('machine')}
            autoConnect={autoConnect}
            onToggleAutoConnect={() => setAutoConnect(!autoConnect)}
            slowLink={slowLink}
            onToggleSlowLink={() => setSlowLink(!slowLink)}
            busy={busy}
          />
        </div>

        {/* Section tabs — the main line first (Cut: connect, see where it
            cuts, start), the former four pages after it as the advanced
            surfaces. Same WAI-ARIA tablist idiom as CutContourDialog /
            RepeatDialog: roving tabindex + Left/Right/Home/End switching.
            Pinned under the header so the switch stays reachable at any
            scroll position. */}
        <div
          role="tablist"
          className="flex border-b border-border px-2 bg-panel2/40 text-xs shrink-0"
          onKeyDown={handleTabListKeyDown}
          aria-label={t('Plotter sections')}
        >
          <PlotterTabButton id="home" active={tab === 'home'} onClick={() => setTab('home')} icon={<Scissors size={12} aria-hidden="true" />} label={t('Cutting')} />
          <PlotterTabButton id="output" active={tab === 'output'} onClick={() => setTab('output')} icon={<Eye size={12} aria-hidden="true" />} label={t('Job & output')} />
          <PlotterTabButton id="cut" active={tab === 'cut'} onClick={() => setTab('cut')} icon={<SlidersHorizontal size={12} aria-hidden="true" />} label={t('Cut settings')} />
          <PlotterTabButton id="calibrate" active={tab === 'calibrate'} onClick={() => setTab('calibrate')} icon={<FlaskConical size={12} aria-hidden="true" />} label={t('Calibrate & test')} />
          <PlotterTabButton id="machine" active={tab === 'machine'} onClick={() => setTab('machine')} icon={<Usb size={12} aria-hidden="true" />} label={t('Machine & debug')} />
        </div>

        {/* Scrollable middle — ONE section pane mounts at a time; the job
            summary rows and the output action row at the bottom stay pinned
            (short-window layout). */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* ---- Home pane: the main line — placement picture, material,
              speed / force, copies, Start. ---- */}
          {tab === 'home' && (
          <div role="tabpanel" aria-labelledby="plotter-tab-home" data-plotter-pane="home">
            <PlotterHomePane
              opts={opts}
              setOpts={setOpts}
              format={format}
              previewPaths={previewPaths}
              paperHeightMm={canvasPaperHeightMm}
              materialWidthMm={materialWidthMm}
              docHeightMm={docHeightMm}
              docWidthMm={docWidthMm}
              stats={stats}
              canSend={canSend}
              busy={busy}
              showOnCanvas={showOnCanvas}
              setShowOnCanvas={setShowOnCanvas}
              onOpenTab={setTab}
              onOpenCutContour={() => { useEditor.getState().setModal('showPlotter', false); useEditor.getState().setModal('showCutContour', true); }}
              onTestCut={() => { void testCut(); }}
              onMoveHead={() => focusInMachine('plotter-jog-card', 'plotter-connect-primary')}
              materialLibrary={materialLibrary}
              materialId={materialId}
              applyMaterial={applyMaterial}
              recordsVersion={recordsVersion}
              onRecutRecord={(rec) => { void recutRecord(rec); }}
              onResumeRecord={(rec, from) => { void resumeRecord(rec, from); }}
              onDeleteRecord={(id) => { deleteCutRecord(id); setRecordsVersion(v => v + 1); }}
              onClearRecords={() => { clearCutRecords(); setRecordsVersion(v => v + 1); }}
            />
          </div>
          )}
          {/* ---- Cut pane: material / speed / blade / strategy ---- */}
          {tab === 'cut' && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-3 px-4 py-4 text-xs content-start" role="tabpanel" aria-labelledby="plotter-tab-cut" data-plotter-pane="cut">
            <div className="col-span-2">
              <Field label={t('Material')}>
                <div className="input-num mb-1 flex items-center gap-1.5 px-2 py-1 focus-within:border-accent2">
                  <Search size={12} className="text-muted shrink-0" aria-hidden="true" />
                  <input
                    type="search"
                    className="flex-1 bg-transparent outline-hidden text-xs text-ink placeholder:text-muted/70 min-w-0"
                    placeholder={t('Search materials…')}
                    value={materialQuery}
                    onChange={(e) => setMaterialQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && filteredMaterials[0]) {
                        e.preventDefault();
                        applyMaterial(filteredMaterials[0].id);
                        return;
                      }
                      if (e.key === 'ArrowDown' && filteredMaterials[0]) {
                        e.preventDefault();
                        requestAnimationFrame(() => document.getElementById(`plotter-material-${filteredMaterials[0].id}`)?.focus());
                        return;
                      }
                      if (e.key === 'Escape' && materialQuery) {
                        e.preventDefault();
                        e.stopPropagation();
                        setMaterialQuery('');
                      }
                    }}
                    aria-label={t('Search materials…')}
                    title={`${t('Press Enter to use first search result')} · ${t('Press Arrow Down to focus material list')}`}
                  />
                  <span className="text-[10px] text-muted tabular-nums shrink-0" aria-live="polite">
                    {normalizedMaterialQuery ? `${filteredMaterials.length} / ${materialLibrary.length} ${t('matches')}` : `${materialLibrary.length} ${t('materials')}`}
                  </span>
                  {materialQuery && (
                    <div
                      className="flex items-center gap-1.5 shrink-0"
                      role="toolbar"
                      aria-label={t('Material search actions')}
                      title={t('Use arrow keys to review material search actions')}
                      onKeyDown={handleMaterialSearchActionKeys}
                    >
                      <button
                        type="button"
                        className="text-[10px] text-muted hover:text-ink underline-offset-2 hover:underline transition-colors shrink-0 disabled:opacity-40 disabled:hover:no-underline"
                        data-material-search-action
                        onClick={() => { if (filteredMaterials[0]) applyMaterial(filteredMaterials[0].id); }}
                        disabled={filteredMaterials.length === 0}
                        title={t('Use first search result')}
                      >
                        {t('Use First')}
                      </button>
                      <button
                        type="button"
                        className="text-[10px] text-muted hover:text-ink underline-offset-2 hover:underline transition-colors shrink-0"
                        data-material-search-action
                        onClick={() => setMaterialQuery('')}
                        title={t('Clear search')}
                      >
                        {t('Clear search')}
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={`mb-1 w-full rounded border px-2 py-1 text-left text-xs transition ${materialId === '' ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                  onClick={() => setMaterialId('')}
                  aria-pressed={materialId === ''}
                >
                  {t('Custom / manual')}
                </button>
                {selectedMaterial && (
                  <div className="mb-1 rounded border border-accent2/40 bg-accent2/10 px-2 py-1 text-[11px] text-accent2">
                    {t('Current material hidden by search')}: {t(selectedMaterial.label)}
                  </div>
                )}
                <div id="plotter-material-review-status" className="sr-only" aria-live="polite">
                  {reviewedMaterial
                    ? `${t('Reviewing')} ${t(reviewedMaterial.label)} ${reviewedMaterialIndex + 1} / ${filteredMaterials.length}. ${t('Use arrow keys to review material presets')}`
                    : t('No materials found.')}
                </div>
                <div
                  className="grid grid-cols-2 gap-1 max-h-36 overflow-y-auto rounded border border-border bg-panel2 p-1"
                  role="listbox"
                  aria-label={t('Material presets')}
                  aria-describedby="plotter-material-review-status"
                  title={t('Use arrow keys to review material presets')}
                  onKeyDown={handleMaterialPresetKeys}
                >
                  {filteredMaterials.map((material) => {
                    const active = materialId === material.id;
                    return (
                      <div key={material.id} className="relative" role="presentation">
                        <button
                          id={`plotter-material-${material.id}`}
                          type="button"
                          data-material-option
                          role="option"
                          aria-selected={active}
                          className={`w-full rounded-md border px-2 py-1 text-left transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel hover:text-ink hover:border-accent2/60 text-muted'} ${material.userMaterial ? 'pr-6' : ''}`}
                          onClick={() => applyMaterial(material.id)}
                          title={material.note}
                        >
                          <span className="block text-xs font-medium">
                            {material.userMaterial && (
                              <span
                                className="mr-1 inline-block rounded-sm border border-accent2/50 bg-accent2/10 px-1 text-[9px] font-normal leading-4 text-accent2 align-middle"
                                title={t('User material')}
                              >
                                {t('User')}
                              </span>
                            )}
                            {t(material.label)}
                          </span>
                          <span className="mt-0.5 block text-[10px] leading-tight opacity-80">
                            {material.feedRate} {t('Feed rate')} · {material.force} {t('Force')} · {material.speed} {t('Speed')} · {material.overcut} mm {t('Overcut')}{material.mirror ? ` · ${t('Mirror')}` : ''}{material.bladeAngleDeg ? ` · ${material.bladeAngleDeg}° ${t('blade')}` : ''}{(material.passes ?? 1) > 1 ? ` · ${material.passes} ${t('passes')}` : ''}
                          </span>
                        </button>
                        {material.userMaterial && (
                          <button
                            type="button"
                            className="absolute top-1 right-1 rounded-sm p-0.5 text-muted/70 hover:text-danger transition-colors"
                            aria-label={`${t('Delete material')}: ${material.label}`}
                            title={`${t('Delete material')}: ${material.label}`}
                            onClick={() => { void removeUserMaterial(material.id, material.label); }}
                          >
                            <Trash2 size={10} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {/* User material library actions — save the current setup as
                    a named card, import/export the library as JSON. */}
                <div className="mt-1 flex items-center gap-1">
                  <input
                    type="text"
                    className="input-num min-w-0 flex-1 py-1! px-2! text-[11px]!"
                    placeholder={t('Material name')}
                    value={newMaterialName}
                    onChange={(e) => setNewMaterialName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        saveCurrentUserMaterial();
                      }
                    }}
                    aria-label={t('Material name')}
                    title={t('Name for the saved material card.')}
                  />
                  <span
                    className="inline-flex shrink-0 items-center gap-1"
                    role="toolbar"
                    aria-label={t('User material actions')}
                    title={t('Use arrow keys to review material actions')}
                    onKeyDown={handleMaterialManageKeys}
                  >
                    <button
                      type="button"
                      data-material-manage-action
                      className="btn flex items-center gap-1 py-1! px-1.5! text-[10px]!"
                      onClick={saveCurrentUserMaterial}
                      title={t('Save the current machine settings as a reusable material card.')}
                    >
                      <Save size={11} aria-hidden="true" />{t('Save as material')}
                    </button>
                    <button
                      type="button"
                      data-material-manage-action
                      className="btn flex items-center gap-1 py-1! px-1.5! text-[10px]!"
                      onClick={importMaterials}
                      title={t('Import material cards from a JSON file (shared library).')}
                    >
                      <Upload size={11} aria-hidden="true" />{t('Import')}
                    </button>
                    <button
                      type="button"
                      data-material-manage-action
                      className="btn flex items-center gap-1 py-1! px-1.5! text-[10px]!"
                      onClick={exportMaterials}
                      title={t('Export your material cards as a JSON file to share or back up.')}
                    >
                      <Download size={11} aria-hidden="true" />{t('Export')}
                    </button>
                  </span>
                </div>
                {normalizedMaterialQuery && filteredMaterials.length === 0 && (
                  <div className="type-caption mt-1 flex flex-col items-start gap-2">
                    <span>{t('No materials found.')}</span>
                    <button
                      type="button"
                      className="btn py-1! px-2! text-[10px]"
                      onClick={() => setMaterialQuery('')}
                    >
                      {t('Clear search')}
                    </button>
                  </div>
                )}
              </Field>
            </div>
            {/* ---- Speed group: feed / travel rates with preset chips. ---- */}
            <div className="col-span-2 field-label">{t('Speed')}</div>
            <Field label={`${t('Feed rate')} (${opts.unit}/min)`}>
              <input type="number" className="input-num" value={opts.feedRate} onChange={(e) => setOpts({ ...opts, feedRate: +e.target.value })} />
              <div
                className="grid grid-cols-4 gap-1 mt-1"
                role="group"
                aria-label={t('Feed rate presets')}
                aria-describedby="plotter-feed-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, FEED_RATE_PRESETS.map(String), `${opts.feedRate}`, (value) => setOpts({ ...opts, feedRate: Number(value) }), (_value, button) => setReviewedFeedPreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-feed-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedFeedPreset || `${t('Feed rate')} ${opts.feedRate} ${opts.unit}/min`}`}
                </span>
                {FEED_RATE_PRESETS.map((value) => {
                  const active = Math.abs(opts.feedRate - value) < 0.001;
                  const review = `${t('Feed rate')} ${value} ${opts.unit}/min`;
                  return (
                    <button
                      key={value}
                      type="button"
                      data-value={`${value}`}
                      data-review={review}
                      className={`rounded border px-1 py-0.5 text-[10px] transition-colors ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                      onFocus={(event) => setReviewedFeedPreset(event.currentTarget.dataset.review ?? '')}
                      onClick={() => setOpts({ ...opts, feedRate: value })}
                      title={`${t('Set feed rate to')} ${value} ${opts.unit}/min`}
                      aria-pressed={active}
                    >
                      {value}
                    </button>
                  );
                })}
              </div>
            </Field>
            <Field label={`${t('Travel rate')} (${opts.unit}/min)`}>
              <input type="number" className="input-num" value={opts.travelRate} onChange={(e) => setOpts({ ...opts, travelRate: +e.target.value })} />
              <div
                className="grid grid-cols-4 gap-1 mt-1"
                role="group"
                aria-label={t('Travel rate presets')}
                aria-describedby="plotter-travel-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, TRAVEL_RATE_PRESETS.map(String), `${opts.travelRate}`, (value) => setOpts({ ...opts, travelRate: Number(value) }), (_value, button) => setReviewedTravelPreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-travel-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedTravelPreset || `${t('Travel rate')} ${opts.travelRate} ${opts.unit}/min`}`}
                </span>
                {TRAVEL_RATE_PRESETS.map((value) => {
                  const active = Math.abs(opts.travelRate - value) < 0.001;
                  const review = `${t('Travel rate')} ${value} ${opts.unit}/min`;
                  return (
                    <button
                      key={value}
                      type="button"
                      data-value={`${value}`}
                      data-review={review}
                      className={`rounded border px-1 py-0.5 text-[10px] transition-colors ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                      onFocus={(event) => setReviewedTravelPreset(event.currentTarget.dataset.review ?? '')}
                      onClick={() => setOpts({ ...opts, travelRate: value })}
                      title={`${t('Set travel rate to')} ${value} ${opts.unit}/min`}
                      aria-pressed={active}
                    >
                      {value}
                    </button>
                  );
                })}
              </div>
            </Field>
            <div className="col-span-2">
              <div className="field-label mb-1!">{t('Cut strategy')}</div>
              <div
                className="grid grid-cols-4 gap-1"
                role="group"
                aria-label={t('Cut strategy')}
                aria-describedby="plotter-cut-strategy-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={handleCutStrategyKeys}
              >
                <span id="plotter-cut-strategy-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedCutStrategy || `${t('Cut strategy')} · ${CUT_STRATEGY_OPTIONS.filter(option => opts[option.key]).map(option => t(option.label)).join(' · ') || t('None')}`}`}
                </span>
                {CUT_STRATEGY_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const active = opts[option.key];
                  const review = `${t(option.label)} · ${active ? t('on') : t('off')}`;
                  return (
                    <button
                      key={option.key}
                      type="button"
                      data-value={option.key}
                      data-review={review}
                      className={`inline-flex items-center justify-center gap-1 rounded-md border px-2 py-1 text-[11px] leading-tight transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                      onFocus={(event) => setReviewedCutStrategy(event.currentTarget.dataset.review ?? '')}
                      onClick={() => setOpts({ ...opts, [option.key]: !active } as PlotterOptions)}
                      title={t(option.title)}
                      aria-pressed={active}
                    >
                      <Icon size={13} aria-hidden="true" />
                      {t(option.label)}
                    </button>
                  );
                })}
              </div>
              {format === 'hpgl' && opts.dialect === 'roland-camm' && (
                <label className="mt-1 flex items-center gap-1.5 text-[10px] text-muted cursor-pointer" title={t('Feed the sheet out after the job finishes (Roland !PG). Turn off to nest several jobs on one piece of material.')}>
                  <input
                    type="checkbox"
                    checked={opts.ejectAfter}
                    onChange={(e) => setOpts({ ...opts, ejectAfter: e.target.checked })}
                  />
                  {t('Eject sheet after job (!PG)')}
                </label>
              )}
            </div>
            {/* ARMS optical registration (print & cut) — Graphtec FC/CE only.
                The section stays visible on other dialects (disabled, with
                the reason) so the feature is discoverable; generate/save
                guard the mismatch with a toast via safeGenerate. */}
            <div className="col-span-2 rounded border border-border bg-panel2/60 px-2 py-1.5">
              <label
                className={`flex items-center gap-1.5 text-[11px] ${armsAvailable ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                title={t('Emit the ARMS registration block so a Graphtec FC/CE cutter optically locates the printed marks before cutting.')}
              >
                <input
                  type="checkbox"
                  checked={armsEnabled && !!opts.arms}
                  disabled={!armsAvailable}
                  onChange={(e) => {
                    setArmsEnabled(e.target.checked);
                    setOpts(o => (e.target.checked
                      ? { ...o, arms: o.arms ?? { ...DEFAULT_ARMS } }
                      : { ...o, arms: undefined }));
                  }}
                />
                {t('ARMS registration (print & cut)')}
              </label>
              {!armsAvailable && (
                <div className="mt-1 text-[10px] text-muted leading-snug">
                  {t('ARMS registration marks require the Graphtec dialect.')}
                </div>
              )}
              {armsEnabled && opts.arms && (
                <div className={`mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] ${armsActive ? '' : 'opacity-60'}`}>
                  <label className="flex items-center gap-1 text-muted" title={t('ARMS mark arm length in mm (4–20).')}>
                    <span>{t('Arm')}</span>
                    <input
                      type="number" min={4} max={20} step={0.5} value={opts.arms.armMm} disabled={!armsActive}
                      onChange={(e) => setOpts(o => o.arms ? { ...o, arms: { ...o.arms, armMm: Math.min(20, Math.max(4, parseFloat(e.target.value) || DEFAULT_ARMS.armMm)) } } : o)}
                      className="input-num w-12! py-0.5! text-[10px]! text-center"
                      aria-label={t('ARMS arm length (mm)')}
                    />
                    <span>mm</span>
                  </label>
                  <span className="inline-flex items-center gap-0.5" role="group" aria-label={t('ARMS mark type')}>
                    {([1, 2] as const).map((type) => (
                      <button
                        key={type}
                        type="button"
                        disabled={!armsActive}
                        className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${opts.arms?.type === type ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink'}`}
                        onClick={() => setOpts(o => o.arms ? { ...o, arms: { ...o.arms, type } } : o)}
                        aria-pressed={opts.arms?.type === type}
                        title={type === 1 ? t('Circle marks (TB52 type 1).') : t('Square marks (TB52 type 2) — printed as four inward corner L-brackets. Default.')}
                      >
                        {type === 1 ? t('1 (circle)') : t('2 (square)')}
                      </button>
                    ))}
                  </span>
                  <label className="flex items-center gap-1 text-muted" title={t('Expected ARMS mark rectangle width in mm.')}>
                    <span>{t('Rect')}</span>
                    <input
                      type="number" min={1} max={10000} value={opts.arms.rectW} disabled={!armsActive}
                      onChange={(e) => setOpts(o => o.arms ? { ...o, arms: { ...o.arms, rectW: Math.max(1, parseFloat(e.target.value) || DEFAULT_ARMS.rectW) } } : o)}
                      className="input-num w-12! py-0.5! text-[10px]! text-center"
                      aria-label={t('ARMS rectangle width (mm)')}
                    />
                    <span>×</span>
                    <input
                      type="number" min={1} max={10000} value={opts.arms.rectH} disabled={!armsActive}
                      onChange={(e) => setOpts(o => o.arms ? { ...o, arms: { ...o.arms, rectH: Math.max(1, parseFloat(e.target.value) || DEFAULT_ARMS.rectH) } } : o)}
                      className="input-num w-12! py-0.5! text-[10px]! text-center"
                      aria-label={t('ARMS rectangle height (mm)')}
                    />
                    <span>mm</span>
                  </label>
                  <button
                    type="button"
                    className="btn py-0.5! px-1.5! text-[10px]!"
                    onClick={fillArmsRectFromJob}
                    disabled={!armsActive}
                    title={t('Fill the ARMS mark rectangle from the current job bounding box.')}
                  >
                    {t('Auto')}
                  </button>
                </div>
              )}
            </div>
            {/* ---- Blade group: overcut / blade offset with preset chips. ---- */}
            <div className="col-span-2 field-label">{t('Blade')}</div>
            <Field label={`${t('Overcut')} (mm)`}>
              <input
                type="number" step={0.05} min={0} max={5} className="input-num"
                value={opts.overcutMm}
                onChange={(e) => setOpts({ ...opts, overcutMm: Math.max(0, parseFloat(e.target.value) || 0) })}
                title={t('Extend closed cuts slightly past the start so corners fully release.')}
              />
              <div
                className="grid grid-cols-6 gap-1 mt-1"
                role="group"
                aria-label={t('Overcut presets')}
                aria-describedby="plotter-overcut-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, OVERCUT_PRESETS_MM.map(String), `${opts.overcutMm}`, (value) => setOpts({ ...opts, overcutMm: Number(value) }), (_value, button) => setReviewedOvercutPreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-overcut-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedOvercutPreset || `${t('Overcut')} ${opts.overcutMm} mm`}`}
                </span>
                {OVERCUT_PRESETS_MM.map((value) => {
                  const review = `${t('Overcut')} ${value} mm`;
                  return (
                  <button
                    key={value}
                    type="button"
                    data-value={`${value}`}
                    data-review={review}
                    className={`btn py-1! px-1! text-[10px]! ${Math.abs(opts.overcutMm - value) < 0.001 ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                    onFocus={(event) => setReviewedOvercutPreset(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setOpts({ ...opts, overcutMm: value })}
                    aria-pressed={Math.abs(opts.overcutMm - value) < 0.001}
                    title={t('Apply overcut preset')}
                  >
                    {value.toFixed(value === 1 ? 0 : 1)}
                  </button>
                  );
                })}
              </div>
            </Field>
            <Field label={`${t('Blade offset')} (mm)`}>
              <input
                type="number" step={0.05} min={0} max={5} className="input-num"
                value={bladeOffsetMm}
                onChange={(e) => setOpts({ ...opts, bladeOffsetMm: Math.min(5, Math.max(0, parseFloat(e.target.value) || 0)) })}
                title={t('Drag-knife swivel compensation — 0.25 mm typical for a 45° blade')}
              />
              <div
                className="grid grid-cols-3 gap-1 mt-1"
                role="group"
                aria-label={t('Blade offset presets')}
                aria-describedby="plotter-blade-offset-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, BLADE_OFFSET_PRESETS_MM.map(String), `${bladeOffsetMm}`, (value) => setOpts({ ...opts, bladeOffsetMm: Number(value) }), (_value, button) => setReviewedBladeOffsetPreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-blade-offset-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedBladeOffsetPreset || `${t('Blade offset')} ${bladeOffsetMm} mm`}`}
                </span>
                {BLADE_OFFSET_PRESETS_MM.map((value) => {
                  const active = Math.abs(bladeOffsetMm - value) < 0.001;
                  const review = `${t('Blade offset')} ${value} mm`;
                  return (
                    <button
                      key={value}
                      type="button"
                      data-value={`${value}`}
                      data-review={review}
                      className={`rounded border px-1 py-0.5 text-[10px] transition-colors ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                      onFocus={(event) => setReviewedBladeOffsetPreset(event.currentTarget.dataset.review ?? '')}
                      onClick={() => setOpts({ ...opts, bladeOffsetMm: value })}
                      title={`${t('Set blade offset to')} ${value} mm`}
                      aria-pressed={active}
                    >
                      {value === 0 ? '0' : `${value}`}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 text-[10px] text-muted leading-tight">
                {t('Drag-knife swivel compensation — 0.25 mm typical for a 45° blade')}
              </div>
            </Field>
            <div className="col-span-2">
              <div className="field-label mb-1!">{t('Drift compensation')}</div>
              <div
                className="grid grid-cols-2 gap-2"
                role="group"
                aria-label={t('Drift compensation')}
                title={t('Corrects progressive print-and-cut drift (cuts true at the top, drifting toward the bottom): measure a test cut at the top and bottom of the page and enter the offsets. Cut coordinates shift by the interpolated opposite; registration marks stay fixed.')}
              >
                <label className="block">
                  <span className="sr-only">{t('Top drift X (mm)')}</span>
                  <input
                    type="number" step={0.1} min={-20} max={20} className="input-num"
                    aria-label={t('Top drift X (mm)')}
                    title={t('How far the TOP test cut landed right/down of its target.')}
                    value={drift.topDxMm}
                    onChange={(e) => setDriftField('topDxMm', e.target.value)}
                  />
                  <div className="mt-0.5 text-[10px] text-muted">{t('Top drift X (mm)')}</div>
                </label>
                <label className="block">
                  <span className="sr-only">{t('Top drift Y (mm)')}</span>
                  <input
                    type="number" step={0.1} min={-20} max={20} className="input-num"
                    aria-label={t('Top drift Y (mm)')}
                    title={t('How far the TOP test cut landed right/down of its target.')}
                    value={drift.topDyMm}
                    onChange={(e) => setDriftField('topDyMm', e.target.value)}
                  />
                  <div className="mt-0.5 text-[10px] text-muted">{t('Top drift Y (mm)')}</div>
                </label>
                <label className="block">
                  <span className="sr-only">{t('Bottom drift X (mm)')}</span>
                  <input
                    type="number" step={0.1} min={-20} max={20} className="input-num"
                    aria-label={t('Bottom drift X (mm)')}
                    title={t('How far the BOTTOM test cut landed right/down of its target.')}
                    value={drift.bottomDxMm}
                    onChange={(e) => setDriftField('bottomDxMm', e.target.value)}
                  />
                  <div className="mt-0.5 text-[10px] text-muted">{t('Bottom drift X (mm)')}</div>
                </label>
                <label className="block">
                  <span className="sr-only">{t('Bottom drift Y (mm)')}</span>
                  <input
                    type="number" step={0.1} min={-20} max={20} className="input-num"
                    aria-label={t('Bottom drift Y (mm)')}
                    title={t('How far the BOTTOM test cut landed right/down of its target.')}
                    value={drift.bottomDyMm}
                    onChange={(e) => setDriftField('bottomDyMm', e.target.value)}
                  />
                  <div className="mt-0.5 text-[10px] text-muted">{t('Bottom drift Y (mm)')}</div>
                </label>
              </div>
              {driftPreview && (
                <div className="mt-1 text-[10px] text-muted leading-tight" aria-live="polite">
                  {t('Correction preview (mm) — top / middle / bottom')}:{' '}
                  {driftPreview.top.dxMm.toFixed(2)} / {driftPreview.middle.dxMm.toFixed(2)} / {driftPreview.bottom.dxMm.toFixed(2)} X · {' '}
                  {driftPreview.top.dyMm.toFixed(2)} / {driftPreview.middle.dyMm.toFixed(2)} / {driftPreview.bottom.dyMm.toFixed(2)} Y
                </div>
              )}
            </div>
          </div>
          )}

          {/* ---- Output pane: preview / colours / layers / job prep ---- */}
          {tab === 'output' && (
          <div className="flex flex-col px-4 py-4 text-xs" role="tabpanel" aria-labelledby="plotter-tab-output" data-plotter-pane="output">
            {/* Print → cut: the loaded printed sheet, or the next one waiting. */}
            {printSheet ? (
              <div
                className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-[#ff2e9a]/50 bg-[#ff2e9a]/10 px-2 py-1.5 text-[11px]"
                data-print-sheet="loaded"
                role="status"
              >
                <Scissors size={11} aria-hidden="true" className="text-[#ff2e9a]" />
                <span className="font-medium text-ink">{tf('Cutting the printed sheet “{label}”', { label: printSheet.label || t('Untitled') })}</span>
                <span className="text-muted">
                  · {tf('{n} paths lined up on a {w} × {h} mm mark rectangle', { n: printSheet.sheet.cuts.length, w: printSheet.sheet.markRect.w, h: printSheet.sheet.markRect.h })}
                  {printSheet.sheet.arms ? ` · ${t('ARMS 4-mark')}` : ''}
                </span>
                <div className="flex-1" />
                <button
                  type="button"
                  className="btn py-0.5! px-1.5! text-[10px]!"
                  onClick={() => {
                    const prev = printSheet.prev;
                    setPrintSheet(null);
                    if (prev) setOpts((o) => ({ ...o, ...prev })); // the operator's own placement and length again
                    refreshPending();
                  }}
                  title={t('Go back to the cut paths on the canvas.')}
                >
                  {t('Use canvas cut paths instead')}
                </button>
              </div>
            ) : pendingSheets.length > 0 && (
              <div
                className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-accent2/50 bg-accent2/10 px-2 py-1.5 text-[11px]"
                data-print-sheet="pending"
                role="status"
              >
                <Scissors size={11} aria-hidden="true" className="text-accent2" />
                <span className="font-medium text-ink">{t('A printed sheet is waiting to be cut')}</span>
                <span className="text-muted">
                  · {pendingSheets[0].label || t('Untitled')}
                  {pendingSheets.length > 1 ? tf(' · {n} more in Printer Manager', { n: pendingSheets.length - 1 }) : ''}
                </span>
                <div className="flex-1" />
                <button
                  type="button"
                  className="btn-primary py-0.5! px-1.5! text-[10px]! flex items-center gap-1"
                  onClick={() => adoptPrintSheet(pendingSheets[0].id)}
                  title={t('Line the job up on the marks this sheet was printed with.')}
                >
                  {t('Cut this sheet')}
                </button>
              </div>
            )}
            <div className="flex items-center justify-between mb-1.5">
              <div>
                <div className="field-label mb-1">{t('Graphical cut preview')}</div>
                <div role="tablist" className="flex gap-1 text-[11px]" onKeyDown={handlePreviewTabsKeyDown} aria-label={t('Plotter preview modes')}>
                  <PreviewTab id="outline" active={previewMode === 'outline'} onClick={() => setPreview('outline')} icon={<Eye size={11} aria-hidden="true" />} label={t('Outline')} />
                  <PreviewTab id="code" active={previewMode === 'code'} onClick={() => setPreview('code')} icon={<Code2 size={11} aria-hidden="true" />} label={t('Code')} />
                </div>
              </div>
              {cutPathCount > 0 && (
                <span className="flex items-center gap-1 text-[10px] text-[#ff2e9a]" title={t('Output will use cut paths instead of canvas SVG.')}>
                  <Scissors size={10} aria-hidden="true" />
                  {cutPathCount} {t('cut paths')}
                </span>
              )}
            </div>

            {previewMode === 'outline' ? (
              <>
              <CutPreview
                cutPaths={previewPaths}
                showPrint={showPrint}
                mirror={opts.mirror}
                showOrder={showOrder}
                showStart={showStart}
                showDims={showDims}
                simulate={simulate}
                feedMmMin={opts.unit === 'mm' ? opts.feedRate : opts.feedRate * 25.4}
                travelMmMin={opts.unit === 'mm' ? opts.travelRate : opts.travelRate * 25.4}
                optimize={opts.optimize}
                etaSeconds={stats.physicsSeconds ?? stats.seconds}
                className="w-full h-56 bg-panel2 border border-border rounded-sm"
              />

              {/* Colour legend for the preview overlays. */}
              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9px] text-muted">
                <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 border-t-2 border-dashed border-[#ff2e9a]" aria-hidden="true" />{t('Cut line')}</span>
                <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 border-t-2 border-[#ff9a1f]" aria-hidden="true" />{t('Positioning marks')}</span>
                <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 border-t-2 border-[#22d3ee]" aria-hidden="true" />{t('Order / start / dims')}</span>
                <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3 border-t-2 border-[#4ade80]" aria-hidden="true" />{t('START point')}</span>
              </div>
              </>
            ) : (
              <div className="flex flex-col gap-1.5 min-h-0">
                <div className="flex items-center gap-1" role="group" aria-label={t('Code view modes')}>
                  {CODE_VIEW_OPTIONS.map(option => (
                    <button
                      key={option.value}
                      type="button"
                      data-value={option.value}
                      className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${codeView === option.value ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink'}`}
                      onClick={() => setCodeView(option.value)}
                      aria-pressed={codeView === option.value}
                      title={t(option.title)}
                    >
                      {t(option.label)}
                    </button>
                  ))}
                </div>
                {codeView === 'raw' && (
                  <pre className="bg-panel2 border border-border rounded-sm p-2 h-44 overflow-auto text-[10px] font-mono text-ink/85">
                    {code || t('(click Generate Preview)')}
                  </pre>
                )}
                {codeView === 'annotated' && (
                  <AnnotatedCode run={codeRun ?? EMPTY_RUN} unit={opts.unit} />
                )}
                {codeView === 'sim' && (
                  <MachineSim run={codeRun ?? EMPTY_RUN} unit={opts.unit} />
                )}
                {codeView !== 'sim' && <PreflightPanel lint={lint} unit={opts.unit} />}
                {codeView !== 'sim' && <WeedCheckPanel paths={activePaths} />}
              </div>
            )}

            {/* Job estimate — cut length, travel saved by ordering, time. */}
            {previewPaths.length > 0 && (
              <div className="flex items-center gap-3 mt-2 text-[10px] text-muted tabular-nums">
                <span className="flex items-center gap-1" title={t('Total blade-down distance')}>
                  <Ruler size={11} aria-hidden="true" />
                  {fmtMm(stats.cutLen)}
                </span>
                <span className="flex items-center gap-1" title={t('Pen-up travel between cuts')}>
                  <Route size={11} aria-hidden="true" />
                  {fmtMm(stats.travelLen)}
                </span>
                <span className="flex items-center gap-1" title={t('Estimated job time')}>
                  <Clock size={11} aria-hidden="true" />
                  ~{formatDuration(stats.seconds)}{physicsEtaLabel}
                </span>
                <span className="flex items-center gap-1">
                  <Scissors size={11} aria-hidden="true" />
                  {stats.paths}
                </span>
              </div>
            )}

            {/* Cut by colour — mute swatches to cut one colour of vinyl at a
                time. Reg marks / weed borders (colourless) always cut. */}
            {colors.length > 0 && (
              <div className="flex items-center gap-1.5 mt-2 text-[10px] flex-wrap">
                <span className="text-muted">{t('Cut by color')}:</span>
                <span
                  className="inline-flex items-center gap-1"
                  role="group"
                  aria-label={t('Cut by color quick actions')}
                  aria-describedby="plotter-color-action-review-status"
                  title={t('Use Left/Right arrows to switch options')}
                  onKeyDown={(event) => {
                    handleToolbarKeys(event, ['all', 'none', 'invert', 'next'] as const);
                    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                      requestAnimationFrame(() => setReviewedColorAction((document.activeElement as HTMLElement | null)?.dataset.review ?? ''));
                    }
                  }}
                >
                  <span id="plotter-color-action-review-status" className="sr-only" aria-live="polite">
                    {`${t('Reviewing')} ${reviewedColorAction || `${t('Cut by color')} · ${colorActionSummary}`}`}
                  </span>
                  <button
                    type="button"
                    data-value="all"
                    data-review={`${t('All colors')} · ${colors.length}/${colors.length} ${t('colors active')}`}
                    className={`btn px-1.5! py-0.5! text-[10px]! ${allColorsVisible ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                    onFocus={(event) => setReviewedColorAction(event.currentTarget.dataset.review ?? '')}
                    onClick={showAllColors}
                    aria-pressed={allColorsVisible}
                  >
                    {t('All colors')}
                  </button>
                  <button
                    type="button"
                    data-value="none"
                    data-review={`${t('No colors')} · 0/${colors.length} ${t('colors active')}`}
                    className={`btn px-1.5! py-0.5! text-[10px]! ${noColorsVisible ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                    onFocus={(event) => setReviewedColorAction(event.currentTarget.dataset.review ?? '')}
                    onClick={muteAllColors}
                    aria-pressed={noColorsVisible}
                  >
                    {t('No colors')}
                  </button>
                  <button
                    type="button"
                    data-value="invert"
                    data-review={`${t('Invert')} · ${colors.length - visibleColors.length}/${colors.length} ${t('colors active')}`}
                    className="btn px-1.5! py-0.5! text-[10px]!"
                    onFocus={(event) => setReviewedColorAction(event.currentTarget.dataset.review ?? '')}
                    onClick={invertColors}
                  >
                    {t('Invert')}
                  </button>
                  <button
                    type="button"
                    data-value="next"
                    data-review={`${t('Next color')} · ${nextColorLabel || t('None')}`}
                    className={`btn px-1.5! py-0.5! text-[10px]! ${activeSoloColor ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                    onFocus={(event) => setReviewedColorAction(event.currentTarget.dataset.review ?? '')}
                    onClick={nextColor}
                    aria-pressed={!!activeSoloColor}
                    title={t('Solo next color')}
                  >
                    {t('Next color')}
                  </button>
                </span>
                {colors.map(c => {
                  const muted = mutedColors.has(c);
                  const solo = !muted && colors.every((color) => color === c || mutedColors.has(color));
                  return (
                    <span key={c} className="inline-flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => toggleColor(c)}
                        aria-pressed={!muted}
                        title={`${c}${muted ? ` (${t('muted')})` : ''}`}
                        className={`w-4 h-4 rounded-sm border transition-opacity ${muted ? 'opacity-25 border-border' : 'border-ink shadow-xs'}`}
                        style={{ background: c }}
                      />
                      <button
                        type="button"
                        aria-pressed={solo}
                        className={`px-1 h-4 rounded-sm border text-[9px] transition-colors ${solo ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                        onClick={() => soloColor(c)}
                        title={`${t('Cut only')} ${c}`}
                      >
                        {t('Only')}
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {/* Layers (multi-colour vinyl) — one job per colour, stacked
                bottom-first. Shared colourless geometry (regmarks, weed
                borders) rides every layer so the stack aligns (the
                layerJobs subset rule); mirror defaults to the global option
                with a per-row override (HTV carrier side per layer).
                Hidden entirely until the job has ≥2 vinyl colours. */}
            {layers.length >= 2 && (
              <div
                className="mt-2 rounded border border-border bg-panel2/60 px-2 py-1.5 text-[10px]"
                role="region"
                aria-label={t('Layers (multi-colour vinyl)')}
              >
                <div className="flex items-center gap-1.5">
                  <Layers size={12} aria-hidden="true" className="text-[#ff2e9a] shrink-0" />
                  <span className="font-medium text-ink">{t('Layers (multi-colour vinyl)')}</span>
                </div>
                <div className="mt-1 text-[10px] text-muted leading-snug">
                  {t('Layer alignment tolerance is ~0.5 mm — design a 0.5–1 mm trap so misregistration shows as overlap, not a gap.')}
                </div>
                <div className="mt-1 flex flex-col gap-1">
                  {layers.map((layer, i) => (
                    <div key={layer.color} data-plotter-layer={layer.color} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <button
                        type="button"
                        className="w-4 h-4 rounded-sm border border-ink shadow-xs shrink-0"
                        style={{ background: layer.color }}
                        onClick={() => soloColor(layer.color)}
                        title={`${t('Cut only')} ${layer.color}`}
                        aria-label={`${t('Cut only')} ${layer.color}`}
                      />
                      <span
                        className="px-1 rounded-sm border border-border text-muted tabular-nums"
                        title={t('Layer stacking order — layer 1 cuts first and sits at the bottom of the stack.')}
                      >
                        {layer.order === 1 ? `1 = ${t('bottom')}` : `${layer.order}`}
                      </span>
                      <span className="text-muted tabular-nums">{layer.cutCount} {t('paths')}</span>
                      <span className="text-muted tabular-nums">{Math.round(layer.areaMm2)} mm²</span>
                      <label
                        className="flex items-center gap-1 text-muted cursor-pointer"
                        title={t('Mirror this layer only (HTV carrier side)')}
                      >
                        <input
                          type="checkbox"
                          checked={layerMirror(layer.color)}
                          onChange={(e) => setLayerMirrorOverrides(prev => ({ ...prev, [layer.color]: e.target.checked }))}
                        />
                        {t('Mirror layer')}
                      </label>
                      <span className="flex-1" />
                      <button
                        type="button"
                        className="btn py-0.5! px-1.5! text-[10px]!"
                        onClick={() => { void sendLayer(layer); }}
                        disabled={busy}
                        title={`${t('Send')} ${t('Layer')} ${i + 1} (${layer.color})`}
                      >
                        {t('Send')}
                      </button>
                      <button
                        type="button"
                        className="btn py-0.5! px-1.5! text-[10px]!"
                        onClick={() => saveLayer(layer, i)}
                        disabled={busy}
                        title={`${t('Save')} ${t('Layer')} ${i + 1} (${layer.color})`}
                      >
                        {t('Save')}
                      </button>
                      <button
                        type="button"
                        className="btn py-0.5! px-1.5! text-[10px]!"
                        onClick={() => saveLayerDxf(layer, i)}
                        disabled={busy}
                        title={`${t('DXF')} ${t('Layer')} ${i + 1} (${layer.color})`}
                      >
                        {t('DXF')}
                      </button>
                    </div>
                  ))}
                </div>
                <div className="mt-1.5 flex items-center gap-1">
                  <button
                    type="button"
                    className="btn py-0.5! px-1.5! text-[10px]!"
                    onClick={() => { void sendAllLayers(); }}
                    disabled={busy}
                    title={t('Send every layer in stacking order, confirming between vinyl swaps.')}
                  >
                    {t('Send all layers')}
                  </button>
                  <button
                    type="button"
                    className="btn py-0.5! px-1.5! text-[10px]!"
                    onClick={saveAllLayers}
                    disabled={busy}
                    title={t('Save every layer as its own machine file.')}
                  >
                    {t('Save all layers')}
                  </button>
                  <button
                    type="button"
                    className="btn py-0.5! px-1.5! text-[10px]!"
                    onClick={saveAllLayersDxf}
                    disabled={busy}
                    title={t('Save every layer as its own DXF file.')}
                  >
                    {t('Save all (DXF)')}
                  </button>
                  <button
                    type="button"
                    className="btn py-0.5! px-1.5! text-[10px]!"
                    onClick={() => applyLayerTrap(t, trapMm)}
                    disabled={busy || trapPreviewCount === 0}
                    title={t('Offset every upper layer outward for an intentional overlap, so ~1 mm misregistration shows as overlap, not a gap.')}
                  >
                    {t('Trap layers')}
                  </button>
                  <span className="text-muted tabular-nums" aria-live="polite" title={t('paths will be offset')}>
                    {trapPreviewCount} {t('paths will be offset')}
                  </span>
                  <input
                    type="number" min={0.25} max={1.5} step={0.05} value={trapMm}
                    onChange={(e) => setTrapMm(Math.min(1.5, Math.max(0.25, parseFloat(e.target.value) || 0.5)))}
                    className="input-num w-11! py-0.5! text-[10px]! text-center"
                    aria-label={t('Trap overlap (mm)')}
                    title={t('Trap overlap (mm)')}
                  />
                  <span>mm</span>
                </div>
              </div>
            )}

            {/* Preview controls — print overlay / order / simulate toggles
                (code mode: generate / preflight / load). */}
            <div className="flex items-center gap-2 mt-2 text-[10px]">
              {previewMode === 'outline' && (
                <span
                  className="inline-flex items-center gap-1"
                  role="group"
                  aria-label={t('Plotter preview toggles')}
                  aria-describedby="plotter-preview-toggle-review-status"
                  title={t('Use Left/Right arrows to switch options')}
                  onKeyDown={(event) => {
                    handleToolbarKeys(event, ['print', 'order', 'simulate', 'start', 'dims'] as const);
                    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                      requestAnimationFrame(() => setReviewedPreviewToggle((document.activeElement as HTMLElement | null)?.dataset.review ?? ''));
                    }
                  }}
                >
                  <span id="plotter-preview-toggle-review-status" className="sr-only" aria-live="polite">
                    {`${t('Reviewing')} ${reviewedPreviewToggle || `${t('Plotter preview toggles')} · ${t('Show print')} ${showPrint ? t('on') : t('off')} · ${t('Cut order')} ${showOrder ? t('on') : t('off')} · ${t('Simulate')} ${simulate ? t('on') : t('off')} · ${t('Start mark')} ${showStart ? t('on') : t('off')} · ${t('Dimensions')} ${showDims ? t('on') : t('off')}`}`}
                  </span>
                  <button
                    type="button"
                    data-value="print"
                    data-review={`${t('Show print')} · ${showPrint ? t('on') : t('off')}`}
                    className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${showPrint ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                    onFocus={(event) => setReviewedPreviewToggle(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setShowPrint(!showPrint)}
                    title={t('Overlay the printed artwork behind the cut lines.')}
                    aria-pressed={showPrint}
                  >
                    <ImageIcon size={11} aria-hidden="true" />
                    {t('Show print')}
                  </button>
                  <button
                    type="button"
                    data-value="order"
                    data-review={`${t('Cut order')} · ${showOrder ? t('on') : t('off')}`}
                    className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${showOrder ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                    onFocus={(event) => setReviewedPreviewToggle(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setShowOrder(!showOrder)}
                    title={t('Number the cut paths in travel order with a start arrow.')}
                    aria-pressed={showOrder}
                  >
                    <Route size={11} aria-hidden="true" />
                    {t('Cut order')}
                  </button>
                  <button
                    type="button"
                    data-value="simulate"
                    data-review={`${t('Simulate')} · ${simulate ? t('on') : t('off')}`}
                    className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${simulate ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                    onFocus={(event) => setReviewedPreviewToggle(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setSimulate(!simulate)}
                    title={t('Replay the optimized cut order as an animation paced by the feed rate.')}
                    aria-pressed={simulate}
                  >
                    <Play size={11} aria-hidden="true" />
                    {t('Simulate')}
                  </button>
                  <button
                    type="button"
                    data-value="start"
                    data-review={`${t('Start mark')} · ${showStart ? t('on') : t('off')}`}
                    className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${showStart ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                    onFocus={(event) => setReviewedPreviewToggle(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setShowStart(!showStart)}
                    title={t('Mark where the blade first touches the material (first path in cut order).')}
                    aria-pressed={showStart}
                  >
                    <Crosshair size={11} aria-hidden="true" />
                    {t('Start mark')}
                  </button>
                  <button
                    type="button"
                    data-value="dims"
                    data-review={`${t('Dimensions')} · ${showDims ? t('on') : t('off')}`}
                    className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${showDims ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                    onFocus={(event) => setReviewedPreviewToggle(event.currentTarget.dataset.review ?? '')}
                    onClick={() => setShowDims(!showDims)}
                    title={t('Frame the job with its W×H dimensions in mm.')}
                    aria-pressed={showDims}
                  >
                    <Ruler size={11} aria-hidden="true" />
                    {t('Dimensions')}
                  </button>
                </span>
              )}
              {previewMode === 'outline' && (
                <button
                  type="button"
                  id="plotter-show-on-canvas"
                  className={`inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 transition-colors ${showOnCanvas ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink hover:bg-panel2'}`}
                  aria-pressed={showOnCanvas}
                  onClick={() => { setShowOnCanvas(!showOnCanvas); }}
                  title={t('Overlay the cut lines, machine origin, material range and job size on the main canvas behind this dialog.')}
                >
                  <Layers size={11} aria-hidden="true" />
                  {t('Show on canvas')}
                </button>
              )}
              {previewMode === 'code' && (
                <>
                  <button type="button" className="btn py-1! text-[10px]!" onClick={generate}>{t('Generate Preview')}</button>
                  <button
                    type="button"
                    className={`btn py-1! text-[10px]! ${lint && !lint.ok ? 'border-warning text-warning' : lint ? 'border-success text-success' : ''}`}
                    onClick={() => runPreflight()}
                    title={t('Dry-run check of the machine code — catches empty jobs, plots taller than the page, negative coordinates, missing feed rates.')}
                  >
                    {t('Preflight')}
                  </button>
                  <button
                    type="button"
                    className="btn py-1! text-[10px]!"
                    onClick={() => { void loadCodeFile(); }}
                    title={t('Load an existing .plt / .hpgl / .gcode file to preflight, explain and replay it here — debug a third-party file before it touches the machine.')}
                  >
                    <FolderOpen size={11} aria-hidden="true" />{t('Load file…')}
                  </button>
                  {codeSource && (
                    <span className="flex items-center gap-1 rounded border border-accent2/40 bg-accent2/10 px-1.5 py-0.5 text-[10px] text-accent2">
                      {codeSource}
                      <button
                        type="button"
                        className="text-accent2/70 hover:text-accent2"
                        onClick={() => { setCode(''); setCodeSource(''); setLint(null); }}
                        title={t('Discard the loaded file and go back to generated code.')}
                        aria-label={t('Discard the loaded file and go back to generated code.')}
                      >
                        <X size={10} aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </>
              )}
            </div>

            {/* Job prep — weed grid / positioning marks / bridges / cleanup
                grouped under one caption (2026-11 reorg); the prep actions
                keep their single arrow-key roving toolbar. */}
            <div className="mt-3">
              <div className="field-label mb-1!">{t('Job prep')}</div>
              <span id="plotter-prep-action-review-status" className="sr-only" aria-live="polite">
                {`${t('Reviewing')} ${reviewedPrepAction || t('Plotter prep actions')}`}
              </span>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span className="flex items-center gap-0.5 text-muted" title={t('Weed grid dividers (rows × columns).')}>
                <input
                  type="number" min={0} max={20} value={weedRows}
                  onChange={(e) => setWeedRows(Math.max(0, parseInt(e.target.value, 10) || 0))}
                  className="input-num w-9! py-0.5! text-[10px]! text-center"
                  aria-label={t('Weed grid rows')}
                />
                <span>×</span>
                <input
                  type="number" min={0} max={20} value={weedCols}
                  onChange={(e) => setWeedCols(Math.max(0, parseInt(e.target.value, 10) || 0))}
                  className="input-num w-9! py-0.5! text-[10px]! text-center"
                  aria-label={t('Weed grid columns')}
                />
              </span>
              <span
                className="inline-flex items-center gap-1"
                role="group"
                aria-label={t('Weed grid presets')}
                aria-describedby="plotter-weed-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, WEED_GRID_PRESETS.map(preset => preset.value), activeWeedGridPreset, applyWeedGridPreset, (_value, button) => setReviewedWeedPreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-weed-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedWeedPreset || `${t('None')}: 0 × 0`}`}
                </span>
                {WEED_GRID_PRESETS.map((preset) => {
                  const active = weedRows === preset.rows && weedCols === preset.cols;
                  const review = `${t(preset.label)}: ${preset.rows} × ${preset.cols}`;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      data-value={preset.value}
                      data-review={review}
                      className={`btn py-1! px-1.5! text-[10px]! ${active ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                      onFocus={(event) => setReviewedWeedPreset(event.currentTarget.dataset.review ?? '')}
                      onClick={() => applyWeedGridPreset(preset.value)}
                      aria-pressed={active}
                      title={t('Apply weed grid preset')}
                    >
                      {t(preset.label)}
                    </button>
                  );
                })}
              </span>
              <span
                className="inline-flex flex-wrap items-center gap-1"
                role="toolbar"
                aria-label={t('Plotter prep actions')}
                aria-describedby="plotter-prep-action-review-status"
                title={t('Use arrow keys to review output prep actions')}
                onKeyDown={handlePrepActionKeys}
              >
                <span className="inline-flex items-center gap-0.5" role="group" aria-label={t('Positioning mark style')}>
                  {(['L', 'cross', 'square', 'circle'] as const).map((style) => (
                    <button
                      key={style}
                      type="button"
                      className={`rounded border px-1 py-0.5 text-[10px] transition-colors ${markStyle === style ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink'}`}
                      onClick={() => setMarkStyle(style)}
                      aria-pressed={markStyle === style}
                      title={t('Positioning mark style for the Add positioning marks action.')}
                    >
                      {style === 'L' ? 'L' : style === 'cross' ? '+' : style === 'square' ? '■' : '●'}
                    </button>
                  ))}
                  <input
                    type="number" min={2} max={40} value={markArm}
                    onChange={(e) => setMarkArm(Math.max(2, Math.min(40, parseFloat(e.target.value) || 10)))}
                    className="input-num w-10! py-0.5! text-[10px]! text-center"
                    aria-label={t('Mark size (mm)')}
                    title={t('Arm length for L/cross marks, side/diameter for square/circle marks.')}
                  />
                  {/* AIDCut's 水平 / 垂直偏移值: the marks' stand-off from the artwork. */}
                  <span
                    className="ml-1 inline-flex items-center gap-0.5 text-muted"
                    role="group"
                    aria-label={t('Mark gap from the artwork')}
                    title={t('How far the marks stand off the artwork — sideways and up-and-down (mm). 0 puts the L corners on its box.')}
                  >
                    <span aria-hidden="true">↔</span>
                    <input
                      type="number" min={0} max={100} step={0.5} value={markGapX}
                      onChange={(e) => setMarkGapX(Math.max(0, Math.min(100, +e.target.value || 0)))}
                      className="input-num w-10! py-0.5! text-[10px]! text-center"
                      aria-label={t('Mark gap X (mm)')}
                      data-testid="plotter-mark-gap-x"
                    />
                    <span aria-hidden="true">↕</span>
                    <input
                      type="number" min={0} max={100} step={0.5} value={markGapY}
                      onChange={(e) => setMarkGapY(Math.max(0, Math.min(100, +e.target.value || 0)))}
                      className="input-num w-10! py-0.5! text-[10px]! text-center"
                      aria-label={t('Mark gap Y (mm)')}
                      data-testid="plotter-mark-gap-y"
                    />
                  </span>
                </span>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Weed border')}
                  className="btn py-1! text-[10px]! flex items-center gap-1"
                  onClick={addWeedBorder}
                  onFocus={() => setReviewedPrepAction(t('Weed border'))}
                  title={t('Add a rectangular weed border around the whole job.')}
                >
                  <SquareDashed size={11} aria-hidden="true" />
                  {t('Weed border')}
                </button>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={hasRegmarks ? t('Redo marks') : t('Add positioning marks')}
                  className={`btn py-1! text-[10px]! flex items-center gap-1 ${hasRegmarks ? '' : 'text-[#ff9a1f]'}`}
                  onClick={addRegMarks}
                  onFocus={(event) => setReviewedPrepAction(event.currentTarget.dataset.plotterPrepActionReview ?? '')}
                  title={t('Add 4-corner positioning marks around the artwork.')}
                >
                  <Crosshair size={11} aria-hidden="true" />
                  {hasRegmarks ? t('Redo marks') : t('Add positioning marks')}
                </button>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Clear weed borders')}
                  className="btn py-1! text-[10px]! flex items-center gap-1"
                  onClick={clearWeedBorders}
                  onFocus={() => setReviewedPrepAction(t('Clear weed borders'))}
                  title={t('Clear weed borders')}
                >
                  <SquareDashed size={11} aria-hidden="true" />
                  {t('Clear weed borders')}
                </button>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Clear positioning marks')}
                  className="btn py-1! text-[10px]! flex items-center gap-1"
                  onClick={clearRegMarks}
                  onFocus={() => setReviewedPrepAction(t('Clear positioning marks'))}
                  title={t('Clear positioning marks')}
                >
                  <Crosshair size={11} aria-hidden="true" />
                  {t('Clear positioning marks')}
                </button>
                {cutPathCounts.outline > 0 && (
                  <button
                    type="button"
                    data-plotter-prep-action
                    data-plotter-prep-action-review={t('Clear contour')}
                    className="btn py-1! text-[10px]!"
                    onClick={() => clearCutPaths('outline')}
                    onFocus={() => setReviewedPrepAction(t('Clear contour'))}
                    title={t('Clear contour cut paths')}
                  >
                    {t('Clear contour')}
                  </button>
                )}
                {cutPathCounts.trace > 0 && (
                  <button
                    type="button"
                    data-plotter-prep-action
                    data-plotter-prep-action-review={t('Clear trace')}
                    className="btn py-1! text-[10px]!"
                    onClick={() => clearCutPaths('trace')}
                    onFocus={() => setReviewedPrepAction(t('Clear trace'))}
                    title={t('Clear traced cut paths')}
                  >
                    {t('Clear trace')}
                  </button>
                )}
                {cutPathCounts.regmark > 0 && (
                  <button
                    type="button"
                    data-plotter-prep-action
                    data-plotter-prep-action-review={t('Clear regmarks')}
                    className="btn py-1! text-[10px]!"
                    onClick={() => clearCutPaths('regmark')}
                    onFocus={() => setReviewedPrepAction(t('Clear regmarks'))}
                    title={t('Clear registration marks')}
                  >
                    {t('Clear regmarks')}
                  </button>
                )}
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Clear cut paths')}
                  className="btn py-1! text-[10px]!"
                  onClick={() => clearCutPaths()}
                  onFocus={() => setReviewedPrepAction(t('Clear cut paths'))}
                  disabled={cutPathCount === 0}
                  title={t('Clear cut paths')}
                >
                  {t('Clear cut paths')}
                </button>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Reset output settings')}
                  className="btn py-1! text-[10px]!"
                  onClick={resetOutputSettings}
                  onFocus={() => setReviewedPrepAction(t('Reset output settings'))}
                  title={t('Reset output settings')}
                >
                  {t('Reset output settings')}
                </button>
              </span>
              </div>

            {/* Bridges — leave small uncut gaps so cut pieces / stencil islands
                stay attached to the material. */}
            <div className="flex items-center gap-1 mt-1.5 text-[10px] text-muted">
              <span title={t('Number of bridges per path × gap width (mm).')}>{t('Bridges')}</span>
              <span
                className="inline-flex items-center gap-1"
                role="group"
                aria-label={t('Bridge presets')}
                aria-describedby="plotter-bridge-preset-review-status"
                title={t('Use Left/Right arrows to switch options')}
                onKeyDown={(event) => handleSegmentKeys(event, BRIDGE_PRESETS.map(preset => preset.value), activeBridgePreset, applyBridgePreset, (_value, button) => setReviewedBridgePreset(button?.dataset.review ?? ''))}
              >
                <span id="plotter-bridge-preset-review-status" className="sr-only" aria-live="polite">
                  {`${t('Reviewing')} ${reviewedBridgePreset || `${t('Standard')}: 4 × 1 mm`}`}
                </span>
                {BRIDGE_PRESETS.map((preset) => {
                  const active = bridgeCount === preset.count && Math.abs(bridgeGap - preset.gap) < 0.001;
                  const review = `${t(preset.label)}: ${preset.count} × ${preset.gap} mm`;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      data-value={preset.value}
                      data-review={review}
                      className={`btn py-1! px-1.5! text-[10px]! ${active ? 'border-accent2 text-accent2 bg-accent2/10' : ''}`}
                      onFocus={(event) => setReviewedBridgePreset(event.currentTarget.dataset.review ?? '')}
                      onClick={() => applyBridgePreset(preset.value)}
                      aria-pressed={active}
                      title={t('Apply bridge preset')}
                    >
                      {t(preset.label)}
                    </button>
                  );
                })}
              </span>
              <input
                type="number" min={0} max={20} value={bridgeCount}
                onChange={(e) => setBridgeCount(Math.max(0, Math.min(20, parseInt(e.target.value, 10) || 0)))}
                className="input-num w-9! py-0.5! text-[10px]! text-center"
                aria-label={t('Bridge count')}
              />
              <span>×</span>
              <input
                type="number" min={0.2} max={10} step={0.2} value={bridgeGap}
                onChange={(e) => setBridgeGap(Math.max(0.2, parseFloat(e.target.value) || 0.2))}
                className="input-num w-10! py-0.5! text-[10px]! text-center"
                aria-label={t('Bridge gap (mm)')}
              />
              <span>mm</span>
              <span
                className="inline-flex items-center gap-1 ml-auto"
                role="toolbar"
                aria-label={t('Bridge actions')}
                aria-describedby="plotter-prep-action-review-status"
                title={t('Use arrow keys to review bridge actions')}
                onKeyDown={handlePrepActionKeys}
              >
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Add bridges')}
                  className="btn py-1! text-[10px]! flex items-center gap-1"
                  onClick={applyBridges}
                  onFocus={() => setReviewedPrepAction(t('Add bridges'))}
                  disabled={bridgeCount < 1}
                  title={bridgeCount < 1 ? t('Choose a bridge preset first.') : t('Break closed cut paths with uncut bridges.')}
                >
                  <SquareDashed size={11} aria-hidden="true" />
                  {t('Add bridges')}
                </button>
                <button
                  type="button"
                  data-plotter-prep-action
                  data-plotter-prep-action-review={t('Clear bridges')}
                  className="btn py-1! text-[10px]! flex items-center gap-1"
                  onClick={clearBridges}
                  onFocus={() => setReviewedPrepAction(t('Clear bridges'))}
                  title={t('Clear bridges')}
                >
                  <SquareDashed size={11} aria-hidden="true" />
                  {t('Clear bridges')}
                </button>
              </span>
            </div>
            </div>
          </div>
          )}

          {/* ---- Machine pane: connection card → position & test card →
              machine setup → diagnostics & console (all four from
              PlotterConsole, the middle two slotted in from this dialog),
              then Data-Link. One pane mounts at a time. ---- */}
          {/* ---- Calibrate pane: blade / distance / positioning tests.
              Self-contained (PlotterCalibration.tsx); every send goes back
              through sendCalibration → streamJob → ensureLink. ---- */}
          {tab === 'calibrate' && (
          <div className="px-4 py-2" role="tabpanel" aria-labelledby="plotter-tab-calibrate" data-plotter-pane="calibrate">
            <PlotterCalibration
              opts={effectiveOpts}
              format={format}
              jobPaths={previewPaths}
              onChangeOpts={(patch) => setOpts(o => ({ ...o, ...patch }))}
              onCut={sendCalibration}
              onDryRun={dryRun}
              onForceTest={format === 'hpgl' ? () => { void forceTest(); } : undefined}
              busy={busy}
              simulated={link.simulated}
              simulator={link.simulator}
              onRehearse={() => { void connectLink({ simulate: true }).catch(reportOpenError); }}
            />
          </div>
          )}

          {tab === 'machine' && (
          <div className="px-4 py-4" role="tabpanel" aria-labelledby="plotter-tab-machine" data-plotter-pane="machine">
          <PlotterConsole
            link={link}
            format={format}
            dialect={opts.dialect}
            setFormat={changeFormat}
            unit={opts.unit}
            native={native}
            webSerial={webSerial}
            sending={jobProgress !== null}
            nativePorts={nativePorts}
            selectedPort={selectedPort}
            setSelectedPort={setSelectedPort}
            onSimulateChange={setSimSelected}
            refreshPorts={() => { void refreshSerialPorts(); }}
            portsLoading={portsLoading}
            portsError={portsError}
            baud={baud}
            setBaud={setBaud}
            flow={flow}
            setFlow={setFlow}
            force={opts.graphtecForce}
            speed={opts.graphtecSpeed}
            feedRate={opts.feedRate}
            profile={profile}
            connectInit={format === 'hpgl' ? profileConnectInit(profile, opts.graphtecForce, opts.graphtecSpeed) : ''}
            forceSpeedCommand={format === 'hpgl' ? profileForceSpeed(profile, opts.graphtecForce, opts.graphtecSpeed) : ''}
            snapshotConfig={snapshotConfig}
            applyConfig={applyConfig}
            jobLogVersion={jobLogVersion}
            applyProfile={applyProfile}
            machineNameHint={machineNameHint}
            settings={machineSettings}
            setupActions={machineSetupActions}
            onConnect={connectLink}
            onOpenError={reportOpenError}
            onTestCut={() => { void testCut(); }}
            onForceTest={format === 'hpgl' ? () => { void forceTest(); } : undefined}
            onLaserTest={format === 'gcode' && profileId === 'grbl-laser' ? () => { void laserTest(); } : undefined}
            onCornerTour={() => { void cornerTour(); }}
            jobBusy={busy}
          />

          {/* Data-Link (network cutter): the Graphtec TCP-9100 barcode
              handoff (dataLink.ts). Native-only — the web/PWA runtime has
              no raw sockets, so the whole section is compiled out there. */}
          {native && (
            <div
              className="mb-3 rounded border border-border bg-panel2 px-2 py-1.5 text-[10px] leading-relaxed"
              role="region"
              aria-label={t('Data-Link (network cutter)')}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="flex items-center gap-1 font-medium text-ink"
                  onClick={() => setDataLinkOpen(!dataLinkOpen)}
                  aria-expanded={dataLinkOpen}
                  aria-controls="plotter-datalink-body"
                >
                  <ChevronDown
                    size={12}
                    aria-hidden="true"
                    className={`shrink-0 transition-transform ${dataLinkOpen ? '' : '-rotate-90'}`}
                  />
                  <Network size={12} aria-hidden="true" />
                  {t('Data-Link (network cutter)')}
                </button>
                <span className="text-muted">
                  {t('Graphtec barcode handoff over TCP 9100 — print the barcode band, connect, then let the cutter scan.')}
                </span>
              </div>
              {dataLinkOpen && (
                <div id="plotter-datalink-body" className="mt-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      className="input-num w-36! py-0.5! text-[10px]!"
                      placeholder="192.168.0.100"
                      value={dlHost}
                      onChange={(e) => setDlHost(e.target.value)}
                      aria-label={t('Cutter host or IP')}
                      title={t('Host name or IP address of the networked cutter (TCP 9100).')}
                    />
                    <input
                      type="number"
                      className="input-num w-16! py-0.5! text-[10px]! text-center"
                      value={dlPort}
                      min={1}
                      max={65535}
                      onChange={(e) => setDlPort(Math.max(1, Math.min(65535, parseInt(e.target.value, 10) || 9100)))}
                      aria-label={t('Port')}
                    />
                    <input
                      type="text"
                      className="input-num w-28! py-0.5! text-[10px]!"
                      value={dlJobName}
                      onChange={(e) => setDlJobName(e.target.value)}
                      aria-label={t('Job name')}
                      title={t('1–25 printable characters, first character not ‘G’. Match the printed barcode band’s link info.')}
                    />
                    <button
                      type="button"
                      className="btn-primary flex items-center gap-1 py-1! px-2! text-[10px]!"
                      onClick={() => { void sendViaDataLink(); }}
                      disabled={dlBusy || outputBlocked}
                      aria-busy={dlBusy}
                      title={outputBlocked ? outputBlockedReason : t('Connect to the cutter and run the barcode handoff.')}
                    >
                      {dlBusy
                        ? <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        : <Network size={11} aria-hidden="true" />}
                      {dlBusy ? t('Sending…') : t('Connect & send')}
                    </button>
                    {validateJobName(dlJobName) && (
                      <span className="text-danger">{t(validateJobName(dlJobName)!)}</span>
                    )}
                  </div>
                  {dlLog.length > 0 && (
                    <pre
                      className="mt-1.5 max-h-28 overflow-y-auto rounded border border-border bg-panel px-2 py-1 text-[10px] leading-relaxed text-muted whitespace-pre-wrap"
                      role="log"
                      aria-label={t('Data-Link handshake log')}
                    >
                      {dlLog.join('\n')}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          </div>
          )}
        </div>

        {/* Pinned footer — capability hint / job summary / stream progress
            and the action row stay reachable on every tab, at any scroll
            position and window height. On the main line (home) the row is
            the operator's three buttons and the summary is the pane's own. */}
        <div className="px-4 pb-3 shrink-0">
          {tab !== 'home' && (
            <>
          {/* One line (the whole sentence is the tooltip): since 0.22 the
              machine bar sits above the tabs, and at the 960×600 minimum
              every row counts for the advanced panes' first card. */}
          <div
            className="text-[10px] text-muted mt-2 flex items-center gap-1.5"
            title={native
              ? t('Desktop app — direct USB sending is available.')
              : webSerial
                ? t('Save the .plt/.gcode file to open in your cutter software, or send straight over USB.')
                : t('Save the file (works in any browser) and open it in your cutter software. Direct USB sending needs the desktop app or Chrome/Edge.')}
          >
            <HardDriveDownload size={12} aria-hidden="true" className="shrink-0 text-success" />
            <span className="truncate">
              {native
                ? t('Desktop app — direct USB sending is available.')
                : webSerial
                  ? t('Save the .plt/.gcode file to open in your cutter software, or send straight over USB.')
                  : t('Save the file (works in any browser) and open it in your cutter software. Direct USB sending needs the desktop app or Chrome/Edge.')}
            </span>
          </div>
          {/* One line; the whole summary is the tooltip (see the note above). */}
          <div
            className="mt-2 mb-2 rounded border border-accent2/40 bg-accent2/10 px-2 py-1 text-[10px] text-accent2 flex items-center gap-1.5 tabular-nums"
            title={`${t('Final output summary before Save or Send')}: ${jobSummaryLabel}${transferEstimateLabel}`}
            data-testid="plotter-summary"
          >
            <Scissors size={12} aria-hidden="true" className="shrink-0" />
            <span className="font-medium shrink-0 whitespace-nowrap">{t('Ready to output')}:</span>
            <span className="truncate">{jobSummaryLabel}{transferEstimateLabel}</span>
          </div>
            </>
          )}
          {outputBlocked && (
            <div className="mt-3 mb-2 rounded border border-warning/50 bg-warning/10 px-2 py-1.5 text-[10px] text-warning">
              {outputBlockedReason}
            </div>
          )}
          {/* Stream progress → machine phase (shared monitor, see
              PlotterStatusChip.tsx). Transfer done is NOT cut done. */}
          <PlotterJobProgress
            onTogglePause={() => { void togglePauseJob(); }}
            onStop={cancelJob}
            onCutAgain={lastJob && !busy ? () => { void cutAgain(); } : undefined}
            onResume={(path) => { const rec = lastRecordRef.current; if (rec) void resumeRecord(rec, path); }}
          />
          {tab === 'home' ? (
            <div className="flex items-center gap-2 pt-3 mt-2 border-t border-border" role="group" aria-label={t('Plotter output actions')}>
              <button type="button" className="btn" onClick={close}>{t('Close')}</button>
              <span className="text-[11px] text-muted">{previewPaths.length === 0 ? t('Nothing to cut yet') : `${stats.paths} ${t('paths')} · ~${formatDuration(stats.seconds)}`}</span>
              <div className="flex-1" />
              {/* The last job, again — a spoiled sheet or one more copy
                  without touching a setting. Stays after the job card is
                  dismissed; the card offers its own while it reads "done". */}
              {lastJob && !busy && jobPhase !== 'done' && (
                <button
                  type="button"
                  className="btn flex items-center gap-1"
                  onClick={() => { void cutAgain(); }}
                  title={t('Send the last job again — same design, same settings.')}
                  data-testid="plotter-home-again"
                >
                  <RotateCcw size={12} aria-hidden="true" />{t('Cut again')}
                </button>
              )}
              {canSend ? (
                <>
                  <button
                    type="button"
                    className="btn flex items-center gap-1"
                    onClick={saveFile}
                    disabled={outputBlocked || previewPaths.length === 0}
                    title={outputBlocked ? outputBlockedReason : undefined}
                  >
                    <Download size={12} aria-hidden="true" />{t('Save File')}
                  </button>
                  <button
                    type="button"
                    className="btn-primary px-4! py-1.5! text-sm! flex items-center gap-1.5"
                    onClick={() => { void startCut(); }}
                    disabled={busy || outputBlocked || previewPaths.length === 0}
                    aria-busy={busy}
                    data-testid="plotter-start-cut"
                    title={outputBlocked ? outputBlockedReason : t('Send the job to the cutter now.')}
                  >
                    {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    {busy ? t('Sending…') : t('Start cut')}
                  </button>
                </>
              ) : (
                /* No direct sending in this shell (Firefox / Safari, plain
                   HTTP): one unmistakable button, and it says why. */
                <button
                  type="button"
                  className="btn-primary px-4! py-1.5! text-sm! flex items-center gap-1.5"
                  onClick={saveFile}
                  disabled={outputBlocked || previewPaths.length === 0}
                  title={outputBlocked ? outputBlockedReason : t('Direct USB sending needs the desktop app or Chrome/Edge over HTTPS / localhost. Use Save File instead.')}
                >
                  <Download size={14} aria-hidden="true" />{t('Save File')}
                </button>
              )}
            </div>
          ) : (
          <div
            className="flex items-center gap-2 pt-2 border-t border-border"
            role="group"
            aria-label={t('Plotter output actions')}
            aria-describedby="plotter-output-action-review-status"
            title={t('Use Left/Right arrows to switch options')}
            onKeyDown={(event) => handleToolbarKeys(event, outputActionValues, (button) => setReviewedOutputAction(button?.dataset.review ?? ''))}
          >
            <span id="plotter-output-action-review-status" className="sr-only" aria-live="polite">
              {`${t('Reviewing')} ${reviewedOutputAction || `${t('Plotter output actions')} · ${jobSummaryLabel}`}`}
            </span>
            <button type="button" data-value="cancel" data-review={t('Cancel')} className="btn" onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')} onClick={close}>{t('Cancel')}</button>
            <button
              type="button"
              data-value="test-cut"
              data-review={`${t('Test cut')} · ${t('Cut a small calibration pattern on scrap to dial in force / offset.')}`}
              className="btn flex items-center gap-1"
              onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
              onClick={testCut}
              disabled={busy}
              title={t('Cut a small calibration pattern on scrap to dial in force / offset.')}
            >
              <FlaskConical size={12} aria-hidden="true" />{t('Test cut')}
            </button>
            {format === 'hpgl' && (
              <button
                type="button"
                data-value="force-test"
                data-review={`${t('Force test')} · ${t('Cut a strip of 5 squares at increasing force to find the right blade pressure in one pass.')}`}
                className="btn flex items-center gap-1"
                onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
                onClick={forceTest}
                disabled={busy}
                title={t('Cut a strip of 5 squares at increasing force to find the right blade pressure in one pass.')}
              >
                <FlaskConical size={12} aria-hidden="true" />{t('Force test')}
              </button>
            )}
            {format === 'gcode' && profileId === 'grbl-laser' && (
              <button
                type="button"
                data-value="laser-test"
                data-review={`${t('Laser test')} · ${t('Burn a strip of 5 short segments at 10–50% power to find the working laser setting in one pass.')}`}
                className="btn flex items-center gap-1"
                onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
                onClick={laserTest}
                disabled={busy}
                title={t('Burn a strip of 5 short segments at 10–50% power to find the working laser setting in one pass. Needs grbl laser mode ($32=1); the laser is off between segments.')}
              >
                <Zap size={12} aria-hidden="true" />{t('Laser test')}
              </button>
            )}
            <button
              type="button"
              data-value="corner-tour"
              data-review={`${t('Corner tour')} · ${t('Visit the corners of a 100×100 mm square and tap the centre, blade up.')}`}
              className="btn flex items-center gap-1"
              onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
              onClick={cornerTour}
              disabled={busy}
              title={t('Visit the corners of a 100×100 mm square and tap the centre, blade up — proves the port and axis mapping before any real job.')}
            >
              <Crosshair size={12} aria-hidden="true" />{t('Corner tour')}
            </button>
            <div className="flex-1" />
            {/* Save File is the primary action when direct USB isn't
                available, so non-Chrome / PWA users get an unmistakable
                "this is your button" instead of a disabled dead-end. */}
            <button
              type="button"
              data-value="save-file"
              data-review={`${t('Save File')} · ${outputBlocked ? outputBlockedReason : fileName}`}
              className={`${canSend ? 'btn' : 'btn-primary'} flex items-center gap-1`}
              onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
              onClick={saveFile}
              disabled={outputBlocked}
              title={outputBlocked ? outputBlockedReason : undefined}
            >
              <Download size={12} aria-hidden="true" />{t('Save File')}
            </button>
            <button
              type="button"
              data-value="send-usb"
              data-review={`${t('Send via USB')} · ${outputBlocked ? outputBlockedReason : canSend ? jobSummaryLabel : t('Direct USB sending needs the desktop app or Chrome/Edge over HTTPS / localhost. Use Save File instead.')}`}
              className="btn-primary flex items-center gap-1"
              onFocus={(event) => setReviewedOutputAction(event.currentTarget.dataset.review ?? '')}
              onClick={send}
              disabled={busy || !canSend || outputBlocked}
              aria-busy={busy}
              title={outputBlocked ? outputBlockedReason : canSend ? undefined : t('Direct USB sending needs the desktop app or Chrome/Edge over HTTPS / localhost. Use Save File instead.')}
            >
              {busy ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Usb size={12} aria-hidden="true" />}
              {busy ? t('Sending…') : t('Send via USB')}
            </button>
          </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Preflight dry-run panel for the Code tab — issue list + plot extents
 *  computed by lintJob, so the operator can sanity-check the job before
 *  it reaches a blade. */
/* ------------------------------------------------------------------ */
/* Print → cut hand-off helpers (module scope)                         */
/* ------------------------------------------------------------------ */

/** A printed sheet loaded for cutting. */
interface LoadedPrintSheet {
  jobId: string;
  label: string;
  sheet: PrintCutSheet;
  /** The operator's own placement and material length before the sheet
   *  lined them up — put back when the sheet is let go of (0.22: placement
   *  and a document-following length did not exist when the hand-off did). */
  prev?: Pick<PlotterOptions, 'placement' | 'paperHeightUnits' | 'paperHeightManual' | 'originBottomLeft'>;
  /** The log kept no cut snapshot (too large) — the paths came from the
   *  canvas as it is now, right only while the art is unchanged. */
  fromCanvas: boolean;
}

/** Machine options lined up on a printed sheet's marks (see
 *  adoptPrintSheet): a bottom-left origin one mark-rectangle height up, so
 *  (0, 0) is the lower-left mark, plus the ARMS block when there is one. */
function withPrintSheet(base: PlotterOptions, sheet?: PrintCutSheet): PlotterOptions {
  if (!sheet) return base;
  return {
    ...base,
    originBottomLeft: true,
    paperHeightUnits: paperHeightForMarkRect(sheet.markRect.h, base.unit),
    // The sheet's contract, said outright (0.22): its length must stick — the
    // Cutting tab's material length follows the document's height until the
    // operator types their own — and its paths cut where they were printed,
    // so the job keeps its page position; placed at the blade it would slide
    // off its marks.
    paperHeightManual: true,
    placement: 'page',
    ...(sheet.arms ? { arms: sheet.arms } : {}),
  };
}

/** Load a logged print as a cut sheet. Null — with a toast saying why —
 *  when the job is gone, carried no marks, or has no cut paths. The paths
 *  are the log's own snapshot, else the canvas's current cut paths
 *  re-placed by the placement the job recorded. */
function loadPrintSheet(id: string | null): LoadedPrintSheet | null {
  if (!id) return null;
  const job = getPrintJob(id);
  if (!job) {
    toast.warn(tStatic('That printed sheet is no longer in the print log.'), { title: tStatic('Print then cut') });
    return null;
  }
  const placement = placementOf(job.viewBox, job.opts, job.prep);
  const sheet = placement
    ? buildPrintCutSheet(job.cutSnapshot ?? useEditor.getState().cutPaths, job.opts, job.prep, placement)
    : null;
  if (!sheet) {
    toast.warn(tStatic('That print carried no registration marks to line up on.'), { title: tStatic('Print then cut') });
    return null;
  }
  if (sheet.cuts.length === 0) {
    toast.warn(tStatic('No cut paths were recorded with that sheet.'), { title: tStatic('Print then cut') });
    return null;
  }
  return { jobId: job.id, label: job.label, sheet, fromCanvas: !job.cutSnapshot };
}

/** What the operator should know about a sheet just loaded. */
function sheetNotice(loaded: LoadedPrintSheet): string {
  const parts: string[] = [];
  if (loaded.fromCanvas) parts.push(tStatic('The log kept no cut snapshot — using the cut paths now on the canvas.'));
  parts.push(loaded.sheet.arms
    ? tStatic('ARMS is armed: the marks are read on a Graphtec before cutting.')
    : tStatic('These marks are not read by ARMS — line the blade up on them by hand.'));
  if (loaded.sheet.outsideCount > 0) parts.push(tf('{n} cut points lie within 1 mm of the marks.', { n: loaded.sheet.outsideCount }));
  return parts.join(' ');
}

function PreflightPanel({ lint, unit }: { lint: LintResult | null; unit: 'mm' | 'in' }) {
  const t = useT();
  if (!lint) return null;
  const counts = { error: 0, warn: 0, info: 0 };
  for (const issue of lint.issues) counts[issue.severity]++;
  const headline = counts.error > 0
    ? { cls: 'text-danger', icon: '✕', text: t('Preflight found problems') }
    : counts.warn > 0
      ? { cls: 'text-warning', icon: '!', text: t('Preflight passed with warnings') }
      : { cls: 'text-success', icon: '✓', text: t('Preflight passed') };
  return (
    <div
      className="rounded border border-border bg-panel2 px-2 py-1.5 text-[10px] leading-relaxed"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={`flex items-center gap-1 font-medium ${headline.cls}`}>
          <span aria-hidden="true">{headline.icon}</span>
          {headline.text}
        </span>
        <span className="text-muted tabular-nums">
          {lint.stats.statements} {t('statements')} · {lint.stats.penDownMoves} {t('pen-down moves')}
          {lint.stats.plot ? ` · ${t('Plot size')} ${lint.stats.plot.w.toFixed(0)} × ${lint.stats.plot.h.toFixed(0)} ${unit}` : ''}
        </span>
      </div>
      {lint.issues.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {lint.issues.map((issue, i) => (
            <li
              key={i}
              className={`flex gap-1.5 ${issue.severity === 'error' ? 'text-danger' : issue.severity === 'warn' ? 'text-warning' : 'text-muted'}`}
            >
              <span aria-hidden="true" className="shrink-0 font-semibold">{issue.severity === 'error' ? '✕' : issue.severity === 'warn' ? '!' : 'ℹ'}</span>
              <span>{issue.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Weedability preflight — lints the job's cut geometry against a material
 *  weeding profile (weedCheck: thin features, narrow gaps, small islands a
 *  human can't weed by hand). Manual like Preflight: the operator clicks
 *  "Check weeding" and the report persists until re-run; nothing draws on
 *  the canvas. Collapsible; the profile segmented control follows the
 *  house idiom (role=group + aria-pressed). */
function WeedCheckPanel({ paths }: { paths: CutPath[] }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const [profile, setProfile] = useState<WeedProfileId>('vinyl');
  const [report, setReport] = useState<WeedReport | null>(null);
  const run = () => setReport(weedCheck(paths, WEED_PROFILES[profile]));
  return (
    <div
      className="rounded border border-border bg-panel2 px-2 py-1.5 text-[10px] leading-relaxed"
      role="region"
      aria-label={t('Weed check (weeding preflight)')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="flex items-center gap-1 font-medium text-ink"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls="plotter-weed-check-body"
        >
          <ChevronDown
            size={12}
            aria-hidden="true"
            className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`}
          />
          {t('Weed check (weeding preflight)')}
        </button>
        <span className="flex-1" />
        <span
          className="inline-flex items-center gap-1"
          role="group"
          aria-label={t('Weed check material profile')}
        >
          {WEED_PROFILE_OPTIONS.map((option) => {
            const active = profile === option.value;
            return (
              <button
                key={option.value}
                type="button"
                data-value={option.value}
                className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${active ? 'border-accent2 bg-accent2/10 text-accent2' : 'border-border text-muted hover:text-ink'}`}
                onClick={() => { setProfile(option.value); setReport(null); }}
                aria-pressed={active}
                title={`${t('Set weeding profile to')} ${t(option.label)}`}
              >
                {t(option.label)}
              </button>
            );
          })}
        </span>
        <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={run}>
          {t('Check weeding')}
        </button>
      </div>
      {open && (
        <div id="plotter-weed-check-body" className="mt-1">
          {report && (report.skipped ? (
            <div className="text-muted" role="status">
              {t('Weed check skipped — too many paths to analyse.')}
            </div>
          ) : (
            <div role="status" aria-live="polite">
              <div className={`flex items-center gap-1 tabular-nums ${report.issues.length === 0 ? 'text-success' : 'text-muted'}`}>
                <span aria-hidden="true" className="font-semibold">{report.issues.length === 0 ? '✓' : '!'}</span>
                {report.issues.length} {t('issues')} · {report.checkedPaths} {t('paths checked')}
              </div>
              {report.issues.length > 0 && (
                <ul className="mt-1 space-y-0.5">
                  {report.issues.map((issue, i) => (
                    <li key={i} className="flex gap-1.5 text-warning">
                      <span aria-hidden="true" className="shrink-0 font-semibold">!</span>
                      <span className="tabular-nums">
                        {t(WEED_ISSUE_LABELS[issue.kind])} · {issue.metricMm.toFixed(1)} mm · {issue.pathIds.length} {t('paths')}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PreviewTab({ id, active, onClick, icon, label }: { id: PreviewMode; active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  const t = useT();
  return (
    <button
      id={`plotter-preview-tab-${id}`}
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      title={t('Use Left/Right arrows to switch preview')}
      className={`px-2 py-1 rounded-sm flex items-center gap-1 border transition-colors ${
        active ? 'border-[#ff2e9a] text-ink bg-panel2' : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {icon}{label}
    </button>
  );
}

/** Machine / Cut / Output section tab — the CutContourDialog TabButton
 *  idiom (underline strip, roving tabindex, arrow-key switching). */
function PlotterTabButton({ id, active, onClick, icon, label }: { id: PlotterTab; active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  const t = useT();
  return (
    <button
      type="button"
      role="tab"
      id={`plotter-tab-${id}`}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      title={t('Use Left/Right arrows to switch modes')}
      className={`px-3 py-2 flex items-center gap-1.5 border-b-2 transition-colors -mb-px ${
        active
          ? 'border-[#ff2e9a] text-ink'
          : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <div className="field-label">{label}</div>
      {children}
    </label>
  );
}

/** Rewrite SVG `transform` attributes into the grammar `new DOMMatrix()`
 *  accepts (CSS): fabric emits the space-separated SVG form
 *  `matrix(1 0 0 1 x y)` / `translate(x y)`, which DOMMatrix rejects — and
 *  plotter.ts's svgToPolylines swallows that rejection, dropping every
 *  object's position. The preview must not stack the artwork on the origin,
 *  so the exported SVG is normalised here first (pure string rewrite).
 *  KNOWN ISSUE for the plotter.ts owner: the shipped job still runs the
 *  un-normalised SVG through the same flattener. */
function toCssTransforms(svg: string): string {
  return svg.replace(/\btransform="([^"]*)"/g, (_m, value: string) => `transform="${value.replace(/([a-zA-Z]+)\(([^)]*)\)/g, (whole: string, name: string, args: string) => {
    const parts = args.trim().split(/[\s,]+/).filter(Boolean);
    if (parts.length === 0 || parts.some((p) => !/^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(p))) return whole;
    // translate() is the only one CSS measures in px rather than unitless.
    const list = parts.map((p) => (name === 'translate' ? `${p}px` : p));
    return `${name}(${list.join(', ')})`;
  })}"`);
}

/** Compact mm distance: metres past 1000mm, else millimetres. */
function fmtMm(mm: number): string {
  return mm >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${Math.round(mm)} mm`;
}
