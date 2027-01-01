/**
 * Always-visible printer monitor in the status bar — the printing twin of
 * PlotterStatusChip.
 *
 * The Printer status dialog owns the full workbench, but ink running low or
 * a waste-pad error is something the operator wants to see while working,
 * not after opening a modal. This chip shows the health dot, mini ink bars
 * and an alert count; a compact popover carries the ink table, the top
 * issues with a "Fix…" jump into the dialog, a refresh and the dialog link.
 *
 * Several printers: the dot is the worst health of every installed queue and
 * the badge the alerts across all of them; the popover lists each queue with
 * its status, alerts and ink, and a click moves the focus to that printer —
 * here and in the dialog. The ink bars and the issue list are the focused
 * printer's; the "+N" suffix counts the other queues.
 *
 * Polling is the spooler tier only (printerStatus.ts): every 15 s while the
 * page is visible it reads the Windows queue state of every queue — and never
 * sends a job. Ink levels come from the last protocol poll, whenever the
 * dialog ran one (cached in localStorage per printer, so a cold start still
 * shows them with their age). State is the shared snapshot, so the chip and
 * the dialog always agree.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, Printer, RefreshCw, Wrench, Droplets } from 'lucide-react';
import { useT } from '../lib/i18n';
import { useEditor } from '../store/editor';
import {
  buildPrinterOverview, getPrinterSnapshot, latestCachedSnapshot, loadCachedSnapshots, loadPrinterStatusPrefs,
  pollWatchedSpoolerTier, rememberPrinterSnapshot, requestPrinterStatusTab, savePrinterStatusPrefs,
  setPrinterSnapshot, subscribePrinterSnapshot, subscribePrinterSnapshots, worstHealth,
  type CachedPrinterSnapshot, type PrinterOverviewRow, type PrinterSnapshot, type PrinterStatusTab, type StatusPrinterList, type WatchedPoll,
} from '../lib/printerStatus';
import { HEALTH_LABEL, inkColor, type PrinterHealth } from '../lib/printerErrors';
import { VIRTUAL_PRINTER_LABEL, isVirtualPrinter, virtualPrinterLabel, virtualPrinterRows } from '../lib/printerSimulator';
import { printerStatusLabelKey } from '../lib/systemPrinters';

const HEALTH_DOT: Record<PrinterHealth, string> = {
  ok: 'bg-success', warn: 'bg-warn', error: 'bg-danger', offline: 'bg-muted', unknown: 'bg-border',
};

/** How often the chip re-reads the queue state (no printer traffic). */
export const CHIP_POLL_MS = 15_000;

/** Age in the chip's words; the units are dictionary keys so zh reads naturally. */
function fmtAge(ms: number, t: (k: string) => string): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return t('{n} s').replace('{n}', String(sec));
  if (sec < 3600) return t('{n} min').replace('{n}', String(Math.round(sec / 60)));
  return t('{n} h').replace('{n}', String(Math.round(sec / 3600)));
}

type View = Pick<CachedPrinterSnapshot, 'at' | 'printer' | 'printerLabel' | 'virtual' | 'health' | 'ink' | 'issues'>;

/** The queue list a cold start shows before its first enumeration: the
 *  virtual queues plus every printer that has a cached reading. */
function coldList(cache: Map<string, CachedPrinterSnapshot>): StatusPrinterList {
  const printers = [...virtualPrinterRows()];
  for (const c of cache.values()) {
    if (isVirtualPrinter(c.printer) || printers.some(p => p.name === c.printer)) continue;
    printers.push({ name: c.printer, port: '', driver: c.printerLabel, isDefault: false, isNetwork: false, status: 'unknown', isEpson: true });
  }
  return { printers, error: '' };
}

export function PrinterStatusChip() {
  const t = useT();
  const [snap, setSnap] = useState<PrinterSnapshot | null>(() => getPrinterSnapshot());
  // The focus is the last printer the dialog read, else the saved pick, else
  // the most recently cached one — all fixed at mount, since each of them is
  // only a stand-in until the first poll names a live printer.
  const [savedPrinter] = useState(() => loadPrinterStatusPrefs().printer ?? latestCachedSnapshot()?.printer ?? '');
  const [cache] = useState(() => loadCachedSnapshots());
  const [list, setList] = useState<StatusPrinterList>(() => coldList(cache));
  // Set while the operator picks a queue in the popover, until that queue's
  // own reading arrives and takes over the focus.
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const wrapRef = useRef<HTMLSpanElement>(null);

  const selected = picked ?? snap?.printer ?? savedPrinter;

  // The selection the next poll reads, and a sequence number so that only the
  // latest requested poll applies (a pick's poll overtaking the tick's).
  const selectedRef = useRef(selected);
  const pollSeq = useRef(0);
  useEffect(() => { selectedRef.current = selected; }, [selected]);

  useEffect(() => subscribePrinterSnapshot((s) => {
    setSnap(s);
    // A live reading for the picked queue arrived: it is the focus now.
    if (s && s.printer === picked) setPicked(null);
  }), [picked]);

  // Other queues' readings (the dialog's strip reads them too) re-render the list.
  const [, setPeerTick] = useState(0);
  useEffect(() => subscribePrinterSnapshots(() => setPeerTick(n => n + 1)), []);

  const applyPoll = useCallback((result: WatchedPoll) => {
    setList(result.list);
    for (const s of result.snapshots) {
      if (s.printer === result.focus) setPrinterSnapshot(s);
      else rememberPrinterSnapshot(s);
    }
  }, []);

  // Spooler-tier poll of every queue: zero printer traffic, paused while the
  // tab is hidden. `focus` names the queue the readings make the selected one
  // (the pick, else the default focus on a cold start).
  const poll = useCallback(async () => {
    const seq = ++pollSeq.current;
    const result = await pollWatchedSpoolerTier(selectedRef.current);
    if (seq !== pollSeq.current) return;
    applyPoll(result);
    setNow(Date.now());
  }, [applyPoll]);

  useEffect(() => {
    let stopped = false;
    let timer: number | null = null;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        try {
          await poll();
        } catch { /* transient — the next tick retries */ }
      }
      if (!stopped) timer = window.setTimeout(() => { void tick(); }, CHIP_POLL_MS);
    };
    void tick();
    return () => { stopped = true; if (timer !== null) window.clearTimeout(timer); };
  }, [poll]);

  // Close the popover on outside clicks and on Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  // The focused printer's reading — live, or the cached copy until the first poll.
  const view: View | null = snap && snap.printer === selected ? snap : cache.get(selected) ?? null;
  // One line per queue, read from the shared store (`peerTick` / `snap` re-run this).
  const rows: PrinterOverviewRow[] = buildPrinterOverview(list, now, name => getPrinterSnapshot(name) ?? cache.get(name) ?? undefined);
  const inList = rows.some(r => r.printer === selected);
  const viewAlerts = (view?.issues ?? []).filter(i => i.severity !== 'info').length;
  const health = rows.length > 0 ? worstHealth(rows.map(r => r.health)) : view?.health ?? 'unknown';
  const alerts = rows.reduce((n, r) => n + r.alerts, 0) + (inList ? 0 : viewAlerts);
  const others = Math.max(0, rows.length - 1);
  const topIssues = (view?.issues ?? []).slice(0, 3);
  const label = !view ? t('Printer')
    : view.virtual ? t(virtualPrinterLabel(view.printer) ?? VIRTUAL_PRINTER_LABEL)
      : view.printerLabel || t('Printer');

  const openDialog = (tab: PrinterStatusTab = 'status') => {
    requestPrinterStatusTab(tab);
    useEditor.getState().setModal('showPrinterStatus', true);
    setOpen(false);
  };

  /** Move the focus to a queue: the dialog opens on it, and its reading —
   *  cached or fresh — takes over the chip; a fresh spooler reading follows
   *  at once instead of after the next tick. */
  const pick = (name: string) => {
    savePrinterStatusPrefs({ printer: name });
    const known = getPrinterSnapshot(name);
    if (known) setPrinterSnapshot(known);
    else setPicked(name);
    selectedRef.current = name;
    void poll().catch(() => { /* transient */ });
  };

  const refresh = async () => {
    if (!selected) { openDialog('status'); return; }
    setBusy(true);
    try {
      await poll();
    } catch { /* transient */ } finally {
      setBusy(false);
    }
  };

  return (
    <span ref={wrapRef} className="relative" data-printer-chip={health}>
      <button
        type="button"
        data-status-action
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] hover:bg-panel2 transition-colors tabular-nums whitespace-nowrap max-w-full"
        title={t('Printer health, ink levels, errors and quick fixes')}
        aria-expanded={open}
      >
        <span className={`inline-block h-2 w-2 rounded-full ${HEALTH_DOT[health]}`} aria-hidden="true" />
        <Printer size={11} aria-hidden="true" className="text-muted" />
        {(view?.ink.length ?? 0) > 0 && (
          <span className="flex items-end gap-px h-2.5" aria-hidden="true">
            {view!.ink.slice(0, 6).map((ink, i) => (
              <span key={i} className="inline-block w-[3px] rounded-sm" style={{ height: `${Math.max(15, ink.level)}%`, background: inkColor(ink.color) }} />
            ))}
          </span>
        )}
        <span className={`max-w-48 truncate ${health === 'unknown' ? 'text-muted' : ''}`}>
          {label}{others > 0 && <span className="text-muted" data-printer-others={others}> +{others}</span>}
        </span>
        {alerts > 0 && (
          <span className={`rounded px-1 text-[9px] font-semibold text-white ${health === 'error' ? 'bg-danger' : 'bg-warn text-black'}`} data-printer-alerts={alerts}>
            {alerts}
          </span>
        )}
        {/* The visible text is the accessible name (axe: label in name); the
            monitor and its health follow, spoken but not shown. */}
        <span className="sr-only"> — {t('Printer monitor')}: {t(HEALTH_LABEL[health])}</span>
        {open ? <ChevronDown size={10} aria-hidden="true" /> : <ChevronUp size={10} aria-hidden="true" />}
      </button>

      {open && (
        <span className="absolute bottom-full mb-1.5 right-0 z-50 block w-72 rounded border border-border bg-panel shadow-2xl p-2 text-[10px]" data-printer-popover>
          {/* Health */}
          <span className="flex items-center gap-2">
            <span className={`inline-block h-2 w-2 rounded-full ${HEALTH_DOT[health]}`} aria-hidden="true" />
            <span className="font-medium text-ink">{view ? t(HEALTH_LABEL[health]) : t('No data')}</span>
            {view && <span className="ml-auto text-muted tabular-nums">{t('Updated {n} ago').replace('{n}', fmtAge(now - view.at, t))}</span>}
          </span>
          {view?.virtual && <span className="mt-0.5 block text-muted">{t(virtualPrinterLabel(view.printer) ?? VIRTUAL_PRINTER_LABEL)}</span>}

          {/* Every queue — a click focuses it */}
          {rows.length > 1 && (
            <>
              <span className="mt-1.5 flex items-center gap-1 text-muted"><Printer size={10} aria-hidden="true" /><span className="uppercase tracking-wide">{t('Printers')}</span></span>
              <span role="listbox" aria-label={t('Printers')} className="block" data-printer-list>
                {rows.map(row => (
                  <button
                    key={row.printer} type="button" role="option" aria-selected={row.printer === selected} onClick={() => pick(row.printer)}
                    data-printer-option={row.printer} data-printer-option-health={row.health} data-printer-option-alerts={row.alerts}
                    className={`mt-0.5 flex w-full items-center gap-1.5 text-left rounded px-0.5 hover:bg-panel2 ${row.printer === selected ? 'bg-panel2' : ''}`}
                  >
                    <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${HEALTH_DOT[row.health]}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-ink/90">{t(row.label)}</span>
                    <span className="shrink-0 text-muted">{t(printerStatusLabelKey(row.coarse ?? 'unknown'))}</span>
                    {row.alerts > 0 && (
                      <span className={`rounded px-1 text-[9px] font-semibold text-white ${row.health === 'error' ? 'bg-danger' : 'bg-warn text-black'}`}>{row.alerts}</span>
                    )}
                  </button>
                ))}
              </span>
            </>
          )}

          {/* Ink */}
          {(view?.ink.length ?? 0) > 0 && (
            <>
              <span className="mt-1.5 flex items-center gap-1 text-muted"><Droplets size={10} aria-hidden="true" /><span className="uppercase tracking-wide">{t('Ink levels')}</span></span>
              {view!.ink.map((ink, i) => (
                <span key={i} className="mt-0.5 flex items-center gap-1.5" data-ink={ink.cartridge} data-ink-level={ink.level}>
                  <span className="inline-block h-2 w-2 rounded-sm shrink-0" style={{ background: inkColor(ink.color) }} aria-hidden="true" />
                  <span className="w-20 shrink-0 truncate text-muted">{t(ink.cartridge)}</span>
                  <span className="h-1.5 min-w-0 flex-1 rounded bg-border overflow-hidden" aria-hidden="true">
                    <span className="block h-full" style={{ width: `${Math.min(100, Math.max(0, ink.level))}%`, background: inkColor(ink.color) }} />
                  </span>
                  <span className={`w-8 shrink-0 text-right tabular-nums ${ink.level <= 0 ? 'text-danger' : ink.level <= 15 ? 'text-warn' : ''}`}>{ink.level}%</span>
                </span>
              ))}
            </>
          )}
          {!view && <span className="mt-1 block text-muted">{t('Open the printer status tool to read ink levels and errors.')}</span>}

          {/* Issues */}
          {topIssues.length > 0 && (
            <>
              <span className="mt-1.5 flex items-center gap-1 text-muted"><Wrench size={10} aria-hidden="true" /><span className="uppercase tracking-wide">{t('Current issues')}</span></span>
              {topIssues.map(i => (
                <button key={i.id} type="button" className="mt-0.5 flex w-full items-baseline gap-1.5 text-left hover:bg-panel2 rounded px-0.5" onClick={() => openDialog('errors')}>
                  <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${i.severity === 'error' ? 'bg-danger' : i.severity === 'warning' ? 'bg-warn' : 'bg-muted'}`} aria-hidden="true" />
                  {/* ST2 entries are named after what they mean, so the code would repeat the title. */}
                  {i.code !== i.title && <span className="font-mono text-[9px] text-muted shrink-0">{t(i.code)}</span>}
                  <span className="min-w-0 flex-1 truncate text-ink/90">{t(i.title)}{i.detail ? <span className="text-muted"> · {i.detail}</span> : null}</span>
                </button>
              ))}
            </>
          )}

          {/* Actions */}
          <span className="mt-2 flex items-center gap-1" role="toolbar" aria-label={t('Quick actions')}>
            <button type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1" onClick={() => { void refresh(); }} disabled={busy || !selected} title={t('Re-reads the Windows queue state — no job is sent to the printer.')}>
              <RefreshCw size={10} className={busy ? 'animate-spin' : ''} aria-hidden="true" />{t('Refresh')}
            </button>
            {topIssues.some(i => i.severity !== 'info') && (
              <button type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1" onClick={() => openDialog('errors')}>
                <Wrench size={10} aria-hidden="true" />{t('Fix…')}
              </button>
            )}
            <span className="flex-1" />
            <button type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1" onClick={() => openDialog('status')} title={t('Open the full tool: ink, error codes, resets and print debug.')}>
              <Printer size={10} aria-hidden="true" />{t('Printer status…')}
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
