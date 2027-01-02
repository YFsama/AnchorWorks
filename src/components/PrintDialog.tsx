import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Printer, ChevronRight, ChevronDown, FileText, RefreshCw, Settings2, Scissors } from 'lucide-react';
import { useEditor } from '../store/editor';
import { PACKAGE_SHEET_PAGE_ID, PAGE_DIMS_MM, printCanvas, type BuiltInPageSize, type PrintOptions, type PrintPlacement } from '../lib/printer';
import { exportPDFReal } from '../lib/io2';
import { defaultPrintPrep, hasPrep, prepMarkMarginMm, type PrintPrep } from '../lib/printPrep';
import { REG_MARK_DEFAULTS, resolveRegMarkSpec, type RegMarkStyle } from '../lib/regMarkGeometry';
import { printSheetAndBox } from '../lib/printLayout';
import {
  isValidLinkInfo, listPrinterProfiles, loadPrinterPrefs, maxHardwareMarginMm,
  profilePrintOptions, savePrinterPrefs,
} from '../lib/printerProfiles';
import { listMachines } from '../lib/plotterRecords';
import { fetchSystemPrinters, printerStatusLabelKey, type SystemPrinterList } from '../lib/systemPrinters';
import { listDriverTrays, restoreDriverTray, setDriverTray, trayDisplayName, type TrayList, type TraySet } from '../lib/printerTrays';
import { armsProblems, markMarginForArms } from '../lib/printCutHandoff';
import { recordPrintJob, type PrintJob } from '../lib/printJobs';
import { PrintPreview } from './PrintPreview';
import { tf, useT } from '../lib/i18n';
import { toast } from '../lib/toast';
import { useEscapeClose } from '../lib/hooks/useEscapeClose';
import { useFocusRestore } from '../lib/hooks/useFocusRestore';
import { actionReviewKey, makeRovingKeys, makeSegmentKeys, useReviewedAction } from './ui/useRovingActions';
import { PresetRow } from './ui/PresetRow';
import { ReviewedFooter } from './ui/ReviewedFooter';
import { SearchableListActions } from './ui/SearchableListActions';

const PAGE_SIZES: BuiltInPageSize[] = ['A4', 'A3', 'Letter', 'Legal'];
const MARGIN_PRESETS_MM = [0, 3, 5, 10, 15, 25];
const BLEED_PRESETS_MM = [0, 1, 2, 3, 5, 10];
const DEFAULT_OPTS: PrintOptions = { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 };
const PRINT_JOB_PRESETS: Array<{ label: string; opts: PrintOptions }> = [
  { label: 'Proof print', opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 } },
  { label: 'Office full page', opts: { pageSize: 'Letter', orientation: 'portrait', fit: 'fit', marginMm: 5 } },
  { label: 'Photo fill', opts: { pageSize: 'A4', orientation: 'landscape', fit: 'fill', marginMm: 0 } },
  { label: 'True size check', opts: { pageSize: 'A4', orientation: 'portrait', fit: 'actual', marginMm: 10 } },
];
const PRINT_PREP_PRESETS: Array<{ label: string; prep: PrintPrep }> = [
  { label: 'Proof prep', prep: { bleedMm: 0, cropMarks: false, registrationMarks: false, pageInfo: true } },
  { label: 'Press prep', prep: { bleedMm: 3, cropMarks: true, registrationMarks: true, pageInfo: true } },
  // Sticker prep = the print-then-cut workflow, so it carries a vendor mark
  // style (Silhouette) AND the scale-check block: the printed sticker sheet
  // is contour-cut against the marks, which only register if the print ran
  // at 100%. The style without registrationMarks would render nothing, so
  // the marks toggle rides along with it.
  { label: 'Sticker prep', prep: { bleedMm: 2, cropMarks: true, registrationMarks: true, pageInfo: false, regMarkStyle: 'silhouette', scaleCheck: true } },
  { label: 'No prep', prep: { bleedMm: 0, cropMarks: false, registrationMarks: false, pageInfo: false } },
];
const REG_MARK_STYLES: Array<{ value: RegMarkStyle; label: string }> = [
  { value: 'generic', label: 'Generic press' },
  { value: 'graphtec-arms', label: 'Graphtec ARMS' },
  { value: 'silhouette', label: 'Silhouette' },
  { value: 'roland', label: 'Roland' },
];

/** One row of the page-size picker. */
interface PageRow {
  id: string;
  label: string;
  w: number;
  h: number;
  /** Added by the picked printer profile (the built-ins are not). */
  custom: boolean;
}

const BUILTIN_ROWS: PageRow[] = PAGE_SIZES.map((id) => {
  const [w, h] = PAGE_DIMS_MM[id];
  return { id, label: id, w, h, custom: false };
});

function regMarkStyleLabelKey(style: RegMarkStyle): string {
  return REG_MARK_STYLES.find((item) => item.value === style)?.label ?? 'Generic press';
}

/** Full prep equality (base fields + the vendor mark style / scale check) —
 *  drives the prep-preset chip matching so a preset only lights up when the
 *  whole bundle, new fields included, is in effect. */
function prepMatches(a: PrintPrep, b: PrintPrep): boolean {
  return a.bleedMm === b.bleedMm
    && a.cropMarks === b.cropMarks
    && a.registrationMarks === b.registrationMarks
    && a.pageInfo === b.pageInfo
    && (a.regMarkStyle ?? 'generic') === (b.regMarkStyle ?? 'generic')
    && (a.scaleCheck ?? false) === (b.scaleCheck ?? false);
}

/** Up to two decimals, trailing zeros dropped — margins like 4.2 or 6.35 read
 *  as typed, whole numbers stay bare. */
function fmtNum(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** The open document's name for the print log — the window title without
 *  the app name and the unsaved dot ('' when untitled). */
function documentLabel(): string {
  const base = (typeof document !== 'undefined' ? document.title : '')
    .replace(/^●\s*/, '')
    .replace(/\s*[—|]\s*Anchorworks\s*$/i, '')
    .trim();
  return base;
}

export function PrintDialog() {
  const t = useT();
  const open = useEditor(s => s.showPrint);
  const openPrep = useEditor(s => s.openPrintPrep);
  const printPreset = useEditor(s => s.printPreset);
  const cutPaths = useEditor(s => s.cutPaths);
  // The dialog used to reset on every open — unlike the Plotter dialog,
  // which keeps a dialled-in setup. Settings now round-trip through
  // localStorage: written when the dialog closes, read when it opens.
  const saved = useMemo(() => loadPrinterPrefs(), []);
  const [opts, setOpts] = useState<PrintOptions>(saved.opts);
  const [prep, setPrep] = useState<PrintPrep>(saved.prep);
  const [prepOpen, setPrepOpen] = useState(false);
  const [barcodeLink, setBarcodeLink] = useState(saved.barcodeLink);
  // True once the operator hand-edits the vendor arm/stroke values — style
  // switches then keep the edited numbers instead of re-prefilling defaults
  // (the "Style default" chip clears it again).
  const [regMarkCustom, setRegMarkCustom] = useState(saved.regMarkCustom);
  const [printThenCut, setPrintThenCut] = useState(saved.printThenCut);
  const [sendToPlotterAfter, setSendToPlotterAfter] = useState(saved.sendToPlotterAfter);
  const [profileId, setProfileId] = useState(saved.profileId);
  // The paper tray preselected for this one print (null = printer default).
  const [traySource, setTraySource] = useState<number | null>(saved.traySource);
  // Saved printers, read once: this dialog remounts on every open.
  const profiles = useMemo(() => listPrinterProfiles(), []);
  // The Windows driver's trays of the picked profile's queue (null where they
  // cannot be read — web shell, queue without trays).
  const [driverTrays, setDriverTrays] = useState<{ queue: string; list: TrayList | null } | null>(null);
  const [system, setSystem] = useState<SystemPrinterList | null>(null);
  const [pageQuery, setPageQuery] = useState('');
  const [reviewedPageSearchAction, setReviewedPageSearchAction] = useReviewedAction();
  const [reviewedPrintJobPreset, setReviewedPrintJobPreset] = useReviewedAction();
  const [reviewedPrepPreset, setReviewedPrepPreset] = useReviewedAction();
  const [reviewedMarginPreset, setReviewedMarginPreset] = useReviewedAction();
  const [reviewedBleedPreset, setReviewedBleedPreset] = useReviewedAction();
  const [reviewedOutputAction, setReviewedOutputAction] = useReviewedAction();
  const firstPageSizeRef = useRef<HTMLButtonElement>(null);
  if (open && openPrep && !prepOpen) {
    setPrepOpen(true);
    useEditor.getState().setModal('openPrintPrep', false);
  }
  // A print-cut package import hands over the package's sheet — its page,
  // 1:1, no margins, no prep — and opens the dialog on it. The same
  // render-time hand-off `openPrintPrep` uses above: applied once, on open.
  if (open && printPreset) {
    useEditor.getState().setPrintPreset(null);
    setOpts(printPreset.opts);
    if (printPreset.prep) { setPrep(printPreset.prep); setRegMarkCustom(false); }
    if (printPreset.openPrep) setPrepOpen(true);
  }

  // Spooler view for the picked printer's status line — read once per open
  // (and on Refresh); no polling, the dialog is not a monitor.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetchSystemPrinters().then((list) => { if (alive) setSystem(list); });
    return () => { alive = false; };
  }, [open]);

  // The tray list follows the picked profile's queue.
  const queueName = profileId ? profiles.find((p) => p.id === profileId)?.systemPrinter ?? null : null;
  useEffect(() => {
    if (!open || !queueName) return;
    let alive = true;
    void listDriverTrays(queueName).then((list) => { if (alive) setDriverTrays({ queue: queueName, list }); });
    return () => { alive = false; };
  }, [open, queueName, profiles]);
  // The saved tray only counts while the picked driver lists it.
  const shownTrays = driverTrays?.queue === queueName ? driverTrays.list : null;
  const effectiveTray = traySource !== null && shownTrays?.trays.some((x) => x.source === traySource) ? traySource : null;

  const persist = () => savePrinterPrefs({ profileId, opts, prep, barcodeLink, regMarkCustom, printThenCut, sendToPlotterAfter, traySource: effectiveTray });
  const close = () => {
    persist();
    useEditor.getState().setModal('showPrint', false);
  };

  // Escape close — capture phase, consistent with the rest of the dialog system.
  useEscapeClose(open, close);
  useFocusRestore(open);

  const profile = profileId ? profiles.find((p) => p.id === profileId) ?? null : null;
  const hardware = maxHardwareMarginMm(profile);
  // Page sizes: the built-ins, whatever the picked printer brings, and the
  // print-cut package's sheet while it is the selected page. A dozen rows at
  // most — computed, not memoised (React Compiler refuses a manual memo over
  // state-derived object members).
  const pageRows: PageRow[] = [
    ...BUILTIN_ROWS,
    ...(profile && profile.paperSizes.length ? profile.paperSizes.map<PageRow>((s) => ({ id: s.id, label: s.name, w: s.w, h: s.h, custom: true })) : []),
    ...(opts.pageSize === PACKAGE_SHEET_PAGE_ID && opts.pageMm
      ? [{ id: PACKAGE_SHEET_PAGE_ID, label: `${fmtNum(opts.pageMm[0])} × ${fmtNum(opts.pageMm[1])} mm · ${t('package sheet')}`, w: opts.pageMm[0], h: opts.pageMm[1], custom: true }]
      : []),
  ];

  const normalizedPageQuery = pageQuery.trim().toLowerCase();
  const filteredPageSizes: PageRow[] = normalizedPageQuery
    ? pageRows.filter((row) => `${row.id} ${row.label} ${row.w} ${row.h} mm`.toLowerCase().includes(normalizedPageQuery))
    : pageRows;
  const reviewedPageSize = filteredPageSizes.find((r) => r.id === opts.pageSize) ?? filteredPageSizes[0];
  const reviewedPageSizeIndex = reviewedPageSize ? filteredPageSizes.indexOf(reviewedPageSize) : -1;

  if (!open) return null;

  // The vendor style only changes geometry when the registration marks are
  // on; the scale-check block renders on its own. One definition for every
  // output path now (printPrep.hasPrep) — the barcode band included.
  const regStyle: RegMarkStyle = prep.regMarkStyle ?? 'generic';
  const prepActive = hasPrep(prep);
  const activePrep = prepActive ? prep : undefined;
  // How far the printed content stays clear of the sheet edge: the mark
  // margin with prep, the page margin without.
  const edgeClearanceMm = prepActive ? Math.max(0, prep.bleedMm) + prepMarkMarginMm(prep) : Math.max(0, opts.marginMm);
  const hardwareTooTight = hardware > 0 && edgeClearanceMm + 1e-9 < hardware;
  const cutCount = cutPaths.filter((p) => p.kind !== 'regmark').length;
  const armsIssues = printThenCut && regStyle === 'graphtec-arms' ? armsProblems(opts, prep) : [];
  const linkedCutter = profile?.cutterMachineId ? listMachines().find((m) => m.id === profile.cutterMachineId) : undefined;

  /** Pick a printer: its card's settings become the starting point (every
   *  field stays overridable). Back to "system dialog" keeps what is set. */
  const applyProfile = (id: string) => {
    setProfileId(id);
    const picked = id ? profiles.find((p) => p.id === id) ?? null : null;
    if (!picked) return;
    setOpts(profilePrintOptions(picked));
    setPrep(picked.defaults.prep);
    setRegMarkCustom(false);
    setPrintThenCut(picked.printThenCut);
  };

  const selectPageSize = (row: PageRow) => {
    // A profile page carries its size along; a built-in drops the field.
    setOpts(row.custom ? { ...opts, pageSize: row.id, pageMm: [row.w, row.h] } : { ...opts, pageSize: row.id, pageMm: undefined });
  };

  /** Switch the vendor mark style. Arm/stroke re-prefill from the style's
   *  defaults on every switch until the operator edits them by hand
   *  (regMarkCustom); switching back to Generic drops the overrides. */
  const applyRegMarkStyle = (style: RegMarkStyle) => {
    if (style === regStyle) return;
    if (style === 'generic') setRegMarkCustom(false);
    setPrep(p => style === 'generic'
      ? { ...p, regMarkStyle: 'generic', regMarkArmMm: undefined, regMarkStrokeMm: undefined }
      : regMarkCustom
        ? { ...p, regMarkStyle: style }
        : { ...p, regMarkStyle: style, regMarkArmMm: REG_MARK_DEFAULTS[style].armMm, regMarkStrokeMm: REG_MARK_DEFAULTS[style].strokeMm });
  };

  /** Registration marks off means nothing for a cutter to line up on. */
  const setRegistrationMarks = (on: boolean) => {
    setPrep({ ...prep, registrationMarks: on });
    if (!on) setPrintThenCut(false);
  };

  const applyPrepPreset = (preset: PrintPrep) => {
    setPrep(preset);
    setRegMarkCustom(false);
    if (!preset.registrationMarks) setPrintThenCut(false);
  };

  /** Print then cut: the sheet gets registration marks the cutter reads
   *  (the picked printer's style, else Graphtec ARMS — the one read
   *  optically today) and the scale-check block, since a rescaled print
   *  can never line up with its cut. */
  const togglePrintThenCut = (on: boolean) => {
    setPrintThenCut(on);
    if (!on) return;
    const style: RegMarkStyle = regStyle !== 'generic' ? regStyle : (profile?.regMarkStyle ?? 'graphtec-arms');
    setPrep((p) => ({
      ...p,
      registrationMarks: true,
      scaleCheck: true,
      regMarkStyle: style,
      // A vendor style needs its arm/stroke; a style already in place keeps
      // whatever the operator dialled in.
      ...((p.regMarkStyle ?? 'generic') === 'generic' ? { regMarkArmMm: REG_MARK_DEFAULTS[style].armMm, regMarkStrokeMm: REG_MARK_DEFAULTS[style].strokeMm } : {}),
    }));
  };

  const handlePrint = async () => {
    // A tray other than the printer's default is staged in the queue's
    // per-user preference so the print dialog opens on it, and put back
    // once the dialog has closed (`onDone`, printer.ts).
    const tray = effectiveTray;
    let staged: TraySet | null = null;
    if (queueName && tray !== null) {
      try {
        staged = await setDriverTray(queueName, tray);
      } catch (e) {
        toast.error((e as Error).message, { title: t('Paper tray') });
        return;
      }
    }
    const restore = () => {
      if (!queueName || !staged) return;
      void restoreDriverTray(queueName, staged.previous).catch((e: unknown) => {
        toast.error(tf('The paper tray could not be put back: {error}', { error: (e as Error).message }), { title: t('Paper tray') });
      });
    };
    let placement: PrintPlacement | null;
    try {
      placement = printCanvas(opts, activePrep, staged ? { onDone: restore } : undefined);
    } catch (e) {
      restore();
      toast.error((e as Error).message, { title: t('Print failed') });
      return;
    }
    // Log the job with what a cutter needs to line up on THAT sheet: the
    // placement the printer drew and the cut paths as they are right now.
    let job: PrintJob | null = null;
    if (placement) {
      const cuts = cutPaths.filter((c) => c.kind !== 'regmark');
      const spec = resolveRegMarkSpec(regStyle, prep.regMarkArmMm, prep.regMarkStrokeMm);
      const { sheet, box } = printSheetAndBox(opts, activePrep);
      job = recordPrintJob({
        label: documentLabel() || t('Untitled'),
        profileId,
        profileName: profile?.name ?? '',
        printerName: profile?.systemPrinter ?? '',
        opts,
        prep: prep ?? defaultPrintPrep,
        sheet,
        viewBox: placement.viewBox,
        scale: placement.layout.scale,
        marks: activePrep?.registrationMarks ? { style: regStyle, armMm: spec.armMm, strokeMm: spec.strokeMm, rect: box } : undefined,
        linkInfo: activePrep?.barcodeBand?.linkInfo ?? '',
        status: 'submitted',
        cutSnapshot: cuts,
        cutCount: cuts.length,
      });
    }
    close();
    const pending = job?.cut === 'pending' ? job : null;
    if (pending && sendToPlotterAfter) {
      toast.show({
        kind: 'info',
        title: t('Print job submitted'),
        message: t('Once the sheet leaves the printer, its cut job is waiting.'),
        duration: 15000,
        action: {
          label: t('Send to plotter'),
          onClick: () => {
            const store = useEditor.getState();
            store.setPlotterPrintJobId(pending.id);
            store.setModal('showPlotter', true);
          },
        },
      });
    }
  };
  const handlePDF = () => {
    void exportPDFReal({ pageSize: opts.pageSize, pageMm: opts.pageMm, orientation: opts.orientation, prep: activePrep })
      .catch((e: unknown) => toast.error((e as Error).message, { title: t('Export failed') }));
    close();
  };
  const resetPrintSettings = () => {
    setOpts({ ...DEFAULT_OPTS });
    setPrep(defaultPrintPrep);
    setRegMarkCustom(false);
    setBarcodeLink('');
    setPageQuery('');
    setPrepOpen(false);
    setPrintThenCut(false);
    setReviewedOutputAction(t('Reset print settings'));
  };
  const handlePrintJobPresetKeys = makeRovingKeys({
    selector: '[data-print-job-preset]',
    setReview: setReviewedPrintJobPreset,
    onNavigate: (button) => {
      const preset = PRINT_JOB_PRESETS[Number(button?.dataset.printJobPresetIndex ?? -1)];
      if (preset) setOpts({ ...preset.opts, pageMm: undefined });
    },
  });
  const orientationKeys = makeSegmentKeys({
    values: ['portrait', 'landscape'] as const,
    current: opts.orientation,
    apply: (next) => setOpts({ ...opts, orientation: next }),
  });
  const scalingKeys = makeSegmentKeys({
    values: ['actual', 'fit', 'fill'] as const,
    current: opts.fit,
    apply: (next) => setOpts({ ...opts, fit: next }),
  });
  const marginPresetKeys = makeSegmentKeys({
    values: MARGIN_PRESETS_MM.map(String),
    current: `${opts.marginMm}`,
    apply: (next) => setOpts({ ...opts, marginMm: Number(next) }),
    onReview: (button) => setReviewedMarginPreset(button?.dataset.review ?? ''),
  });
  const prepPresetKeys = makeSegmentKeys({
    values: PRINT_PREP_PRESETS.map(preset => preset.label),
    current: PRINT_PREP_PRESETS.find((preset) => prepMatches(prep, preset.prep))?.label ?? '',
    apply: (next) => {
      const preset = PRINT_PREP_PRESETS.find((item) => item.label === next);
      if (preset) applyPrepPreset(preset.prep);
    },
    onReview: (button) => setReviewedPrepPreset(button?.dataset.review ?? ''),
  });
  const regMarkStyleKeys = makeSegmentKeys({
    values: REG_MARK_STYLES.map(style => style.value),
    current: regStyle,
    apply: applyRegMarkStyle,
  });
  const bleedPresetKeys = makeSegmentKeys({
    values: BLEED_PRESETS_MM.map(String),
    current: `${prep.bleedMm}`,
    apply: (next) => setPrep({ ...prep, bleedMm: Number(next) }),
    onReview: (button) => setReviewedBleedPreset(button?.dataset.review ?? ''),
  });
  const handlePageSizeKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-page-size-option]'));
    if (buttons.length === 0) return;
    event.preventDefault();
    const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const selectedIndex = filteredPageSizes.findIndex((r) => r.id === opts.pageSize);
    const currentIndex = activeIndex >= 0 ? activeIndex : Math.max(0, selectedIndex);
    const columns = 2;
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : Math.min(buttons.length - 1, Math.max(0, currentIndex + (event.key === 'ArrowDown' ? columns : event.key === 'ArrowUp' ? -columns : event.key === 'ArrowRight' ? 1 : -1)));
    const nextRow = filteredPageSizes[nextIndex];
    if (!nextRow) return;
    selectPageSize(nextRow);
    requestAnimationFrame(() => buttons[nextIndex]?.focus());
  };
  // A profile-defined page shows its own name; a built-in its id.
  const pageRow = pageRows.find((r) => r.id === opts.pageSize);
  const pageW = pageRow?.w ?? PAGE_DIMS_MM.A4[0];
  const pageH = pageRow?.h ?? PAGE_DIMS_MM.A4[1];
  const pageName = pageRow ? (pageRow.custom ? pageRow.label : pageRow.id) : opts.pageSize;
  const landscape = opts.orientation === 'landscape';
  const pageSummaryLabel = `${pageName} ${landscape ? pageH : pageW}×${landscape ? pageW : pageH}mm`;
  const fitSummaryLabel = opts.fit === 'actual' ? t('Actual size') : opts.fit === 'fit' ? t('Fit to page') : t('Fill page');
  const prepSummaryLabel = prepActive
    ? [
      prep.bleedMm > 0 ? `${t('Bleed')} ${prep.bleedMm}mm` : null,
      prep.cropMarks ? t('Crop marks') : null,
      prep.registrationMarks ? t('Registration marks') : null,
      prep.registrationMarks && regStyle !== 'generic' ? t(regMarkStyleLabelKey(regStyle)) : null,
      prep.scaleCheck ? t('Scale check') : null,
      prep.pageInfo ? t('Page info') : null,
    ].filter(Boolean).join(' · ')
    : t('No prep');
  const printSummaryLabel = `${pageSummaryLabel} · ${t(opts.orientation === 'landscape' ? 'Landscape' : 'Portrait')} · ${fitSummaryLabel} · ${t('Margin')} ${opts.marginMm}mm · ${prepSummaryLabel}`
    + (profile ? ` · ${profile.name}` : '')
    + (printThenCut ? ` · ${t('Print then cut')}` : '');
  const formatJobPresetReview = (preset: { label: string; opts: PrintOptions }) => {
    const [presetWidth, presetHeight] = PAGE_DIMS_MM[preset.opts.pageSize as BuiltInPageSize];
    const presetPage = preset.opts.orientation === 'landscape'
      ? `${preset.opts.pageSize} ${presetHeight}×${presetWidth}mm`
      : `${preset.opts.pageSize} ${presetWidth}×${presetHeight}mm`;
    const presetFit = preset.opts.fit === 'actual' ? t('Actual size') : preset.opts.fit === 'fit' ? t('Fit to page') : t('Fill page');
    return `${t(preset.label)} · ${presetPage} · ${t(preset.opts.orientation === 'landscape' ? 'Landscape' : 'Portrait')} · ${presetFit} · ${t('Margin')} ${preset.opts.marginMm} mm`;
  };
  const formatPrepPresetReview = (preset: { label: string; prep: PrintPrep }) => {
    const marks = [
      `${t('Bleed')} ${preset.prep.bleedMm} mm`,
      preset.prep.cropMarks ? t('Crop marks') : null,
      preset.prep.registrationMarks ? t('Registration marks') : null,
      preset.prep.registrationMarks && (preset.prep.regMarkStyle ?? 'generic') !== 'generic' ? t(regMarkStyleLabelKey(preset.prep.regMarkStyle ?? 'generic')) : null,
      preset.prep.scaleCheck ? t('Scale check') : null,
      preset.prep.pageInfo ? t('Page info') : null,
    ].filter(Boolean).join(' · ');
    return `${t(preset.label)} · ${marks || t('No prep')}`;
  };

  const handlePageSearchActionKeys = makeRovingKeys({
    selector: '[data-page-search-action]',
    reviewKey: actionReviewKey('data-page-search-action'),
    fallbackToText: true,
    skipDisabled: true,
    guardEmpty: true,
    wrap: true,
    setReview: setReviewedPageSearchAction,
  });

  const handleOutputActionKeys = makeRovingKeys({
    selector: '[data-print-output-action]',
    reviewKey: actionReviewKey('data-print-output-action'),
    fallbackToText: true,
    skipDisabled: true,
    guardEmpty: true,
    setReview: setReviewedOutputAction,
  });

  const queue = profile?.systemPrinter ? system?.printers.find((p) => p.name === profile.systemPrinter) : undefined;

  return (
    <div
      className="absolute inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="print-dialog-title"
    >
      <div className="bg-panel border border-border rounded-lg w-[680px] max-w-[95%] p-4 shadow-2xl max-h-[calc(100vh-4rem)] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between mb-3 shrink-0">
          <h2 id="print-dialog-title" className="dialog-title">{t('Print')}</h2>
          <button onClick={close} className="btn-dialog-close" aria-label={t('Close')}><X size={14} aria-hidden="true" /></button>
        </div>
        {/* Left column scrolls; the footer stays pinned at its bottom and the
            preview column keeps its own sizing — short-window layout. */}
        <div className="flex gap-4 flex-1 min-h-0">
        <div className="w-[320px] shrink-0 flex flex-col min-h-0">
        <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="mb-2">
          <div className="field-label mb-1">{t('Printer')}</div>
          <div className="flex items-center gap-1">
            <select
              className="input text-xs py-1! flex-1 min-w-0"
              value={profileId}
              onChange={(e) => applyProfile(e.target.value)}
              aria-label={t('Printer')}
            >
              <option value="">{t('System print dialog')}</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <button
              type="button"
              className="btn px-1.5! py-1! text-[10px]! flex items-center gap-1 shrink-0"
              onClick={() => { close(); useEditor.getState().setModal('showPrinterManager', true); }}
              title={t('Manage printers, page sizes and the print queue')}
              aria-label={t('Manage printers…')}
            >
              <Settings2 size={12} aria-hidden="true" />
            </button>
          </div>
          <div className="mt-1 flex items-center gap-1 text-[10px] text-muted min-h-[14px]">
            {profile?.systemPrinter ? (
              <>
                <span className="truncate" title={profile.systemPrinter}>{profile.systemPrinter}</span>
                {system === null ? null : system.error ? (
                  <span className="text-warning" title={system.error}>{t('Printer status unavailable')}</span>
                ) : queue ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span data-printer-status={queue.status} className={queue.status === 'idle' ? 'text-success' : 'text-warning'}>
                      {t(printerStatusLabelKey(queue.status))}
                    </span>
                  </>
                ) : (
                  <span className="text-warning">{t('Not installed on this computer')}</span>
                )}
                <button
                  type="button"
                  className="ml-auto text-muted hover:text-ink p-0.5 disabled:opacity-40"
                  onClick={() => { setSystem(null); void fetchSystemPrinters().then(setSystem); }}
                  disabled={system === null}
                  aria-label={t('Refresh printer status')}
                  title={t('Refresh printer status')}
                >
                  <RefreshCw size={11} aria-hidden="true" />
                </button>
              </>
            ) : (
              <span>{t('Pick the printer in the system print dialog.')}</span>
            )}
          </div>
          {profile?.systemPrinter && shownTrays && shownTrays.trays.length > 0 && (
            <div className="mt-1 flex items-center gap-1">
              <span className="text-[10px] text-muted shrink-0">{t('Paper tray')}</span>
              <select
                className="input text-[10px] py-0.5! flex-1 min-w-0"
                value={effectiveTray === null ? '' : String(effectiveTray)}
                onChange={(e) => setTraySource(e.target.value === '' ? null : Number(e.target.value))}
                aria-label={t('Paper tray')}
                data-print-tray
                title={t('Opens the print dialog on this tray for this one print; the printer’s own default stays as it was.')}
              >
                <option value="">{t('Printer default')}</option>
                {shownTrays.trays.map((tray) => <option key={tray.source} value={String(tray.source)}>{t(trayDisplayName(tray))}</option>)}
              </select>
            </div>
          )}
          {hardwareTooTight && profile && (
            <div className="mt-1 rounded border border-warning/50 bg-warning/10 px-2 py-1.5 text-[10px] text-warning leading-snug" role="alert" data-print-hardware-warning>
              {tf('Content sits {a} mm from the sheet edge; this printer cannot print within {b} mm of it.', { a: fmtNum(edgeClearanceMm), b: fmtNum(hardware) })}
            </div>
          )}
        </div>
        <div className="mb-2">
          <div className="field-label">{t('Print job presets')}</div>
          <PresetRow
            statusId="print-job-preset-review-status"
            className="grid grid-cols-2 gap-1"
            label={t('Print job preset actions')}
            title={t('Use arrow keys to review print job presets')}
            onKeyDown={handlePrintJobPresetKeys}
            reviewingLabel={t('Reviewing')}
            reviewed={reviewedPrintJobPreset}
            fallback={printSummaryLabel}
            actionAttr="data-print-job-preset"
            setReviewed={setReviewedPrintJobPreset}
            items={PRINT_JOB_PRESETS.map((preset) => {
              const active = opts.pageSize === preset.opts.pageSize
                && opts.orientation === preset.opts.orientation
                && opts.fit === preset.opts.fit
                && Math.abs(opts.marginMm - preset.opts.marginMm) < 0.001;
              return {
                key: preset.label,
                className: `rounded-md border px-2 py-1 text-[10px] transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`,
                pressed: active,
                onClick: () => setOpts({ ...preset.opts, pageMm: undefined }),
                title: t(`${preset.label} settings`),
                data: { 'print-job-preset-index': PRINT_JOB_PRESETS.indexOf(preset), review: formatJobPresetReview(preset) },
                children: t(preset.label),
              };
            })}
          />
        </div>
        <Field label={t('Page size')}>
          <div className="space-y-1">
            <div className="input-num flex items-center gap-1.5 px-2 py-1 focus-within:border-accent2">
              <input
                value={pageQuery}
                onChange={(e) => setPageQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && filteredPageSizes[0]) {
                    e.preventDefault();
                    selectPageSize(filteredPageSizes[0]);
                    return;
                  }
                  if (e.key === 'ArrowDown' && filteredPageSizes[0]) {
                    e.preventDefault();
                    firstPageSizeRef.current?.focus();
                    return;
                  }
                  if (e.key === 'Escape' && pageQuery) {
                    e.preventDefault();
                    e.stopPropagation();
                    setPageQuery('');
                  }
                }}
                placeholder={t('Search page sizes…')}
                aria-label={t('Search page sizes…')}
                title={`${t('Press Enter to use first search result')} · ${t('Press Arrow Down to focus first page size')}`}
                className="min-w-0 flex-1 bg-transparent outline-hidden text-xs text-ink placeholder:text-muted/70"
              />
              <span className="text-[10px] text-muted tabular-nums whitespace-nowrap" aria-live="polite">
                {normalizedPageQuery ? `${filteredPageSizes.length} / ${pageRows.length} ${t('matches')}` : `${pageRows.length} ${t('sizes')}`}
              </span>
              {pageQuery && (
                <SearchableListActions
                  statusId="print-page-search-action-review-status"
                  className="flex items-center gap-1.5 shrink-0"
                  label={t('Page size search actions')}
                  title={t('Use arrow keys to review page size search actions')}
                  onKeyDown={handlePageSearchActionKeys}
                  reviewingLabel={t('Reviewing')}
                  reviewed={reviewedPageSearchAction}
                  fallback={t('Page size search actions')}
                  actionAttr="data-page-search-action"
                  setReviewed={setReviewedPageSearchAction}
                  first={{
                    label: t('Use First'),
                    review: t('Use first search result'),
                    title: t('Use first search result'),
                    className: 'text-[10px] text-accent2 hover:text-accent disabled:opacity-40',
                    onActivate: () => { if (filteredPageSizes[0]) selectPageSize(filteredPageSizes[0]); },
                    disabled: filteredPageSizes.length === 0,
                  }}
                  clear={{
                    label: t('Clear search'),
                    review: t('Clear search'),
                    title: t('Clear search'),
                    className: 'text-[10px] text-accent2 hover:text-accent',
                    onActivate: () => setPageQuery(''),
                  }}
                />
              )}
            </div>
            <div id="print-page-size-review-status" className="sr-only" aria-live="polite">
              {reviewedPageSize
                ? `${t('Reviewing')} ${reviewedPageSize.label} ${reviewedPageSizeIndex + 1} / ${filteredPageSizes.length}. ${t('Use arrow keys to review page sizes')}`
                : t('No page sizes found.')}
            </div>
            <div
              className="grid grid-cols-2 gap-1"
              role="listbox"
              aria-label={t('Page size')}
              aria-describedby="print-page-size-review-status"
              title={t('Use arrow keys to review page sizes')}
              onKeyDown={handlePageSizeKeys}
            >
              {filteredPageSizes.map((row) => {
                const active = opts.pageSize === row.id;
                return (
                  <button
                    key={row.id}
                    ref={row === filteredPageSizes[0] ? firstPageSizeRef : undefined}
                    type="button"
                    data-page-size-option
                    data-page-size-custom={row.custom ? 'true' : undefined}
                    role="option"
                    aria-selected={active}
                    onClick={() => selectPageSize(row)}
                    className={`rounded-md border px-2 py-1 text-left text-xs transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                  >
                    <span className="block font-medium truncate">{row.label}</span>
                    <span className="block text-[10px] opacity-80">{row.w} × {row.h} mm</span>
                  </button>
                );
              })}
            </div>
            {filteredPageSizes.length === 0 && (
              <div className="flex flex-col items-start gap-2 text-[11px] text-muted">
                <span>{t('No page sizes found.')}</span>
                {pageQuery && (
                  <button
                    type="button"
                    className="btn py-1! px-2! text-[10px]"
                    onClick={() => setPageQuery('')}
                  >
                    {t('Clear search')}
                  </button>
                )}
              </div>
            )}
          </div>
        </Field>
        <Field label={t('Orientation')}>
          <div
            className="grid grid-cols-2 gap-1"
            role="group"
            aria-label={t('Orientation')}
            onKeyDown={orientationKeys}
            title={t('Use Left/Right arrows to switch options')}
          >
            {(['portrait', 'landscape'] as const).map((mode) => {
              const active = opts.orientation === mode;
              const label = mode === 'portrait' ? t('Portrait') : t('Landscape');
              return (
                <button
                  key={mode}
                  type="button"
                  data-value={mode}
                  aria-pressed={active}
                  className={`rounded-md border px-2 py-1 text-xs transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                  onClick={() => setOpts({ ...opts, orientation: mode })}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Field>
        <Field label={t('Scaling')}>
          <div
            className="grid grid-cols-3 gap-1"
            role="group"
            aria-label={t('Scaling')}
            onKeyDown={scalingKeys}
            title={t('Use Left/Right arrows to switch options')}
          >
            {(['actual', 'fit', 'fill'] as const).map((mode) => {
              const active = opts.fit === mode;
              const label = mode === 'actual' ? t('Actual size') : mode === 'fit' ? t('Fit to page') : t('Fill page');
              return (
                <button
                  key={mode}
                  type="button"
                  data-value={mode}
                  aria-pressed={active}
                  className={`rounded-md border px-1.5 py-1 text-[11px] transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                  onClick={() => setOpts({ ...opts, fit: mode })}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </Field>
        <Field label={t('Margin (mm)')}>
          <div className="space-y-1">
            <input type="number" className="input-num" value={opts.marginMm} min={0} max={100} onChange={(e) => setOpts({ ...opts, marginMm: +e.target.value })} />
            <PresetRow
              statusId="print-margin-preset-review-status"
              className="grid grid-cols-6 gap-1"
              role="group"
              label={t('Margin presets')}
              title={t('Use Left/Right arrows to switch options')}
              onKeyDown={marginPresetKeys}
              reviewingLabel={t('Reviewing')}
              reviewed={reviewedMarginPreset}
              fallback={`${t('Margin')} ${opts.marginMm} mm`}
              setReviewed={setReviewedMarginPreset}
              items={MARGIN_PRESETS_MM.map((margin) => {
                const active = Math.abs(opts.marginMm - margin) < 0.001;
                return {
                  key: margin,
                  className: `h-6 rounded border text-[10px] transition-colors ${active ? 'bg-accent/20 border-accent text-accent' : 'bg-panel2 border-border hover:bg-panel3 text-ink'}`,
                  pressed: active,
                  onClick: () => setOpts({ ...opts, marginMm: margin }),
                  title: `${t('Set margin to')} ${margin} mm`,
                  data: { value: `${margin}`, review: `${t('Margin')} ${margin} mm` },
                  children: margin,
                };
              })}
            />
          </div>
        </Field>

        <div className="mt-3 border-t border-border pt-2">
          <button
            type="button"
            onClick={() => setPrepOpen(o => !o)}
            className="w-full flex items-center justify-between field-label mb-0! text-[11px] hover:text-ink transition-colors"
            aria-expanded={prepOpen}
            aria-controls="print-prep-body"
          >
            <span className="flex items-center gap-1">
              {prepOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
              {t('Print Prep')}
            </span>
            {prepActive && !prepOpen && <span className="text-[10px] text-success normal-case tracking-normal">{t('on')}</span>}
          </button>
          {prepOpen && (
            <div id="print-prep-body" className="mt-2 space-y-2">
              {(regStyle !== 'generic' || prep.scaleCheck === true) && (
                <div className="rounded border border-warning/50 bg-warning/10 px-2 py-1.5 text-[10px] text-warning leading-snug" role="note">
                  {t('Print at 100% / Actual size. Measure the check block before cutting.')}
                </div>
              )}
              <div>
                <div className="field-label">{t('Print Prep presets')}</div>
                <PresetRow
                  statusId="print-prep-preset-review-status"
                  className="grid grid-cols-4 gap-1"
                  role="group"
                  label={t('Print Prep presets')}
                  title={t('Use Left/Right arrows to switch options')}
                  onKeyDown={prepPresetKeys}
                  reviewingLabel={t('Reviewing')}
                  reviewed={reviewedPrepPreset}
                  fallback={prepSummaryLabel}
                  setReviewed={setReviewedPrepPreset}
                  items={PRINT_PREP_PRESETS.map((preset) => {
                    const active = prepMatches(prep, preset.prep);
                    return {
                      key: preset.label,
                      className: `rounded-md border px-2 py-1 text-[10px] transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`,
                      pressed: active,
                      onClick: () => applyPrepPreset(preset.prep),
                      title: t(`${preset.label} settings`),
                      data: { value: preset.label, review: formatPrepPresetReview(preset) },
                      children: t(preset.label),
                    };
                  })}
                />
              </div>
              <Field label={t('Bleed (mm)')}>
                <div className="space-y-1">
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    className="input-num"
                    value={prep.bleedMm}
                    onChange={(e) => {
                      const v = Math.min(10, Math.max(0, Number(e.target.value) || 0));
                      setPrep({ ...prep, bleedMm: v });
                    }}
                  />
                  <PresetRow
                    statusId="print-bleed-preset-review-status"
                    className="grid grid-cols-6 gap-1"
                    role="group"
                    label={t('Bleed presets')}
                    title={t('Use Left/Right arrows to switch options')}
                    onKeyDown={bleedPresetKeys}
                    reviewingLabel={t('Reviewing')}
                    reviewed={reviewedBleedPreset}
                    fallback={`${t('Bleed')} ${prep.bleedMm} mm`}
                    setReviewed={setReviewedBleedPreset}
                    items={BLEED_PRESETS_MM.map((bleed) => {
                      const active = Math.abs(prep.bleedMm - bleed) < 0.001;
                      return {
                        key: bleed,
                        className: `h-6 rounded border text-[10px] transition-colors ${active ? 'bg-accent/20 border-accent text-accent' : 'bg-panel2 border-border hover:bg-panel3 text-ink'}`,
                        pressed: active,
                        onClick: () => setPrep({ ...prep, bleedMm: bleed }),
                        title: `${t('Set bleed to')} ${bleed} mm`,
                        data: { value: `${bleed}`, review: `${t('Bleed')} ${bleed} mm` },
                        children: bleed,
                      };
                    })}
                  />
                </div>
              </Field>
              <ToggleRow
                label={t('Crop marks')}
                checked={prep.cropMarks}
                onChange={(v) => setPrep({ ...prep, cropMarks: v })}
              />
              <ToggleRow
                label={t('Registration marks')}
                checked={prep.registrationMarks}
                onChange={setRegistrationMarks}
              />
              <Field label={t('Registration mark style')}>
                <div
                  className="grid grid-cols-4 gap-1"
                  role="group"
                  aria-label={t('Registration mark style')}
                  onKeyDown={regMarkStyleKeys}
                  title={t('Use Left/Right arrows to switch options')}
                >
                  {REG_MARK_STYLES.map((style) => {
                    const active = regStyle === style.value;
                    return (
                      <button
                        key={style.value}
                        type="button"
                        data-value={style.value}
                        aria-pressed={active}
                        className={`rounded-md border px-1 py-1 text-[10px] leading-tight transition ${active ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink hover:border-accent2/60'}`}
                        onClick={() => applyRegMarkStyle(style.value)}
                        title={`${t('Set registration mark style to')} ${t(style.label)}`}
                      >
                        {t(style.label)}
                      </button>
                    );
                  })}
                </div>
                {regStyle !== 'generic' && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <input
                      type="number"
                      min={2}
                      max={40}
                      step={0.5}
                      className="input-num w-16! py-0.5! text-center"
                      value={prep.regMarkArmMm ?? REG_MARK_DEFAULTS[regStyle].armMm}
                      onChange={(e) => {
                        setRegMarkCustom(true);
                        setPrep(p => ({ ...p, regMarkArmMm: Math.min(40, Math.max(2, parseFloat(e.target.value) || REG_MARK_DEFAULTS[regStyle].armMm)) }));
                      }}
                      aria-label={t('Registration mark arm (mm)')}
                      title={t('L-arm length in mm — follows the style default until edited.')}
                    />
                    <span className="text-[10px] text-muted">mm</span>
                    <input
                      type="number"
                      min={0.05}
                      max={2}
                      step={0.05}
                      className="input-num w-16! py-0.5! text-center"
                      value={prep.regMarkStrokeMm ?? REG_MARK_DEFAULTS[regStyle].strokeMm}
                      onChange={(e) => {
                        setRegMarkCustom(true);
                        setPrep(p => ({ ...p, regMarkStrokeMm: Math.min(2, Math.max(0.05, parseFloat(e.target.value) || REG_MARK_DEFAULTS[regStyle].strokeMm)) }));
                      }}
                      aria-label={t('Registration mark stroke (mm)')}
                      title={t('Stroke width in mm — follows the style default until edited.')}
                    />
                    <span className="text-[10px] text-muted">mm</span>
                    <button
                      type="button"
                      className="text-[10px] text-muted hover:text-ink underline-offset-2 hover:underline transition-colors"
                      onClick={() => {
                        setRegMarkCustom(false);
                        const base = REG_MARK_DEFAULTS[regStyle];
                        setPrep(p => ({ ...p, regMarkArmMm: base.armMm, regMarkStrokeMm: base.strokeMm }));
                      }}
                      title={t('Reset arm and stroke to the style defaults.')}
                    >
                      {t('Style default')}
                    </button>
                  </div>
                )}
              </Field>
              <ToggleRow
                label={t('Scale check')}
                checked={prep.scaleCheck === true}
                onChange={(v) => setPrep({ ...prep, scaleCheck: v })}
                hint={t('Prints a 50 × 9 mm block — measure it to verify 100% scale before cutting')}
              />
              <ToggleRow
                label={t('Data-Link barcode')}
                checked={!!prep.barcodeBand}
                onChange={(v) => setPrep({
                  ...prep,
                  // A stale/invalid typed link never reaches the geometry
                  // layer (which throws) — the toggle seeds the safe default.
                  barcodeBand: v ? { linkInfo: isValidLinkInfo(barcodeLink) ? barcodeLink : 'ANCHOR01' } : undefined,
                })}
                hint={t('Graphtec roll-media CODE39 band + 50×9 mm Start Mark for Data-Link job handoff')}
              />
              {!!prep.barcodeBand && (
                <div className="flex items-center gap-2 mt-1">
                  <span className="text-[10px] text-muted">{t('Link info (9 chars, not starting with G)')}</span>
                  <input
                    type="text"
                    className="input text-xs py-0.5! px-1.5! w-32 tabular-nums"
                    value={barcodeLink || prep.barcodeBand.linkInfo}
                    maxLength={9}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setBarcodeLink(val);
                      if (isValidLinkInfo(val)) {
                        setPrep(p => ({ ...p, barcodeBand: { linkInfo: val } }));
                      }
                    }}
                    aria-label={t('Data-Link link info')}
                  />
                  {barcodeLink.startsWith('G') && (
                    <span className="text-[10px] text-rose-500">{t('Link info must not start with G (reserved).')}</span>
                  )}
                </div>
              )}
              <ToggleRow
                label={t('Page info')}
                checked={prep.pageInfo}
                onChange={(v) => setPrep({ ...prep, pageInfo: v })}
              />
            </div>
          )}
        </div>

        {/* Print then cut — the sheet's cut job is logged with its marks so
            the plotter can line up on what the printer drew. */}
        <div className="mt-3 border-t border-border pt-2" data-print-then-cut={printThenCut ? 'on' : 'off'}>
          <ToggleRow
            label={t('Print then cut')}
            checked={printThenCut}
            onChange={togglePrintThenCut}
            hint={t('Prints registration marks and queues the cut paths with the sheet for the plotter')}
          />
          {printThenCut && (
            <div className="mt-2 space-y-1.5 text-[10px]">
              <div className="flex items-center gap-1.5 text-muted">
                <Scissors size={11} aria-hidden="true" className="shrink-0" />
                {cutCount > 0
                  ? tf('{n} cut paths queued with this sheet', { n: cutCount })
                  : <span className="text-warning">{t('No cut paths on the canvas — add a Cut Contour first.')}</span>}
              </div>
              {armsIssues.map((problem) => (
                <div key={problem} className="flex items-center gap-1.5" role="alert" data-arms-problem={problem}>
                  <span className="text-warning flex-1">{t(problem)}</span>
                  {problem === 'ARMS marks are too close to the sheet edge' && (
                    <button
                      type="button"
                      className="btn py-0.5! px-1.5! text-[10px]!"
                      onClick={() => setPrep({ ...prep, markMarginMm: markMarginForArms(prep) })}
                      title={t('Widen the mark margin to the 50 mm Graphtec asks for')}
                    >
                      {t('Set 50 mm mark margin')}
                    </button>
                  )}
                </div>
              ))}
              <ToggleRow
                label={t('Offer to send to the plotter after printing')}
                checked={sendToPlotterAfter}
                onChange={setSendToPlotterAfter}
              />
              <div className="text-muted">
                {linkedCutter
                  ? tf('Cut on {name}', { name: linkedCutter.name })
                  : (profile ? t('No cutter linked to this printer yet — pick one in Printer Manager.') : t('Link a cutter to a printer in Printer Manager to route sheets automatically.'))}
              </div>
            </div>
          )}
        </div>

        <div className="mt-3 rounded border border-accent2/40 bg-accent2/10 px-2 py-1.5 text-[10px] text-accent2 flex items-center gap-1.5 tabular-nums" title={t('Final print summary before PDF or Print')}>
          <Printer size={12} aria-hidden="true" className="shrink-0" />
          <span className="font-medium">{t('Ready to print')}:</span>
          <span>{printSummaryLabel}</span>
        </div>
        </div>

        <ReviewedFooter
          statusId="print-output-action-review-status"
          className="flex justify-end gap-2 mt-3 shrink-0"
          label={t('Print output actions')}
          title={t('Use Left/Right arrows to switch options')}
          onKeyDown={handleOutputActionKeys}
          reviewingLabel={t('Reviewing')}
          reviewed={reviewedOutputAction}
          fallback={t('Print output actions')}
          actionAttr="data-print-output-action"
          setReviewed={setReviewedOutputAction}
          actions={[
            { children: t('Cancel'), review: t('Cancel'), className: 'btn', onClick: close },
            { children: t('Reset'), review: t('Reset print settings'), className: 'btn', onClick: resetPrintSettings, title: t('Reset print settings') },
            { children: <><FileText size={12} aria-hidden="true" /> PDF</>, review: 'PDF', className: 'btn flex items-center gap-1', onClick: handlePDF, title: t('Save as vector PDF (skips the system print dialog)') },
            { children: <><Printer size={12} aria-hidden="true" /> {t('Print')}</>, review: t('Print'), className: 'btn-primary flex items-center gap-1', onClick: () => { void handlePrint(); } },
          ]}
        />
        </div>

        {/* Live WYSIWYG preview of the sheet: page, margins, fit, prep marks
            and the printer's unprintable band. */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="field-label">{t('Preview')}</div>
          <PrintPreview
            opts={opts}
            prep={activePrep}
            hardware={profile?.margins}
            refreshKey={open}
            className="w-full flex-1 min-h-[280px] bg-panel2 border border-border rounded-sm"
          />
          {profile && (profile.margins.left > 0 || profile.margins.top > 0 || profile.margins.right > 0 || profile.margins.bottom > 0) && (
            <div className="mt-1 text-[10px] text-muted">
              <span className="inline-block w-2 h-2 align-[-1px] mr-1 bg-[#e11d48]/20 border border-[#e11d48]/60" aria-hidden="true" />
              {tf('Unprintable band: {left} / {top} / {right} / {bottom} mm (left / top / right / bottom)', { left: profile.margins.left, top: profile.margins.top, right: profile.margins.right, bottom: profile.margins.bottom })}
            </div>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block mb-2"><div className="field-label">{label}</div>{children}</label>;
}

function ToggleRow({ label, checked, onChange, title, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string; hint?: string }) {
  return (
    <div>
      <label className="flex items-center justify-between text-xs cursor-pointer" title={title}>
        <span>{label}</span>
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      </label>
      {hint && <div className="mt-0.5 text-[10px] text-muted leading-snug">{hint}</div>}
    </div>
  );
}
