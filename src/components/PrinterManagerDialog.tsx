import { useEffect, useState } from 'react';
import { X, Plus, Printer, History, RefreshCw, Scissors, RotateCcw, Trash2 } from 'lucide-react';
import { useEditor } from '../store/editor';
import {
  COMMON_ROLL_WIDTHS_MM,
  deletePrinterProfile,
  duplicatePrinterProfile,
  HARDWARE_MARGIN_PRESETS,
  listPrinterProfiles,
  loadPrinterPrefs,
  newPaperSizePreset,
  newPrinterProfileDraft,
  printerProfileDraft,
  savePrinterPrefs,
  savePrinterProfile,
  type PrinterMargins,
  type PrinterProfile,
  type PrinterProfileDraft,
} from '../lib/printerProfiles';
import { isBuiltInPageSize, pageSizeMm } from '../lib/printPage';
import { listMachines } from '../lib/plotterRecords';
import { fetchSystemPrinters, printerStatusLabelKey, suggestProfileName, type SystemPrinter, type SystemPrinterList } from '../lib/systemPrinters';
import { clearPrintJobs, listPrintJobs, removePrintJob, updatePrintJob, type PrintJob } from '../lib/printJobs';
import type { RegMarkStyle } from '../lib/regMarkGeometry';
import { showConfirm } from '../lib/confirm';
import { tf, useT } from '../lib/i18n';
import { toast } from '../lib/toast';
import { useEscapeClose } from '../lib/hooks/useEscapeClose';
import { useFocusRestore } from '../lib/hooks/useFocusRestore';
import { ReviewedFooter } from './ui/ReviewedFooter';
import { actionReviewKey, makeRovingKeys, useReviewedAction } from './ui/useRovingActions';

type Tab = 'printers' | 'queue';

/** Margin sides, labelled — spelled out key by key for the i18n guard. */
const SIDE_LABEL = { left: 'Left', top: 'Top', right: 'Right', bottom: 'Bottom' } as const;
const REG_MARK_STYLES: Array<{ value: RegMarkStyle; label: string }> = [
  { value: 'graphtec-arms', label: 'Graphtec ARMS' },
  { value: 'roland', label: 'Roland' },
  { value: 'silhouette', label: 'Silhouette' },
  { value: 'generic', label: 'Generic press' },
];

/** Short locale date-time for the queue rows. */
function formatTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** "A4 210×297mm" / "Roll 610 610×1000mm", orientation applied. */
function pageLabel(opts: PrintJob['opts']): string {
  const [w, h] = pageSizeMm(opts.pageSize, opts.pageMm);
  const landscape = opts.orientation === 'landscape';
  // A built-in shows its id; a profile page only its size (its id is internal).
  return `${isBuiltInPageSize(opts.pageSize) ? `${opts.pageSize} ` : ''}${landscape ? h : w}×${landscape ? w : h}mm`;
}

export function PrinterManagerDialog() {
  const t = useT();
  const open = useEditor(s => s.showPrinterManager);
  const close = () => useEditor.getState().setModal('showPrinterManager', false);
  useEscapeClose(open, close);
  useFocusRestore(open);

  const [tab, setTab] = useState<Tab>('printers');
  const [profiles, setProfiles] = useState<PrinterProfile[]>(() => listPrinterProfiles());
  // null = a new, unsaved card.
  const [selectedId, setSelectedId] = useState<string | null>(() => listPrinterProfiles()[0]?.id ?? null);
  const [draft, setDraft] = useState<PrinterProfileDraft | null>(() => {
    const first = listPrinterProfiles()[0];
    return first ? printerProfileDraft(first) : null;
  });
  const [dirty, setDirty] = useState(false);
  const [system, setSystem] = useState<SystemPrinterList | null>(null);
  const [machines] = useState(() => listMachines());
  const [jobs, setJobs] = useState<PrintJob[]>(() => listPrintJobs());
  const [newPaper, setNewPaper] = useState({ name: '', w: 297, h: 420 });
  const [reviewedAction, setReviewedAction] = useReviewedAction();
  const handleActionKeys = makeRovingKeys({
    selector: '[data-printer-manager-action]',
    reviewKey: actionReviewKey('data-printer-manager-action'),
    fallbackToText: true,
    skipDisabled: true,
    guardEmpty: true,
    setReview: setReviewedAction,
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void fetchSystemPrinters().then((list) => { if (alive) setSystem(list); });
    return () => { alive = false; };
  }, [open]);

  if (!open) return null;

  const reload = (selectId: string | null) => {
    const next = listPrinterProfiles();
    setProfiles(next);
    const id = selectId && next.some((p) => p.id === selectId) ? selectId : next[0]?.id ?? null;
    setSelectedId(id);
    const picked = id ? next.find((p) => p.id === id) ?? null : null;
    setDraft(picked ? printerProfileDraft(picked) : null);
    setDirty(false);
  };

  const select = (id: string) => {
    if (dirty) return; // the footer's Save / Discard decides first
    setSelectedId(id);
    const picked = profiles.find((p) => p.id === id) ?? null;
    setDraft(picked ? printerProfileDraft(picked) : null);
  };

  const update = (patch: Partial<PrinterProfileDraft>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setDirty(true);
  };

  /** A new card, pre-filled from the first installed queue that has none. */
  const addPrinter = () => {
    const taken = new Set(profiles.map((p) => p.systemPrinter));
    const fresh = system?.printers.find((p) => !taken.has(p.name));
    setSelectedId(null);
    setDirty(true);
    setDraft(newPrinterProfileDraft(fresh ? { name: suggestProfileName(fresh), systemPrinter: fresh.name } : {}));
  };

  const save = (): PrinterProfile | null => {
    if (!draft) return null;
    try {
      const rec = savePrinterProfile(draft);
      reload(rec.id);
      toast.success(t('Printer saved'), { title: rec.name });
      return rec;
    } catch (e) {
      toast.error((e as Error).message, { title: t('Printer manager') });
      return null;
    }
  };

  const remove = async () => {
    if (!selectedId) return;
    const rec = profiles.find((p) => p.id === selectedId);
    if (!(await showConfirm({ message: tf('Delete printer {name}? Its page sizes and defaults go with it.', { name: rec?.name ?? '' }), confirmLabel: t('Delete'), danger: true }))) return;
    if (loadPrinterPrefs().profileId === selectedId) savePrinterPrefs({ profileId: '' });
    deletePrinterProfile(selectedId);
    reload(null);
    toast.info(t('Printer deleted'));
  };

  const duplicate = () => {
    if (!selectedId) return;
    const copy = duplicatePrinterProfile(selectedId);
    if (copy) reload(copy.id);
  };

  /** Hand this printer (saved first when edited) to a fresh Print dialog. */
  const printWith = () => {
    const rec = dirty ? save() : profiles.find((p) => p.id === selectedId) ?? null;
    if (!rec) return;
    savePrinterPrefs({ profileId: rec.id });
    useEditor.getState().setModal('showPrinterManager', false);
    useEditor.getState().setModal('showPrint', true);
  };

  const openQueue = () => {
    setJobs(listPrintJobs());
    setTab('queue');
  };

  const sendToPlotter = (job: PrintJob) => {
    const store = useEditor.getState();
    store.setPlotterPrintJobId(job.id);
    store.setModal('showPrinterManager', false);
    store.setModal('showPlotter', true);
  };

  const reprint = (job: PrintJob) => {
    savePrinterPrefs({
      profileId: job.profileId,
      opts: job.opts,
      prep: job.prep,
      printThenCut: job.cutCount > 0,
    });
    useEditor.getState().setModal('showPrinterManager', false);
    useEditor.getState().setModal('showPrint', true);
  };

  const clearQueue = async () => {
    if (!(await showConfirm({ message: t('Clear the whole print log?'), confirmLabel: t('Clear'), danger: true }))) return;
    clearPrintJobs();
    setJobs([]);
  };

  const takeCurrentPrintSettings = () => {
    const prefs = loadPrinterPrefs();
    update({ defaults: { opts: prefs.opts, prep: prefs.prep } });
    toast.info(t('Current Print dialog settings captured as this printer’s default.'));
  };

  const systemOptions: SystemPrinter[] = system?.printers ?? [];
  const systemKnown = !!draft?.systemPrinter && systemOptions.some((p) => p.name === draft.systemPrinter);
  const marginPresetActive = draft ? HARDWARE_MARGIN_PRESETS.findIndex((p) => Object.entries(p.value).every(([k, v]) => Math.abs(draft.margins[k as keyof PrinterMargins] - v) < 0.005)) : -1;
  const queueStats = { pending: jobs.filter((j) => j.cut === 'pending').length, total: jobs.length };

  const num = (v: string, fallback: number): number => {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-60"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="printer-manager-title"
    >
      <div className="bg-panel border border-border rounded-lg w-[940px] max-w-[96%] max-h-[calc(100vh-4rem)] overflow-hidden flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-panel2 shrink-0">
          <h2 id="printer-manager-title" className="dialog-title flex items-center gap-2">
            <Printer size={14} aria-hidden="true" className="text-[#ff2e9a]" />
            {t('Printer manager')}
          </h2>
          <button onClick={close} className="btn-dialog-close" aria-label={t('Close')}><X size={14} aria-hidden="true" /></button>
        </div>

        <div role="tablist" aria-label={t('Printer manager sections')} className="flex gap-1 px-4 border-b border-border shrink-0" onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const next: Tab = tab === 'printers' ? 'queue' : 'printers';
          if (next === 'queue') openQueue(); else setTab(next);
          (e.currentTarget.querySelector(`[role="tab"][data-tab="${next}"]`) as HTMLButtonElement | null)?.focus();
        }}>
          <button type="button" role="tab" data-tab="printers" aria-selected={tab === 'printers'} tabIndex={tab === 'printers' ? 0 : -1} onClick={() => setTab('printers')}
            className={`px-3 py-2 flex items-center gap-1.5 border-b-2 -mb-px transition-colors ${tab === 'printers' ? 'border-[#ff2e9a] text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
            <Printer size={12} aria-hidden="true" /><span>{t('Printers')}</span>
          </button>
          <button type="button" role="tab" data-tab="queue" aria-selected={tab === 'queue'} tabIndex={tab === 'queue' ? 0 : -1} onClick={openQueue}
            className={`px-3 py-2 flex items-center gap-1.5 border-b-2 -mb-px transition-colors ${tab === 'queue' ? 'border-[#ff2e9a] text-ink' : 'border-transparent text-muted hover:text-ink'}`}>
            <History size={12} aria-hidden="true" /><span>{t('Print queue')}</span>
            {queueStats.pending > 0 && <span className="ml-1 rounded-full bg-accent/20 text-accent px-1.5 text-[10px] tabular-nums" aria-label={tf('{n} sheets waiting for the plotter', { n: queueStats.pending })}>{queueStats.pending}</span>}
          </button>
        </div>

        {tab === 'printers' && (
          <div className="flex min-h-0 flex-1">
            {/* Card list */}
            <div className="w-[250px] shrink-0 border-r border-border flex flex-col min-h-0">
              <div className="p-2 shrink-0">
                <button type="button" className="btn btn-primary w-full justify-center flex items-center gap-1 text-xs" onClick={addPrinter}>
                  <Plus size={12} aria-hidden="true" /> {t('Add printer')}
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2" role="list" aria-label={t('Saved printers')}>
                {profiles.length === 0 && (
                  <p className="text-[11px] text-muted px-1 py-2 leading-snug">{t('No printers saved yet. Add one to remember its margins, page sizes and the cutter its sheets go to.')}</p>
                )}
                {profiles.map((p) => {
                  const active = p.id === selectedId;
                  return (
                    <button
                      type="button"
                      role="listitem"
                      key={p.id}
                      data-printer-card={p.id}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => (dirty ? undefined : select(p.id))}
                      className={`w-full text-left rounded-md border px-2 py-1.5 mb-1 transition ${active ? 'border-accent2 bg-accent2/15' : 'border-transparent hover:bg-panel3'} ${dirty && !active ? 'opacity-60' : ''}`}
                    >
                      <span className="block text-xs text-ink truncate">{p.name}</span>
                      <span className="block text-[10px] text-muted truncate">{p.systemPrinter || t('System print dialog')}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Editor */}
            <div className="flex-1 min-w-0 overflow-y-auto p-3">
              {!draft ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-muted text-xs">
                  <Printer size={24} aria-hidden="true" />
                  <span>{t('Select a printer on the left, or add one.')}</span>
                </div>
              ) : (
                <div className="space-y-3">
                  {dirty && (
                    <div className="rounded border border-accent2/40 bg-accent2/10 px-2 py-1 text-[10px] text-accent2" role="status">
                      {selectedId ? t('Unsaved changes — Save keeps them, re-selecting the card drops them.') : t('New printer — not saved yet.')}
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="field-label">{t('Name')}</span>
                      <input className="input text-xs" value={draft.name} maxLength={60} onChange={(e) => update({ name: e.target.value })} aria-label={t('Printer name')} />
                    </label>
                    <label className="block">
                      <span className="field-label">{t('System printer')}</span>
                      <div className="flex gap-1">
                        <select
                          className="input text-xs flex-1 min-w-0"
                          value={draft.systemPrinter}
                          onChange={(e) => update({ systemPrinter: e.target.value })}
                          aria-label={t('System printer')}
                        >
                          <option value="">{t('System print dialog')}</option>
                          {!systemKnown && draft.systemPrinter && <option value={draft.systemPrinter}>{draft.systemPrinter}</option>}
                          {systemOptions.map((p) => <option key={p.name} value={p.name}>{p.name}{p.status !== 'idle' ? ` — ${t(printerStatusLabelKey(p.status))}` : ''}</option>)}
                        </select>
                        <button type="button" className="btn px-1.5! py-1!" onClick={() => { setSystem(null); void fetchSystemPrinters().then(setSystem); }} aria-label={t('Refresh printer status')} title={t('Refresh printer status')}>
                          <RefreshCw size={12} aria-hidden="true" />
                        </button>
                      </div>
                      {system?.error && <span className="block mt-1 text-[10px] text-warning" role="alert">{system.error}</span>}
                    </label>
                  </div>

                  <section className="rounded border border-border bg-panel2/60 p-2 space-y-2">
                    <div className="field-label">{t('Unprintable margins (mm)')}</div>
                    <div className="grid grid-cols-4 gap-2">
                      {(['left', 'top', 'right', 'bottom'] as const).map((side) => (
                        <label key={side} className="block">
                          <span className="block text-[10px] text-muted">{t(SIDE_LABEL[side])}</span>
                          <input type="number" min={0} max={100} step={0.1} className="input-num" value={draft.margins[side]}
                            onChange={(e) => update({ margins: { ...draft.margins, [side]: Math.min(100, Math.max(0, num(e.target.value, 0))) } })}
                            aria-label={tf('{side} margin (mm)', { side: t(SIDE_LABEL[side]) })} />
                        </label>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1" role="group" aria-label={t('Margin presets')}>
                      {HARDWARE_MARGIN_PRESETS.map((preset, i) => (
                        <button key={preset.label} type="button" aria-pressed={marginPresetActive === i}
                          className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${marginPresetActive === i ? 'bg-accent/20 border-accent text-accent' : 'bg-panel2 border-border hover:bg-panel3 text-ink'}`}
                          onClick={() => update({ margins: { ...preset.value } })}>
                          {t(preset.label)}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] text-muted leading-snug">{t('The band along each sheet edge no print head reaches. Measure a printed sheet — manuals disagree with themselves.')}</p>
                  </section>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="field-label">{t('Media')}</div>
                      <div className="grid grid-cols-2 gap-1" role="group" aria-label={t('Media')} onKeyDown={(e) => {
                        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                        e.preventDefault();
                        update({ media: draft.media === 'sheet' ? 'roll' : 'sheet' });
                      }}>
                        {(['sheet', 'roll'] as const).map((media) => (
                          <button key={media} type="button" aria-pressed={draft.media === media}
                            className={`rounded-md border px-2 py-1 text-xs transition ${draft.media === media ? 'border-accent2 bg-accent2/15 text-ink' : 'border-border bg-panel2 text-muted hover:text-ink'}`}
                            onClick={() => update({ media })}>{t(media === 'sheet' ? 'Sheet' : 'Roll')}</button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="field-label">{t('Largest media (mm)')}</div>
                      <div className="flex items-center gap-1">
                        <input type="number" min={0} max={10000} className="input-num flex-1" value={draft.maxWidthMm || ''} placeholder="0" onChange={(e) => update({ maxWidthMm: Math.max(0, num(e.target.value, 0)) })} aria-label={t('Maximum media width (mm)')} />
                        <span className="text-muted">×</span>
                        <input type="number" min={0} max={100000} className="input-num flex-1" value={draft.maxLengthMm || ''} placeholder="0" onChange={(e) => update({ maxLengthMm: Math.max(0, num(e.target.value, 0)) })} aria-label={t('Maximum media length (mm)')} />
                      </div>
                    </div>
                  </div>

                  <section className="rounded border border-border bg-panel2/60 p-2 space-y-2">
                    <div className="field-label">{t('Page sizes for this printer')}</div>
                    <p className="text-[10px] text-muted leading-snug">{t('Added to the Print dialog on top of A4, A3, Letter and Legal.')}</p>
                    {draft.paperSizes.length > 0 && (
                      <ul className="space-y-0.5" aria-label={t('Custom page sizes')}>
                        {draft.paperSizes.map((s) => (
                          <li key={s.id} className="flex items-center gap-2 text-xs" data-paper-size={s.id}>
                            <span className="flex-1 truncate">{s.name}</span>
                            <span className="text-[10px] text-muted tabular-nums">{s.w} × {s.h} mm</span>
                            <button type="button" className="text-muted hover:text-danger p-0.5" onClick={() => update({ paperSizes: draft.paperSizes.filter((x) => x.id !== s.id) })}
                              aria-label={tf('Remove page size {name}', { name: s.name })} title={t('Remove')}><Trash2 size={11} aria-hidden="true" /></button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="flex items-end gap-1">
                      <input className="input text-xs flex-1 min-w-0" value={newPaper.name} placeholder={t('Name (e.g. Roll 610)')} onChange={(e) => setNewPaper({ ...newPaper, name: e.target.value })} aria-label={t('New page size name')} />
                      <input type="number" min={10} max={5000} className="input-num w-16!" value={newPaper.w} onChange={(e) => setNewPaper({ ...newPaper, w: num(e.target.value, 0) })} aria-label={t('New page width (mm)')} />
                      <span className="text-[10px] text-muted pb-1.5">×</span>
                      <input type="number" min={10} max={5000} className="input-num w-16!" value={newPaper.h} onChange={(e) => setNewPaper({ ...newPaper, h: num(e.target.value, 0) })} aria-label={t('New page height (mm)')} />
                      <button type="button" className="btn py-1! px-2! text-[10px]!" disabled={newPaper.w < 10 || newPaper.h < 10}
                        onClick={() => { update({ paperSizes: [...draft.paperSizes, newPaperSizePreset(newPaper.name, newPaper.w, newPaper.h)] }); setNewPaper({ name: '', w: 297, h: 420 }); }}>
                        {t('Add')}
                      </button>
                    </div>
                    {draft.media === 'roll' && (
                      <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('Common roll widths')}>
                        <span className="text-[10px] text-muted mr-1">{t('Roll width')}</span>
                        {COMMON_ROLL_WIDTHS_MM.map((w) => {
                          const existing = draft.paperSizes.some((s) => s.w === w && s.h === 1000);
                          return (
                            <button key={w} type="button" disabled={existing} aria-pressed={existing}
                              className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors disabled:opacity-50 ${existing ? 'bg-accent/20 border-accent text-accent' : 'bg-panel2 border-border hover:bg-panel3 text-ink'}`}
                              onClick={() => update({ paperSizes: [...draft.paperSizes, newPaperSizePreset(tf('{w} mm roll', { w }), w, 1000)] })}>
                              {w}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="rounded border border-border bg-panel2/60 p-2 space-y-2">
                    <div className="field-label">{t('Print then cut')}</div>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-[10px] text-muted block mb-0.5">{t('Registration mark style')}</span>
                        <select className="input text-xs w-full" value={draft.regMarkStyle} onChange={(e) => update({ regMarkStyle: e.target.value as RegMarkStyle })} aria-label={t('Registration mark style')}>
                          {REG_MARK_STYLES.map((s) => <option key={s.value} value={s.value}>{t(s.label)}</option>)}
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[10px] text-muted block mb-0.5">{t('Cutter for printed sheets')}</span>
                        <select className="input text-xs w-full" value={draft.cutterMachineId} onChange={(e) => update({ cutterMachineId: e.target.value })} aria-label={t('Cutter for printed sheets')}>
                          <option value="">{t('None — pick in the plotter dialog')}</option>
                          {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select>
                      </label>
                    </div>
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" checked={draft.printThenCut} onChange={(e) => update({ printThenCut: e.target.checked })} />
                      {t('Print then cut on by default')}
                    </label>
                    <div className="text-[10px] text-muted">
                      {t('Default page')}:{' '}
                      {isBuiltInPageSize(draft.defaults.opts.pageSize) ? draft.defaults.opts.pageSize : (draft.paperSizes.find((s) => s.id === draft.defaults.opts.pageSize)?.name ?? draft.defaults.opts.pageSize)}
                      {' · '}{t(draft.defaults.opts.fit === 'actual' ? 'Actual size' : draft.defaults.opts.fit === 'fit' ? 'Fit to page' : 'Fill page')}
                    </div>
                    <button type="button" className="btn py-1! px-2! text-[10px]! flex items-center gap-1" onClick={takeCurrentPrintSettings}>
                      <RotateCcw size={11} aria-hidden="true" /> {t('Use the current Print dialog settings as this printer’s default')}
                    </button>
                  </section>

                  <label className="block">
                    <span className="field-label">{t('Notes')}</span>
                    <textarea className="input text-xs w-full h-16 resize-y" value={draft.notes} maxLength={2000} onChange={(e) => update({ notes: e.target.value })} aria-label={t('Notes')} placeholder={t('Paper profile, ICC, quirks…')} />
                  </label>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'queue' && (
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="flex items-center justify-between px-4 py-2 shrink-0">
              <span className="text-[11px] text-muted" aria-live="polite">
                {jobs.length === 0 ? t('No print jobs logged yet.') : tf('{total} jobs · {pending} waiting for the plotter', { total: jobs.length, pending: queueStats.pending })}
              </span>
              <button type="button" className="btn py-1! px-2! text-[10px]! flex items-center gap-1" onClick={() => { void clearQueue(); }} disabled={jobs.length === 0}>
                <Trash2 size={11} aria-hidden="true" /> {t('Clear log')}
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3">
              {jobs.length === 0 ? (
                <p className="text-xs text-muted py-6 text-center">{t('Every print from the Print dialog is logged here with the sheet’s marks, ready for the plotter.')}</p>
              ) : (
                <ul className="space-y-1" aria-label={t('Print jobs')}>
                  {jobs.map((job) => (
                    <li key={job.id} className="rounded border border-border bg-panel2/60 px-2 py-1.5 flex items-center gap-3 text-[11px]" data-print-job={job.id} data-cut={job.cut}>
                      <span className="text-muted tabular-nums w-[84px] shrink-0">{formatTime(job.ts)}</span>
                      <span className="flex-1 min-w-0 truncate" title={job.label}>{job.label || t('Untitled')}</span>
                      <span className="text-muted truncate max-w-[160px]" title={job.printerName || job.profileName}>{job.profileName || job.printerName || t('System print dialog')}</span>
                      <span className="text-muted tabular-nums whitespace-nowrap">{pageLabel(job.opts)}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap ${job.status === 'failed' ? 'bg-danger/15 text-danger' : 'bg-accent/15 text-accent'}`}>
                        {job.status === 'failed' ? t('Failed') : t('Submitted')}
                      </span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] whitespace-nowrap ${job.cut === 'pending' ? 'bg-warning/15 text-warning' : job.cut === 'sent' ? 'bg-success/15 text-success' : 'bg-panel3 text-muted'}`}>
                        {job.cut === 'pending' ? t('To cut') : job.cut === 'sent' ? t('Cut sent') : t('Print only')}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {job.cut === 'pending' && (
                          <button type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1 text-accent2" onClick={() => sendToPlotter(job)} title={t('Open the plotter dialog lined up on this sheet’s marks')}>
                            <Scissors size={11} aria-hidden="true" /> {t('Send to plotter')}
                          </button>
                        )}
                        <button type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1" onClick={() => reprint(job)} title={t('Reopen the Print dialog with this job’s settings')}>
                          <Printer size={11} aria-hidden="true" /> {t('Print again')}
                        </button>
                        {job.cut === 'pending' && (
                          <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => { updatePrintJob(job.id, { cut: 'skipped' }); setJobs(listPrintJobs()); }}>
                            {t('Skip cut')}
                          </button>
                        )}
                        <button type="button" className="text-muted hover:text-danger p-0.5" onClick={() => { removePrintJob(job.id); setJobs(listPrintJobs()); }} aria-label={t('Remove job')} title={t('Remove')}><Trash2 size={11} aria-hidden="true" /></button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        <ReviewedFooter
          statusId="printer-manager-action-review-status"
          className="flex justify-end gap-2 px-4 py-2 border-t border-border shrink-0"
          label={t('Printer manager actions')}
          title={t('Use Left/Right arrows to switch options')}
          reviewingLabel={t('Reviewing')}
          reviewed={reviewedAction}
          fallback={t('Printer manager actions')}
          onKeyDown={handleActionKeys}
          actionAttr="data-printer-manager-action"
          setReviewed={setReviewedAction}
          actions={tab === 'printers' ? [
            { children: t('Close'), review: t('Close'), className: 'btn', onClick: close },
            ...(selectedId ? [{ children: t('Duplicate'), review: t('Duplicate'), className: 'btn flex items-center gap-1', onClick: duplicate, disabled: dirty, title: t('Duplicate') }] : []),
            ...(selectedId ? [{ children: <><Trash2 size={12} aria-hidden="true" /> {t('Delete')}</>, review: t('Delete'), className: 'btn flex items-center gap-1 text-danger', onClick: () => { void remove(); }, disabled: dirty, title: t('Delete') }] : []),
            { children: t('Save'), review: t('Save'), className: 'btn', onClick: () => { save(); }, disabled: !draft || !dirty, title: t('Save') },
            ...(dirty && selectedId ? [{ children: t('Discard changes'), review: t('Discard changes'), className: 'btn', onClick: () => reload(selectedId), title: t('Discard changes') }] : []),
            { children: <><Printer size={12} aria-hidden="true" /> {t('Print…')}</>, review: t('Print…'), className: 'btn-primary flex items-center gap-1', onClick: printWith, disabled: !draft && !selectedId, title: t('Save and open the Print dialog with this printer') },
          ] : [
            { children: t('Close'), review: t('Close'), className: 'btn', onClick: close },
          ]}
        />
      </div>
    </div>
  );
}
