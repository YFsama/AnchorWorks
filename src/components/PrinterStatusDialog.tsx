/**
 * Printer status tool — ink, error codes with recommended handling, the
 * built-in reset tools and a print-debug workbench.
 *
 * Four tabs (the CutContourDialog / PlotterDialog tablist idiom):
 *
 *  Status   — health banner, identity, ink bars, waste pad / maintenance
 *             box, page counters, the top issues, the Windows view.
 *  Errors   — the error-code lookup (type what the panel shows) plus every
 *             live issue with its cause, ordered fixes and tool buttons.
 *  Tools    — waste-ink read / temporary reset / factory reset, EEPROM
 *             backup / restore / statistics, head cleaning, nozzle check.
 *             Every reset goes through showConfirm; the factory reset twice.
 *  Debug    — print environment, the self-test step list, test pages
 *             through the app's own print pipeline, the Windows queue with
 *             cancel / clear / resume, the raw hex console, a report.
 *
 * State comes from the shared monitor (printerStatus.ts), so the status-bar
 * chip tells the same story whether this dialog is open or not. The
 * virtual printer is the first picker entry and works in every shell.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  X, RefreshCw, Printer, Send, Trash2, AlertTriangle, FlaskConical, Recycle, Timer, HardDriveDownload, Save, Upload,
  BarChart3, Droplets, Wrench, Bug, Search, Play, Download, ExternalLink, Power, CheckCircle2, XCircle, Info, ListChecks, Layers,
} from 'lucide-react';
import { useEditor } from '../store/editor';
import { isTauri } from '../lib/runtime';
import { tf, useT } from '../lib/i18n';
import { toast } from '../lib/toast';
import { showConfirm } from '../lib/confirm';
import { download } from '../lib/io';
import { useEscapeClose } from '../lib/hooks/useEscapeClose';
import { useFocusRestore } from '../lib/hooks/useFocusRestore';
import { ensureEpsonModelDatabase, epsonWasteCounters, isReadOnlyModel, lookupEpsonModel } from '../lib/epsonModels';
import { useEpsonModelNames } from '../lib/hooks/useEpsonModelNames';
import { EpsonModelDatabaseStatus } from './EpsonModelDatabaseStatus';
import { EpsonCleanTools } from './EpsonCleanTools';
import {
  buildD4Command, epsonBackupAddresses, epsonResetWastePermanent, epsonResetWasteTemporary, epsonReadWaste, epsonReadStats,
  epsonDumpEeprom, epsonRestoreBackup, makeEepromBackup, parseEepromBackup, guessEpsonModel, hostFromPortName,
  explainEpsonReply, epsonTransact, epsonVirtualTransact, EPSON_TEMPLATES, type EpsonTransport, type EpsonStatReading,
  type WasteReadResult,
} from '../lib/epsonMaint';
import {
  lookupErrorCode, FAMILY_LABEL, HEALTH_LABEL, SOURCE_LABEL, TOOL_LABEL, inkColor,
  PRINTER_ATTRIBUTE_BITS, PRINTER_STATUS_BITS, type ErrorCodeEntry, type Issue, type PrinterTool,
} from '../lib/printerErrors';
import {
  PRINTER_SIM_SCENARIOS, VIRTUAL_PRINTER_MODEL, getVirtualPrinter, isVirtualPrinter, virtualPrinterLabel,
  type PrinterSimScenario,
} from '../lib/printerSimulator';
import {
  AUTO_REFRESH_CHOICES, buildPrinterOverview, buildPrinterStatusReport, cancelSpoolerJob, clearSpoolerJobs, configureSpoolerQueue,
  consumePendingPrinterStatusTab, defaultFocusPrinter, getPrinterSnapshot, listStatusPrinters, loadPrinterStatusPrefs,
  pollAllSpoolerTier, pollPrinterStatus, readSpoolerJobs, readSpoolerStatus, rememberPrinterSnapshot, savePrinterStatusPrefs,
  setPrinterSnapshot, shellKind, subscribePrinterSnapshots,
  type PrinterSnapshot, type PrinterStatusTab, type SpoolerJob, type SpoolerPrinterStatus, type StatusLogFn, type StatusPrinterList, type StatusTransport,
} from '../lib/printerStatus';
import {
  RECEPTACLE_HIGH_PERCENT, SUPPLY_COLORS, SUPPLY_LOW_PERCENT, SUPPLY_TYPE_LABEL, printerWebUrl, readNetworkStatus, trayLabel, type MibSupply, type MibTray,
} from '../lib/printerMib';
import { LASER_SIM_SCENARIOS, getLaserScenario, isVirtualLaser, setLaserScenario as applyLaserScenario, type LaserScenario } from '../lib/virtualLaser';
import { isKonicaMinolta } from '../lib/printerKm';
import { KmGuide } from './KmGuide';
import { openExternal } from '../lib/errorLog';
import { listDriverTrays, setDriverTray, trayDisplayName, type TrayList } from '../lib/printerTrays';
import { printerStatusLabelKey } from '../lib/systemPrinters';
import {
  TEST_PAGE_KINDS, describePrintEnvironment, describeJobBits, describeSpoolerBits, isBlockingSpoolerBits, runPrintSelfTest,
  printTestPage, type PrintDiagStep, type PrintEnvRow,
} from '../lib/printDebug';
import type { SystemPrinter } from '../lib/systemPrinters';

type Tab = PrinterStatusTab;
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'status', label: 'Status' },
  { id: 'errors', label: 'Errors & fixes' },
  { id: 'tools', label: 'Reset tools' },
  { id: 'debug', label: 'Print debug' },
];

interface LogEntry {
  id: number;
  ts: number;
  dir: 'tx' | 'rx' | 'info' | 'err';
  text: string;
}
let logSeq = 1;

const SEVERITY_CLASS: Record<Issue['severity'], string> = { error: 'text-danger', warning: 'text-warn', info: 'text-muted' };
const SEVERITY_DOT: Record<Issue['severity'], string> = { error: 'bg-danger', warning: 'bg-warn', info: 'bg-muted' };
const HEALTH_DOT: Record<PrinterSnapshot['health'], string> = {
  ok: 'bg-success', warn: 'bg-warn', error: 'bg-danger', offline: 'bg-muted', unknown: 'bg-border',
};

export default function PrinterStatusDialog() {
  const t = useT();
  const open = useEditor(s => s.showPrinterStatus);
  const close = useCallback(() => useEditor.getState().setModal('showPrinterStatus', false), []);
  const shell = shellKind();
  const native = isTauri();

  const prefs = useMemo(() => loadPrinterStatusPrefs(), []);
  const [tab, setTab] = useState<Tab>(() => consumePendingPrinterStatusTab() ?? 'status');
  const [printers, setPrinters] = useState<SystemPrinter[]>([]);
  const [listError, setListError] = useState('');
  const [printer, setPrinter] = useState(prefs.printer ?? '');
  // Auto (the default) tries every path: the vendor-neutral network reading
  // first, then the Epson ones. A saved 'bare' from before is read as Auto.
  const [transport, setTransport] = useState<StatusTransport>(
    prefs.transport === 'd4' || prefs.transport === 'snmp' ? prefs.transport : 'auto',
  );
  const [host, setHost] = useState(prefs.host ?? '');
  // The Windows driver's trays of the picked queue — the default-tray select
  // and the debug step read them (null off the desktop app).
  // Keyed by queue: another printer's list never shows against this one.
  const [driverTrays, setDriverTrays] = useState<{ printer: string; list: TrayList | null } | null>(null);
  const [model, setModel] = useState(prefs.model ?? '');
  const [serial, setSerial] = useState('');
  const [autoRefreshMs, setAutoRefreshMs] = useState(prefs.autoRefreshMs ?? 30_000);
  const [readWaste, setReadWaste] = useState(prefs.readWaste ?? false);
  // The simulator outlives the dialog: open on whatever scenario it is in.
  const [scenario, setScenario] = useState<PrinterSimScenario>(() => getVirtualPrinter(prefs.printer).scenario);
  const [laserScenario, setLaserScenarioState] = useState<LaserScenario>(() => getLaserScenario());
  const [snapshot, setSnapshot] = useState<PrinterSnapshot | null>(() => getPrinterSnapshot());
  // Every queue's last reading feeds the strip under the picker; the shared
  // store tells this component when one of them changed.
  const [, setPeerTick] = useState(0);
  useEffect(() => subscribePrinterSnapshots(() => setPeerTick(n => n + 1)), []);
  const [busy, setBusy] = useState(false);
  // Wall clock for "Updated Ns ago" — ticked by a timer, never read during render.
  const [now, setNow] = useState(() => Date.now());
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [lookup, setLookup] = useState('');
  const [waste, setWaste] = useState<WasteReadResult | null>(null);
  const [stats, setStats] = useState<EpsonStatReading[] | null>(null);
  const [selfTest, setSelfTest] = useState<PrintDiagStep[] | null>(null);
  const [customHex, setCustomHex] = useState('');
  const [spoolerView, setSpoolerView] = useState<SpoolerPrinterStatus | null>(null);
  const [jobs, setJobs] = useState<SpoolerJob[]>([]);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const virtual = isVirtualPrinter(printer);
  const laser = isVirtualLaser(printer);
  const selected = printers.find(p => p.name === printer) ?? null;
  // The reset tools speak Epson only: Auto means over the network when an
  // address is known, the raw channel otherwise.
  const toolTransport: EpsonTransport = virtual ? 'virtual' : transport === 'auto' ? (host.trim() ? 'snmp' : 'bare') : transport;
  const modelEntry = lookupEpsonModel(model);
  const modelNames = useEpsonModelNames();
  const isEpsonQueue = virtual || Boolean(selected?.isEpson);

  const push = (dir: LogEntry['dir'], text: string) => {
    setEntries(prev => [...prev.slice(-199), { id: logSeq++, ts: Date.now(), dir, text }]);
  };
  const logFn: StatusLogFn = useCallback((dir, text) => push(dir, text), []);

  /* ---------------- printer list ---------------- */
  const applyList = useCallback((list: StatusPrinterList) => {
    setPrinters(list.printers);
    setListError(list.error);
    // Nothing picked (or the pick is gone): the default printer, not whatever the list starts with.
    setPrinter(prev => (prev && list.printers.some(p => p.name === prev) ? prev : defaultFocusPrinter(list)));
  }, []);

  // The list settles asynchronously; the setState calls sit in the .then
  // callback (react-hooks/set-state-in-effect forbids the synchronous form).
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void listStatusPrinters().then((list) => { if (alive) applyList(list); });
    return () => { alive = false; };
  }, [open, applyList]);

  useEffect(() => { savePrinterStatusPrefs({ printer, transport, host, model, autoRefreshMs, readWaste }); }, [printer, transport, host, model, autoRefreshMs, readWaste]);

  // The driver's tray list follows the pick (Windows only; null elsewhere).
  useEffect(() => {
    if (!open || virtual) return;
    let alive = true;
    void listDriverTrays(printer).then((list) => { if (alive) setDriverTrays({ printer, list }); });
    return () => { alive = false; };
  }, [open, printer, virtual]);

  // The virtual printer's picker row is refreshed whenever its scenario changes.
  useEffect(() => {
    if (!open || !virtual) return;
    let alive = true;
    void listStatusPrinters().then((list) => { if (alive) applyList(list); });
    return () => { alive = false; };
  }, [scenario, open, virtual, applyList]);

  /* ---------------- polling ---------------- */
  const poll = useCallback(async (protocol = true) => {
    if (!printer) return;
    setBusy(true);
    try {
      const s = await pollPrinterStatus({
        printer, transport: virtual ? 'virtual' : transport, host: host.trim() || undefined, model: model || undefined,
        readWaste, queryProtocol: protocol, log: logFn,
      });
      setSnapshot(s);
      setPrinterSnapshot(s);
      setJobs(s.jobs ?? []);
      if (s.serial && !serial) setSerial(s.serial);
      if (s.model && !model) setModel(s.model);
      if (protocol) push('info', `${t('Health')}: ${t(HEALTH_LABEL[s.health])} · ${s.issues.length} ${t('issues')}`);
    } finally {
      setBusy(false);
    }
  }, [printer, transport, virtual, host, model, readWaste, logFn, serial, t]);

  // First poll on open, and again whenever the picked queue changes (the
  // list settles asynchronously, so the opening render has no printer yet).
  useEffect(() => {
    if (!open || !printer) return;
    const timer = window.setTimeout(() => { void poll(true); }, 50);
    return () => window.clearTimeout(timer);
    // Only the opening / the pick should trigger it — later polls are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, printer]);

  // Auto-refresh while open.
  useEffect(() => {
    if (!open || autoRefreshMs <= 0 || busy || !printer) return;
    const timer = window.setTimeout(() => { void poll(true); }, autoRefreshMs);
    return () => window.clearTimeout(timer);
  }, [open, autoRefreshMs, busy, printer, snapshot, poll]);

  // The other queues are read alongside the picked one, so the strip under
  // the picker is current without visiting each printer: spooler tier for
  // real queues (no job sent), the free protocol tier for virtual ones.
  useEffect(() => {
    if (!open) return;
    const others = printers.map(p => p.name).filter(n => n !== printer);
    if (others.length === 0) return;
    let alive = true;
    void (async () => {
      for (const s of await pollAllSpoolerTier(others)) {
        if (!alive) return;
        rememberPrinterSnapshot(isVirtualPrinter(s.printer)
          ? await pollPrinterStatus({ printer: s.printer, transport: 'virtual', queryProtocol: true })
          : s);
      }
    })().catch(() => { /* a peer's own error shows on its card */ });
    return () => { alive = false; };
  }, [open, printers, printer, snapshot]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [entries, tab]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEscapeClose(open, close);
  useFocusRestore(open);
  if (!open) return null;

  const choosePrinter = (name: string) => {
    setPrinter(name);
    // The last reading of that queue shows at once; the fresh poll follows.
    const known = getPrinterSnapshot(name);
    setSnapshot(known);
    // Identity fields belong to a printer: the previous one's serial must not
    // be typed into a reset command for this one.
    setSerial(known?.serial ?? '');
    setWaste(null);
    setStats(null);
    setSelfTest(null);
    if (!isVirtualPrinter(name)) {
      const row = printers.find(p => p.name === name);
      // The address Windows already knows for the queue — the WSD registry,
      // a Standard TCP/IP port, the port name — seeds the address field.
      const ip = row?.host ?? (row ? hostFromPortName(row.port) : null);
      if (ip) setHost(ip);
      setModel(row?.isEpson ? guessEpsonModel(row.name, '') ?? '' : '');
    } else if (isVirtualLaser(name)) {
      setModel('bizhub C360i');
    } else {
      setModel(VIRTUAL_PRINTER_MODEL);
      setScenario(getVirtualPrinter(name).scenario);
    }
  };

  const loadLaserScenario = (id: LaserScenario) => {
    if (!LASER_SIM_SCENARIOS.some(s => s.id === id)) return;
    applyLaserScenario(id);
    setLaserScenarioState(id);
    setWaste(null);
    setStats(null);
    setSelfTest(null);
    void poll(true);
  };

  /** Make a tray the queue's default for new jobs — the Windows printing
   *  preference, written explicitly and kept (unlike the Print dialog's
   *  one-print preselection, which restores it). */
  const makeDefaultTray = async (source: number) => {
    if (!printer) return;
    setBusy(true);
    try {
      const set = await setDriverTray(printer, source);
      toast.success(tf('Default paper tray set to {name}.', { name: set.name ?? String(source) }));
      setDriverTrays({ printer, list: await listDriverTrays(printer) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e), { title: t('Printer status') });
    } finally {
      setBusy(false);
    }
  };

  const loadScenario = (id: PrinterSimScenario) => {
    setScenario(id);
    getVirtualPrinter(printer).loadScenario(id);
    setWaste(null);
    setStats(null);
    void poll(true);
  };

  /* ---------------- tools ---------------- */
  const needTarget = (): boolean => {
    if (printer) return true;
    toast.warn(t('Pick a printer first.'), { title: t('Printer status') });
    return false;
  };

  const runReadWaste = async () => {
    if (!needTarget() || !modelEntry) { if (!modelEntry) toast.warn(t('Pick the printer model first — the EEPROM read keys are model-specific.')); return; }
    if (epsonWasteCounters(modelEntry).length === 0) { toast.warn(t('This model has no waste-counter addresses in the database — it is read-only here.')); return; }
    setBusy(true);
    setWaste(null);
    try {
      const r = await epsonReadWaste(printer, modelEntry, { log: logFn, transport: toolTransport, host: host.trim() || undefined });
      setWaste(r);
      if (r.readings.every(x => x.percent === null)) push('info', t('No EEPROM answers — check the model choice; a wrong read key keeps the printer silent.'));
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runTempReset = async () => {
    if (!needTarget()) return;
    const s = serial.trim();
    if (!s) { toast.warn(t('Serial number unknown — refresh the status once, or type the serial.'), { title: t('Printer status') }); return; }
    if (!await showConfirm({
      title: t('Temporary reset'), danger: true, confirmLabel: t('Reset now'),
      message: t('Temporary reset clears the waste-ink error until the printer is power-cycled. Continue?'),
    })) return;
    setBusy(true);
    try {
      const r = await epsonResetWasteTemporary(printer, s, { log: logFn, transport: toolTransport, host: host.trim() || undefined });
      push(r.ok ? 'info' : 'err', r.ok ? t('Temporary reset acknowledged (rw:OK).') : t('The printer denied the reset (NA) or stayed silent — wrong serial or unsupported firmware.'));
      if (r.ok) toast.success(t('Temporary reset acknowledged (rw:OK).'));
      await poll(true);
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runFactoryReset = async () => {
    if (!needTarget() || !modelEntry) { if (!modelEntry) toast.warn(t('Pick the printer model first — the EEPROM read keys are model-specific.')); return; }
    if (isReadOnlyModel(modelEntry)) { toast.warn(t('This model is read-only here: the database has no reset for it.')); return; }
    const n = Object.keys(modelEntry.rawReset).length;
    const first = await showConfirm({
      title: t('Factory reset'), danger: true, confirmLabel: t('Continue'),
      message: `${t('Factory reset permanently writes the waste-counter EEPROM for this model. Run it ONLY right after replacing the waste ink pads or maintenance box — it cannot be undone.')}\n\n${model} · ${n} ${t('bytes')}`,
    });
    if (!first) return;
    if (!await showConfirm({ title: t('Factory reset'), danger: true, confirmLabel: t('Write to the EEPROM'), message: t('Really write to the EEPROM now?') })) return;
    setBusy(true);
    try {
      const r = await epsonResetWastePermanent(printer, modelEntry, { log: logFn, transport: toolTransport, host: host.trim() || undefined });
      const commitNote = r.commit.length ? ` · ${t('completion byte')}: ${r.commit.filter(c => c.verified).length}/${r.commit.length}` : '';
      push(r.ok ? 'info' : 'err', `${t('Writes acknowledged')}: ${r.okCount}/${r.total}${r.naCount > 0 ? ` · NA ${r.naCount}` : ''}${commitNote}`);
      if (r.ok) toast.success(t('Waste counters reset. Read them back to verify.'));
      else push('err', t('Not every write was acknowledged — verify the model choice and try reading the counters.'));
      await poll(true);
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runBackup = async () => {
    if (!needTarget() || !modelEntry) return;
    if (!await showConfirm({ title: t('Back up EEPROM'), confirmLabel: t('Read now'), message: t('Back up the EEPROM now? This only reads — nothing is modified.') })) return;
    setBusy(true);
    try {
      const dump = await epsonDumpEeprom(printer, modelEntry, epsonBackupAddresses(modelEntry), { transport: toolTransport, log: logFn, host: host.trim() || undefined });
      if (dump.answered === 0) { push('info', t('No EEPROM answers — check the model choice; a wrong read key keeps the printer silent.')); return; }
      const backup = makeEepromBackup(model, dump.values, serial.trim() || undefined);
      const stamp = new Date().toISOString().slice(0, 10);
      download(`epson-${model.replace(/[^\w-]+/g, '_')}-eeprom-${stamp}.json`, JSON.stringify(backup, null, 1), 'application/json');
      push('info', `${t('Backup saved')}: ${dump.answered}/${dump.requested}`);
      toast.success(`${t('Backup saved')}: ${dump.answered}/${dump.requested}`);
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onRestoreFile = async (file: File) => {
    if (!printer || !modelEntry) return;
    try {
      await ensureEpsonModelDatabase();
      const backup = parseEepromBackup(await file.text());
      if (backup.model !== model) {
        toast.warn(`${t('The backup is for model')} ${backup.model} — ${t('current selection')}: ${model}`, { title: t('Printer status') });
        if (!await showConfirm({ title: t('Restore backup'), danger: true, message: `${t('The backup is for model')} ${backup.model}, ${t('current selection')}: ${model}. ${t('Restore anyway?')}` })) return;
      }
      const n = Object.keys(backup.values).length;
      if (!await showConfirm({ title: t('Restore backup'), danger: true, confirmLabel: t('Write'), message: `${t('Restore writes')} ${n} ${t('EEPROM bytes from the backup. Continue?')} (${backup.savedAt})` })) return;
      setBusy(true);
      const r = await epsonRestoreBackup(printer, modelEntry, backup, { transport: toolTransport, log: logFn, host: host.trim() || undefined });
      if (r.skipped.length) push('info', tf('{n} byte(s) left alone — the printer’s own serial, head ID and MAC are never written back.', { n: r.skipped.length }));
      push(r.ok ? 'info' : 'err', `${t('Writes acknowledged')}: ${r.okCount}/${r.total}${r.naCount > 0 ? ` · NA ${r.naCount}` : ''}`);
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runStats = async () => {
    if (!needTarget() || !modelEntry) return;
    setBusy(true);
    setStats(null);
    try {
      setStats(await epsonReadStats(printer, modelEntry, { log: logFn, transport: toolTransport, host: host.trim() || undefined }));
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendMaintenance = async (label: string, hex: string, confirmText: string) => {
    if (!needTarget()) return;
    if (!await showConfirm({ title: label, confirmLabel: t('Run'), message: confirmText })) return;
    setBusy(true);
    push('tx', `${label} · ${hex.replace(/\s+/g, ' ')}`);
    try {
      const reply = virtual ? await epsonVirtualTransact(hex, 30, printer) : await epsonTransact(printer, hex, 400);
      if (reply.length > 0) push('rx', explainEpsonReply(reply));
      push('info', t('Command sent — the printer runs the cycle on its own.'));
      await poll(true);
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runTool = async (tool: PrinterTool) => {
    switch (tool) {
      case 'read-waste': return runReadWaste();
      case 'temp-reset': return runTempReset();
      case 'factory-reset': return runFactoryReset();
      case 'eeprom-backup': return runBackup();
      case 'head-clean': return sendMaintenance(t('Head cleaning'), buildD4Command('CH', 0, 0), t('Run a head cleaning cycle now? It uses a little ink.'));
      case 'nozzle-check': return sendMaintenance(t('Nozzle check'), buildD4Command('VI', 0, 0), t('Print a nozzle check page now?'));
      case 'resume-queue':
        if (!needTarget()) return;
        await configureSpoolerQueue(printer, { paused: false, workOffline: false });
        push('info', t('Queue resumed and taken online.'));
        toast.success(t('Queue resumed and taken online.'));
        return poll(false);
      case 'clear-queue':
        if (!needTarget()) return;
        if (!await showConfirm({ title: t('Clear queue'), danger: true, confirmLabel: t('Delete all jobs'), message: t('Delete every job waiting in the Windows print queue?') })) return;
        await clearSpoolerJobs(printer);
        push('info', t('Queue cleared.'));
        return poll(false);
      case 'refresh': return poll(true);
      case 'print-debug': setTab('debug'); return;
      case 'raw-workbench':
        close();
        useEditor.getState().setModal('showEpsonMaint', true);
        return;
    }
  };

  /* ---------------- debug tab helpers ---------------- */
  const runSelfTest = async () => {
    if (!printer) { toast.warn(t('Pick a printer first.')); return; }
    setBusy(true);
    setSelfTest(null);
    try {
      const list = await listStatusPrinters();
      const steps = await runPrintSelfTest({
        printer, virtual, transport: toolTransport, host: host.trim() || snapshot?.host || undefined, shell,
        isEpson: virtual ? !laser : Boolean(selected?.isEpson),
        listPrinters: async () => list,
        spoolerStatus: (p) => readSpoolerStatus(p),
        spoolerJobs: (p) => readSpoolerJobs(p),
        rawTransact: (p, hex, ms) => (isVirtualPrinter(p) ? epsonVirtualTransact(hex, 20, p) : epsonTransact(p, hex, ms)),
        networkRead: async (h) => (await readNetworkStatus(h, { log: logFn }).catch(() => null))?.status ?? null,
        driverTrays: (p) => listDriverTrays(p),
      });
      setSelfTest(steps);
      for (const s of steps) push(s.status === 'fail' ? 'err' : 'info', `[${s.status}] ${t(s.label)}${s.ms !== undefined ? ` (${s.ms} ms)` : ''} — ${s.detail}`);
      await refreshQueue();
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refreshQueue = async () => {
    if (!printer) return;
    try {
      const [status, list] = await Promise.all([readSpoolerStatus(printer), readSpoolerJobs(printer)]);
      setSpoolerView(status);
      setJobs(list);
    } catch (e) {
      push('err', (e as Error).message);
    }
  };

  const envRows = (): PrintEnvRow[] => describePrintEnvironment({
    shell, defaultPrinter: printers.find(p => p.isDefault)?.name ?? null, queueCount: printers.filter(p => !isVirtualPrinter(p.name)).length,
  });

  const exportReport = () => {
    const text = buildPrinterStatusReport({
      snapshot: snapshot, env: envRows().map(r => [t(r.label), r.value]), spoolerStatus: spoolerView, jobs,
      selfTestSteps: selfTest?.map(s => ({ ...s, label: t(s.label) })), logLines: entries.map(e => `${e.dir.toUpperCase()} ${e.text}`),
    });
    download(`anchorworks-printer-report-${new Date().toISOString().slice(0, 10)}.txt`, text, 'text/plain');
    toast.success(t('Report saved'));
  };

  const sendCustom = async () => {
    if (!needTarget() || !customHex.trim()) return;
    if (transport === 'snmp' && !virtual) { toast.warn(t('The hex console sends raw local print jobs — switch the transport to Simple or 1284.4 to use it.')); return; }
    setBusy(true);
    push('tx', customHex);
    try {
      const reply = virtual ? await epsonVirtualTransact(customHex, 30, printer) : await epsonTransact(printer, customHex, 1200);
      push(reply.length > 0 ? 'rx' : 'info', reply.length > 0 ? explainEpsonReply(reply) : t('No reply.'));
    } catch (e) {
      push('err', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- derived ---------------- */
  const lookupResult = lookup.trim() ? lookupErrorCode(lookup) : null;
  const virtualRows = printers.filter(p => isVirtualPrinter(p.name));
  const epsonQueues = printers.filter(p => !isVirtualPrinter(p.name) && p.isEpson);
  const otherQueues = printers.filter(p => !isVirtualPrinter(p.name) && !p.isEpson);
  // One card per queue for the strip under the picker. `peers` is what makes
  // this re-run when another queue's reading changed; the picked queue's own
  // snapshot is the live one, so a scenario switch shows without a round trip.
  const overview = buildPrinterOverview(
    { printers, error: listError }, now,
    name => (name === printer ? snapshot ?? undefined : getPrinterSnapshot(name) ?? undefined),
  );
  const issues = snapshot?.issues ?? [];
  const actionable = issues.filter(i => i.tools?.length && i.severity !== 'info');
  // What the network tier reported, the address it used, and how it got there.
  const mib = snapshot?.mib ?? null;
  const snapshotHost = snapshot?.host ?? '';
  const supplies: MibSupply[] = mib?.supplies ?? [];
  const trays: MibTray[] = mib?.trays ?? [];
  const shownTrays = !virtual && driverTrays?.printer === printer ? driverTrays.list : null;
  const viaLabel = snapshot?.network === 'ipp' ? 'IPP' : snapshot?.network === 'snmp' ? 'SNMP' : null;
  // The device's own web page (a bizhub's Web Connection): counters, consumables and network settings.
  const webUrl = virtual ? null : printerWebUrl(snapshotHost);  const isKonica = isKonicaMinolta(snapshot?.vendor ?? selected?.vendor, selected?.name);

  const hostSourceLabel = snapshot?.hostSource === 'wsd' ? t('WSD device registry')
    : snapshot?.hostSource === 'tcpip-port' ? t('TCP/IP port')
    : snapshot?.hostSource === 'name' || snapshot?.hostSource === 'port' ? t('port name') : '';
  const queueNeedsResume = spoolerView
    ? isBlockingSpoolerBits(spoolerView.status, spoolerView.attributes) && (
      (spoolerView.status & PRINTER_STATUS_BITS.PAUSED) !== 0 || (spoolerView.status & PRINTER_STATUS_BITS.OFFLINE) !== 0
      || (spoolerView.attributes & PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE) !== 0)
    : false;
  const ageSec = snapshot ? Math.max(0, Math.round((now - snapshot.at) / 1000)) : null;

  const focusTab = (next: Tab) => {
    setTab(next);
    requestAnimationFrame(() => document.getElementById(`printer-status-tab-${next}`)?.focus());
  };
  const onTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = TABS.findIndex(x => x.id === tab);
    if (event.key === 'Home') return focusTab(TABS[0]!.id);
    if (event.key === 'End') return focusTab(TABS[TABS.length - 1]!.id);
    focusTab(TABS[(index + (event.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length]!.id);
  };

  const ToolButtons = ({ tools, disabled }: { tools: PrinterTool[]; disabled?: boolean }) => (
    <span className="flex flex-wrap gap-1">
      {tools.map(tool => (
        <button
          key={tool} type="button" className="btn py-0.5! px-1.5! text-[10px]! flex items-center gap-1"
          disabled={busy || disabled} data-printer-tool={tool}
          onClick={() => { void runTool(tool); }}
        >
          <Wrench size={10} aria-hidden="true" />{t(TOOL_LABEL[tool])}
        </button>
      ))}
    </span>
  );

  const IssueCard = ({ issue, compact }: { issue: Issue; compact?: boolean }) => (
    <div className={`rounded border px-2 py-1.5 ${issue.severity === 'error' ? 'border-danger/40 bg-danger/5' : issue.severity === 'warning' ? 'border-warn/40 bg-warn/5' : 'border-border bg-panel2'}`} data-issue-id={issue.id} data-issue-severity={issue.severity}>
      <div className="flex items-start gap-1.5">
        <span className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[issue.severity]}`} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            {/* ST2 entries are named after what they mean, so the code would repeat the title. */}
            {issue.code !== issue.title && <span className={`font-mono text-[10px] font-semibold ${SEVERITY_CLASS[issue.severity]}`}>{t(issue.code)}</span>}
            {issue.detail && <span className="text-[10px] text-muted">{issue.detail}</span>}
            <span className="text-xs font-medium text-ink">{t(issue.title)}</span>
          </div>
          {!compact && <p className="mt-0.5 text-[10px] text-ink/80 leading-relaxed">{t(issue.cause)}</p>}
          {!compact && (
            <ol className="mt-1 space-y-0.5 pl-3 text-[10px] text-ink/85 list-decimal">
              {issue.fixes.map(f => <li key={f}>{t(f)}</li>)}
            </ol>
          )}
          {!compact && issue.tools?.length ? <div className="mt-1.5"><ToolButtons tools={issue.tools} /></div> : null}
        </div>
      </div>
    </div>
  );

  const Bar = ({ value, color }: { value: number; color: string }) => (
    <span className="block h-2 min-w-0 flex-1 overflow-hidden rounded bg-border" aria-hidden="true">
      <span className="block h-full" style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </span>
  );

  // A toner / drum / waste-box row: the bar is the level the printer
  // reports; a receptacle (waste toner box) fills where a consumable empties.
  const SupplyRow = ({ supply }: { supply: MibSupply }) => {
    const pct = supply.percent;
    const color = SUPPLY_COLORS[supply.color];
    const empty = !supply.receptacle && pct === 0;
    const full = supply.receptacle && pct !== null && pct >= 100;
    const low = pct !== null && (supply.receptacle ? pct >= RECEPTACLE_HIGH_PERCENT : pct <= SUPPLY_LOW_PERCENT);
    const word = full ? t('full') : empty ? t('empty') : low ? (supply.receptacle ? t('nearly full') : t('low')) : null;
    const tone = full || empty ? 'text-danger' : low ? 'text-warn' : '';
    return (
      <div className="flex items-center gap-2" data-supply={supply.name} data-supply-level={pct ?? 'unknown'} data-supply-kind={supply.receptacle ? 'receptacle' : 'consumable'}>
        <span className="inline-block h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: color }} aria-hidden="true" />
        <span className="w-28 shrink-0 truncate text-muted" title={`${supply.name} · ${t(SUPPLY_TYPE_LABEL[supply.type])}`}>{supply.name}</span>
        <Bar value={pct ?? 0} color={tone === 'text-danger' ? 'var(--color-danger)' : tone === 'text-warn' ? 'var(--color-warn)' : color} />
        <span className={`w-20 shrink-0 text-right tabular-nums font-medium ${tone}`}>
          {pct === null ? '—' : `${Math.round(pct)}%`}{word ? <span className="ml-1 font-normal text-muted">{word}</span> : null}
        </span>
      </div>
    );
  };

  // A paper tray as the printer reports it: media, level, state word.
  const TrayRow = ({ tray, default: isDefault }: { tray: MibTray; default: boolean }) => {
    const empty = tray.level === 0 || tray.percent === 0;
    const fault = tray.status.critical || tray.status.nonCritical;
    const lowPaper = tray.percent !== null && tray.percent <= 20 && !empty;
    const state = tray.status.offline ? t('Offline')
      : empty ? t('Out of paper')
      : tray.status.critical ? t('Needs attention')
      : fault || lowPaper ? t('Paper low')
      : tray.status.available ? t('Ready') : t('Not reported');
    const quiet = tray.status.offline || state === t('Not reported');
    const tone = quiet ? 'text-muted' : empty || tray.status.critical ? 'text-danger' : fault || lowPaper ? 'text-warn' : 'text-success';
    return (
      <div className="flex items-center gap-2 px-2 py-1 text-[10px]" data-tray={tray.name} data-tray-level={tray.percent ?? 'unknown'} data-tray-media={tray.media ?? ''}>
        <span className="w-24 shrink-0 truncate text-ink">
          {trayLabel(tray.name, tf)}
          {isDefault && <span className="ml-1 rounded bg-panel2 px-1 text-[9px] text-muted">{t('default')}</span>}
        </span>
        <span className="w-24 shrink-0 truncate text-muted" title={tray.dimsMm ? `${tray.dimsMm[0]} × ${tray.dimsMm[1]} mm` : undefined}>{tray.media ? t(tray.media) : '—'}</span>
        {tray.percent !== null ? (
          <>
            <Bar value={tray.percent} color="var(--color-success)" />
            <span className="w-14 shrink-0 text-right tabular-nums">
              {tray.capacityUnit === 'sheets' && tray.level !== null && tray.level >= 0 && tray.capacity !== null ? `${tray.level}/${tray.capacity}` : `${Math.round(tray.percent)}%`}
            </span>
          </>
        ) : (
          <>
            <Bar value={empty ? 0 : 100} color="var(--color-border)" />
            <span className="w-14 shrink-0 text-right text-muted">{empty ? '0%' : tray.level === -3 ? t('paper present') : '—'}</span>
          </>
        )}
        <span className={`w-24 shrink-0 text-right ${tone}`}>{state}</span>
      </div>
    );
  };

  return (
    <div
      className="absolute inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      role="dialog" aria-modal="true" aria-labelledby="printer-status-title" data-printer-dialog="true"
    >
      <div className="bg-panel border border-border rounded-lg w-[780px] max-w-[96%] max-h-[calc(100vh-4rem)] overflow-hidden flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border bg-panel2 shrink-0">
          <h2 id="printer-status-title" className="dialog-title flex items-center gap-2">
            <Printer size={14} aria-hidden="true" className="text-[#ff2e9a]" />
            {t('Printer status')}
          </h2>
          <button onClick={close} className="btn-dialog-close" aria-label={t('Close')}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Picker row — shared by every tab */}
        <div className="px-4 py-2 border-b border-border bg-panel2/40 text-xs shrink-0 flex flex-wrap items-center gap-1.5">
          <select className="input flex-1 min-w-[200px]" value={printer} onChange={e => choosePrinter(e.target.value)} aria-label={t('Printer')} data-printer-picker>
            {virtualRows.map(p => <option key={p.name} value={p.name}>{t(virtualPrinterLabel(p.name) ?? p.name)}</option>)}
            {epsonQueues.length > 0 && <optgroup label="Epson">{epsonQueues.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>}
            {otherQueues.length > 0 && <optgroup label={t('Other printers')}>{otherQueues.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>}
            {virtualRows.length === 0 && !native && <option value="">{t('No printers found')}</option>}
          </select>
          {virtual ? (
            laser ? (
              <select className="input w-56" value={laserScenario} onChange={e => loadLaserScenario(e.target.value as LaserScenario)} aria-label={t('Scenario')} data-printer-scenario>
                {LASER_SIM_SCENARIOS.map(s => <option key={s.id} value={s.id}>{t(s.label)}</option>)}
              </select>
            ) : (
              <select className="input w-56" value={scenario} onChange={e => loadScenario(e.target.value as PrinterSimScenario)} aria-label={t('Scenario')} data-printer-scenario>
                {PRINTER_SIM_SCENARIOS.map(s => <option key={s.id} value={s.id}>{t(s.label)}</option>)}
              </select>
            )
          ) : (
            <>
              <select className="input w-40" value={transport} onChange={e => setTransport(e.target.value as StatusTransport)} aria-label={t('Transport')} data-printer-transport>
                <option value="auto">{t('Auto (try every path)')}</option>
                <option value="bare">{t('Simple transport')}</option>
                <option value="d4">{t('1284.4 handshake')}</option>
                <option value="snmp">{t('SNMP network')}</option>
              </select>
              {transport !== 'd4' && transport !== 'bare' && (
                <input
                  type="text" className="input font-mono w-44" value={host} onChange={e => setHost(e.target.value)} placeholder={selected?.host ?? '192.168.1.50'}
                  aria-label={t('Printer IP address')} spellCheck={false} data-printer-host
                  title={selected?.host ? tf('Found via {source}', { source: selected.hostSource === 'wsd' ? t('WSD device registry') : selected.hostSource === 'tcpip-port' ? t('TCP/IP port') : t('port name') }) : t('The printer’s IP address or host name')}
                />
              )}
            </>
          )}
          <select className="input w-32" value={String(autoRefreshMs)} onChange={e => setAutoRefreshMs(Number(e.target.value))} aria-label={t('Auto-refresh')}>
            {AUTO_REFRESH_CHOICES.map(ms => <option key={ms} value={String(ms)}>{ms === 0 ? t('Off') : `${ms / 1000} s`}</option>)}
          </select>
          <button type="button" className="btn flex items-center gap-1" onClick={() => { void poll(true); }} disabled={busy || !printer} data-printer-refresh>
            <RefreshCw size={12} className={busy ? 'animate-spin' : ''} aria-hidden="true" />
            {t('Refresh')}
          </button>
        </div>

        {/* Printer strip — one card per installed queue, a click moves the whole dialog to it */}
        {overview.length > 1 && (
          <div className="px-4 py-1.5 border-b border-border bg-panel2/20 shrink-0" data-printer-strip>
            {/* Cards wrap: every queue stays visible without a horizontal scroll, however many are installed. */}
            <div role="radiogroup" aria-label={t('Printers')} className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
              {overview.map(row => {
                const active = row.printer === printer;
                return (
                  <button
                    key={row.printer} type="button" role="radio" aria-checked={active} onClick={() => choosePrinter(row.printer)}
                    data-printer-card={row.printer} data-printer-card-health={row.health} data-printer-card-alerts={row.alerts}
                    title={row.ageMs === null ? row.printer : `${row.printer} · ${tf('Updated {n}s ago', { n: String(Math.round(row.ageMs / 1000)) })}`}
                    className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[10px] shrink-0 transition-colors ${active ? 'border-[#ff2e9a] bg-panel2 text-ink' : 'border-border hover:border-strong text-ink/85'}`}
                  >
                    <span className={`inline-block h-2 w-2 rounded-full ${HEALTH_DOT[row.health]}`} aria-hidden="true" />
                    <span className="max-w-44 truncate">{t(row.label)}</span>
                    <span className="text-muted">{t(printerStatusLabelKey(row.coarse ?? 'unknown'))}</span>
                    {(row.ink.length > 0 || row.supplies.length > 0) && (
                      <span className="flex items-end gap-px h-2.5" aria-hidden="true">
                        {(row.ink.length > 0
                          ? row.ink.map(ink => ({ color: ink.color, level: ink.level }))
                          : row.supplies.filter(s => !s.receptacle).slice(0, 6).map(s => ({ color: s.color, level: s.percent ?? 0 })))
                          .map((ink, i) => (
                            <span key={i} className="inline-block w-[3px] rounded-sm" style={{ height: `${Math.max(15, ink.level)}%`, background: SUPPLY_COLORS[ink.color as keyof typeof SUPPLY_COLORS] ?? inkColor(ink.color) }} />
                          ))}
                      </span>
                    )}
                    {row.alerts > 0 && (
                      <span className={`rounded px-1 text-[9px] font-semibold text-white ${row.health === 'error' ? 'bg-danger' : 'bg-warn text-black'}`}>{row.alerts}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Tabs */}
        <div role="tablist" className="flex border-b border-border px-2 bg-panel2/40 text-xs shrink-0" onKeyDown={onTabListKeyDown} aria-label={t('Printer status sections')}>
          {TABS.map(({ id, label }) => {
            const icon = id === 'status' ? <Droplets size={12} aria-hidden="true" /> : id === 'errors' ? <AlertTriangle size={12} aria-hidden="true" /> : id === 'tools' ? <Recycle size={12} aria-hidden="true" /> : <Bug size={12} aria-hidden="true" />;
            const badge = id === 'errors' && actionable.length > 0 ? <span className="ml-1 rounded bg-danger px-1 text-[9px] font-semibold text-white">{actionable.length}</span> : null;
            return (
              <button
                key={id} type="button" role="tab" id={`printer-status-tab-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)} title={t('Use Left/Right arrows to switch sections')}
                className={`px-3 py-2 flex items-center gap-1.5 border-b-2 transition-colors -mb-px ${tab === id ? 'border-[#ff2e9a] text-ink' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {icon}<span>{t(label)}</span>{badge}
              </button>
            );
          })}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 text-xs">
          {/* ---------------- STATUS ---------------- */}
          {tab === 'status' && (
            <div role="tabpanel" aria-labelledby="printer-status-tab-status" data-printer-pane="status" className="space-y-3">
              {shell !== 'tauri' && !virtual && (
                <div className="rounded border border-warn/50 bg-warn/10 px-2 py-1.5 text-[10px] text-warn flex gap-1.5">
                  <AlertTriangle size={12} aria-hidden="true" className="mt-px shrink-0" />
                  <span>{t('Printer queries need the Windows desktop app')}</span>
                </div>
              )}
              {listError && <div className="rounded border border-danger/40 bg-danger/10 px-2 py-1.5 text-[10px] text-danger">{listError}</div>}

              {/* Health banner */}
              <div className="rounded border border-border bg-panel2 px-3 py-2" role="status" data-printer-health={snapshot?.health ?? 'unknown'}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-block h-3 w-3 rounded-full ${snapshot ? HEALTH_DOT[snapshot.health] : 'bg-border'}`} aria-hidden="true" />
                  <span className="text-sm font-semibold text-ink">{snapshot ? t(HEALTH_LABEL[snapshot.health]) : t('No data')}</span>
                  {snapshot?.st2?.status && <span className="text-muted">· {t(snapshot.st2.status)}</span>}
                  {snapshot?.coarse && <span className="text-muted">· {t('Windows')}: {t(printerStatusLabelKey(snapshot.coarse))}</span>}
                  {ageSec !== null && <span className="ml-auto text-[10px] text-muted tabular-nums">{tf('Updated {n}s ago', { n: String(ageSec) })}</span>}
                </div>
                {selected && !virtual && <div className="mt-1 text-[10px] text-muted truncate">{selected.driver} · {selected.port}</div>}
                {snapshotHost && (!virtual || laser) && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[10px] text-muted" data-printer-network={snapshot?.network ?? 'none'}>
                    <span>{t('Address')}: <span className="font-mono text-ink/80">{snapshotHost}</span>{hostSourceLabel ? ` · ${t('found via')} ${hostSourceLabel}` : ''}</span>
                    {viaLabel && <span>· {tf('answered via {via}', { via: viaLabel })}{snapshot?.st2 && snapshot.answeredVia && snapshot.answeredVia !== 'snmp' ? ` + ${snapshot.answeredVia === 'd4' ? '1284.4' : t('Simple transport')}` : ''}</span>}
                    {webUrl && (
                      <button type="button" className="btn py-0! px-1.5! text-[10px]!" onClick={() => { void openExternal(webUrl); }} data-printer-webpage={webUrl}>{t('Open the printer’s web page')}</button>
                    )}
                  </div>
                )}
                {snapshot?.probeError && !virtual && (
                  <div className="mt-1 text-[10px] text-muted break-all" title={snapshot.probeError}>{t('Probes with no answer')}: {snapshot.probeError}</div>
                )}
                {virtual && <div className="mt-1 text-[10px] text-muted">{t('Virtual printer — nothing reaches a real queue. Switch the scenario to rehearse every diagnosis.')}</div>}
              </div>

              {/* Ink */}
              <section>
                <div className="field-label mb-1 flex items-center gap-1"><Droplets size={11} aria-hidden="true" />{t('Ink levels')}</div>
                {snapshot && snapshot.ink.length === 0 && supplies.length > 0 ? (
                  <div className="text-[10px] text-muted">{t('No ink table — this printer reports toner and other supplies instead (Supplies below).')}</div>
                ) : snapshot && snapshot.ink.length > 0 ? (
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                    {snapshot.ink.map((ink, i) => (
                      <div key={`${ink.cartridge}-${i}`} className="flex items-center gap-2" data-ink={ink.cartridge} data-ink-level={ink.level}>
                        <span className="inline-block h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: inkColor(ink.color) }} aria-hidden="true" />
                        <span className="w-20 shrink-0 truncate text-muted">{t(ink.cartridge)}</span>
                        <Bar value={ink.level} color={inkColor(ink.color)} />
                        <span className={`w-9 shrink-0 text-right tabular-nums font-medium ${ink.level <= 0 ? 'text-danger' : ink.level <= 15 ? 'text-warn' : ''}`}>{ink.level}%</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10px] text-muted">
                    {snapshot?.queried && !snapshot.gotReply ? t('The printer did not answer the status query') : t('No ink data yet — refresh, or the model reports ink only over 1284.4 / SNMP.')}
                  </div>
                )}
              </section>

              {/* Supplies — the vendor-neutral reading (toner, drum, waste box…) */}
              {supplies.length > 0 && (
                <section data-printer-pane="supplies">
                  <div className="field-label mb-1 flex items-center gap-1"><Droplets size={11} aria-hidden="true" />{t('Supplies')}</div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                    {supplies.map((supply, i) => (
                      <SupplyRow key={`${supply.index}-${i}`} supply={supply} />
                    ))}
                  </div>
                  <div className="mt-1 text-[10px] text-muted">
                    {supplies.map(s => s.type).filter((v, i, a) => a.indexOf(v) === i).map(type => t(SUPPLY_TYPE_LABEL[type])).join(' · ')}
                    {' · '}{viaLabel ? tf('via {via}', { via: viaLabel }) : t('network')}
                  </div>
                </section>
              )}

{/* Paper trays — what the printer reports, and what the Windows driver will offer */}
              {(trays.length > 0 || (shownTrays && shownTrays.trays.length > 0)) && (
                <section data-printer-pane="trays">
                  <div className="field-label mb-1 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1"><Layers size={11} aria-hidden="true" />{t('Paper trays')}</span>
                    {shownTrays && shownTrays.trays.length > 0 && (
                      <label className="flex items-center gap-1.5 text-[10px] font-normal text-muted">
                        <span>{t('Default tray for new jobs')}</span>
                        <select
                          className="input py-0! text-[10px]! w-44" value={shownTrays.defaultSource === null ? '' : String(shownTrays.defaultSource)}
                          onChange={e => { if (e.target.value !== '' && Number(e.target.value) !== shownTrays.defaultSource) void makeDefaultTray(Number(e.target.value)); }}
                          aria-label={t('Default tray for new jobs')} data-printer-default-tray disabled={busy}
                        >
                          {shownTrays.defaultSource === null && <option value="">{t('Printer default')}</option>}
                          {shownTrays.trays.map(tray => <option key={tray.source} value={String(tray.source)}>{t(trayDisplayName(tray))}</option>)}
                        </select>
                      </label>
                    )}
                  </div>
                  {trays.length > 0 ? (
                    <div className="divide-y divide-border rounded border border-border">
                      {trays.map((tray, i) => <TrayRow key={`${tray.index}-${i}`} tray={tray} default={mib?.defaultTray === tray.index} />)}
                    </div>
                  ) : (
                    <div className="text-[10px] text-muted">{t('No tray levels reported — the printer is not on the network or has no level sensors; the driver’s trays are in the list above.')}</div>
                  )}
                  {shownTrays && shownTrays.trays.length > 0 && (
                    <div className="mt-1 text-[10px] text-muted">
                      {t('Windows driver trays')}: {shownTrays.trays.map(tray => t(trayDisplayName(tray))).join(' · ')}
                      {mib?.marginsMm ? ` · ${t('unprintable margin')} ≥ ${Math.min(...Object.values(mib.marginsMm)).toFixed(1)} mm` : ''}
                    </div>
                  )}
                </section>
              )}

              {/* Waste / box / pages */}
              <section className="grid grid-cols-2 gap-3">
                <div>
                  <div className="field-label mb-1">{t('Waste ink counters')}</div>
                  {(waste?.readings ?? snapshot?.waste ?? []).length > 0 ? (
                    <div className="space-y-1.5">
                      {(waste?.readings ?? snapshot?.waste ?? []).map((r, i) => (
                        <div key={i}>
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="text-muted">{t(r.label)}</span>
                            <span className={`tabular-nums font-semibold ${r.percent === null ? 'text-muted' : r.percent >= 90 ? 'text-danger' : r.percent >= 70 ? 'text-warn' : 'text-success'}`}>{r.percent === null ? '—' : `${r.percent}%`}</span>
                          </div>
                          <Bar value={r.percent ?? 0} color={r.percent === null ? '#8a8a8a' : r.percent >= 90 ? 'var(--color-danger)' : r.percent >= 70 ? 'var(--color-warn)' : 'var(--color-success)'} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-[10px] text-muted">
                      {t('Not read yet')}
                      <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" disabled={busy || !printer || !modelEntry} onClick={() => { void runReadWaste(); }}>{t('Read counters')}</button>
                    </div>
                  )}
                </div>
                <div>
                  <div className="field-label mb-1">{t('Maintenance box')}</div>
                  {snapshot && snapshot.maintenanceBoxes.length > 0 ? snapshot.maintenanceBoxes.map((box, i) => {
                    const label = box.level === 0 ? t('not full') : box.level === 1 ? t('near full') : t('FULL');
                    return (
                      <div key={i} className={`text-[10px] ${box.level === 2 ? 'text-danger font-semibold' : box.level === 1 ? 'text-warn' : 'text-success'}`}>
                        {t('Maintenance box')} {i + 1}: {label}{box.resetCount !== undefined ? <span className="text-muted"> · {t('resets')}: {box.resetCount}</span> : null}
                      </div>
                    );
                  }) : <div className="text-[10px] text-muted">{t('Not reported')}</div>}
                  {snapshot?.st2?.paperCount && (
                    <div className="mt-2 text-[10px] text-muted tabular-nums">{t('Pages')}: {snapshot.st2.paperCount.page} · {t('color')} {snapshot.st2.paperCount.color} · {t('mono')} {snapshot.st2.paperCount.mono}</div>
                  )}
                  {mib?.pages !== null && mib?.pages !== undefined && (
                    <div className="mt-2 text-[10px] text-muted tabular-nums">{t('Pages')}: {mib.pages.toLocaleString()}</div>
                  )}
                  {mib?.display && <div className="mt-1 text-[10px] text-ink/80 break-words">{t('Panel')}: {mib.display}</div>}
                  {mib?.serial && <div className="mt-1 text-[10px] text-muted">{t('Serial number')}: <span className="font-mono">{mib.serial}</span></div>}
                  {mib?.description && <div className="mt-1 text-[10px] text-muted break-words" title={mib.description}>{t('Device')}: {mib.description}</div>}
                </div>
              </section>

              {/* Identity */}
              <section className="rounded border border-border bg-panel2 px-2 py-1.5 text-[10px]">
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
                  <Row k={t('Model')} v={mib?.model || model || '—'} />
                  <Row k={t('Serial number')} v={serial || snapshot?.serial || '—'} mono />
                  <Row k={t('Firmware')} v={snapshot?.firmware || '—'} mono />
                  <Row k={t('Transport')} v={virtual ? t(virtualPrinterLabel(printer) ?? printer) : transport === 'auto' ? t('Auto (try every path)') : transport} />
                </div>
                {snapshot?.identity && <div className="mt-1 font-mono text-[9px] text-muted break-all">{snapshot.identity}</div>}
              </section>

              {/* Top issues */}
              {issues.length > 0 && (
                <section>
                  <div className="field-label mb-1 flex items-center justify-between">
                    <span>{t('Current issues')}</span>
                    <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => setTab('errors')}>{t('All issues and fixes')} →</button>
                  </div>
                  <div className="space-y-1">
                    {issues.slice(0, 3).map(i => (
                      <button key={i.id} type="button" className="block w-full text-left" onClick={() => setTab('errors')}>
                        <IssueCard issue={i} compact />
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {snapshot?.error && <div className="text-[10px] text-danger break-all">{snapshot.error}</div>}
            </div>
          )}

          {/* ---------------- ERRORS ---------------- */}
          {tab === 'errors' && (
            <div role="tabpanel" aria-labelledby="printer-status-tab-errors" data-printer-pane="errors" className="space-y-3">
              <section>
                <div className="field-label mb-1 flex items-center gap-1"><Search size={11} aria-hidden="true" />{t('Look up an error code')}</div>
                <div className="text-[10px] text-muted mb-1.5">{t('Type what the printer panel shows — 0x97, E-01, 000031, C-0202 (Konica Minolta), or describe the lights. Codes vary by model: confirm with the manual.')}</div>
                <input
                  type="search" className="input font-mono" value={lookup} onChange={e => setLookup(e.target.value)}
                  placeholder="0x97 · E-01 · 000031 · C-0202 · lights flashing" aria-label={t('Error code')} data-printer-lookup
                />
                {lookupResult?.entry && <EntryCard entry={lookupResult.entry} />}
                {lookupResult && !lookupResult.entry && lookupResult.suggestions.length > 0 && (
                  <div className="mt-1.5 space-y-1">
                    {lookupResult.suggestions.map(e => (
                      <button key={e.id} type="button" className="block w-full text-left" onClick={() => setLookup(e.code)}>
                        <EntryCard entry={e} compact />
                      </button>
                    ))}
                  </div>
                )}
                {lookupResult && !lookupResult.entry && lookupResult.suggestions.length === 0 && (
                  <div className="mt-1.5 text-[10px] text-muted">{t('No matching code. Check the spelling, or search the model manual.')}</div>
                )}
              </section>

              <section>
                <div className="field-label mb-1">{t('Live diagnosis')}</div>
                {issues.length === 0 ? (
                  <div className="text-[10px] text-muted">{snapshot ? t('Nothing to fix — the last snapshot is clean.') : t('No snapshot yet — refresh the status first.')}</div>
                ) : (
                  <div className="space-y-1.5">
                    {issues.map(i => <IssueCard key={i.id} issue={i} />)}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ---------------- TOOLS ---------------- */}
          {tab === 'tools' && (
            <div role="tabpanel" aria-labelledby="printer-status-tab-tools" data-printer-pane="tools" className="space-y-3">
              <div className="flex items-start gap-1.5 rounded border border-warn/50 bg-warn/10 px-2 py-1.5 text-[10px] text-warn leading-relaxed">
                <AlertTriangle size={12} aria-hidden="true" className="mt-px shrink-0" />
                <span>{t('Maintenance commands go straight to the printer. Reading is safe; resets rewrite persistent counters. Run a reset only right after servicing the pads or replacing the maintenance box.')}</span>
              </div>
              {!isEpsonQueue && <div className="text-[10px] text-muted">{t('Ink and reset tools support Epson printers')}</div>}
              {isKonica && <KmGuide host={virtual ? null : snapshotHost} />}

              <section className="rounded border border-border bg-panel2 px-2 py-1.5">
                <div className="field-label mb-1">{t('Prerequisites')}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select className="input flex-1 min-w-[180px]" value={model} onChange={e => { setModel(e.target.value); setWaste(null); }} aria-label={t('Model')} data-printer-model>
                    <option value="">{t('Select model…')}</option>
                    {modelNames.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <button type="button" className="btn shrink-0" onClick={() => { const g = guessEpsonModel(selected?.name ?? '', snapshot?.identity ?? ''); if (g) { setModel(g); setWaste(null); } else toast.warn(t('Could not guess the model — the printer name and ID reply hold no known model.')); }} disabled={!selected && !virtual}>
                    {t('Guess')}
                  </button>
                  <input type="text" className="input font-mono flex-1 min-w-[180px]" value={serial} onChange={e => setSerial(e.target.value)} placeholder={t('Serial number (filled from the status block)')} aria-label={t('Serial number')} spellCheck={false} />
                </div>
                {modelEntry && (
                  <div className="mt-1 text-[10px] text-muted tabular-nums" data-printer-model-info={isReadOnlyModel(modelEntry) ? 'read-only' : 'reset'}>
                    {t('read key')} {modelEntry.readKey[0]}/{modelEntry.readKey[1]}
                    {modelEntry.mainWaste.oids.length > 0
                      ? ` · ${t('main counter')} ${modelEntry.mainWaste.oids.join(',')}${modelEntry.mainWaste.divider !== undefined ? ` ÷ ${modelEntry.mainWaste.divider}` : ` · ${t('scale unknown')}`}`
                      : ` · ${t('no counter known')}`}
                    {modelEntry.addrBytes && ` · ${t('1-byte EEPROM addresses')}`}
                    {modelEntry.conflict && ` · ${t('sources disagree on this model’s reset data — back up first')}`}
                    {isReadOnlyModel(modelEntry) && ` · ${t('read-only: the database has no reset for this model')}`}
                  </div>
                )}
                <EpsonModelDatabaseStatus />
                <label className="mt-1.5 flex items-center gap-1 text-[10px] text-muted">
                  <input type="checkbox" checked={readWaste} onChange={e => setReadWaste(e.target.checked)} />
                  {t('Read the waste counters on every refresh (slower)')}
                </label>
              </section>

              <section>
                <div className="field-label mb-1 flex items-center gap-1"><Recycle size={11} aria-hidden="true" />{t('Waste ink pad')}</div>
                <div className="grid grid-cols-3 gap-1">
                  <ToolButton icon={<HardDriveDownload size={12} aria-hidden="true" className="text-success" />} label={t('Read counters')} disabled={busy || !printer || !modelEntry || epsonWasteCounters(modelEntry).length === 0} onClick={() => { void runTool('read-waste'); }} tool="read-waste" />
                  <ToolButton icon={<Timer size={12} aria-hidden="true" className="text-warn" />} label={t('Temporary reset')} disabled={busy || !printer} onClick={() => { void runTool('temp-reset'); }} tool="temp-reset" hint={t('Clears the error until power-off; needs only the serial')} />
                  <ToolButton icon={<Recycle size={12} aria-hidden="true" className="text-danger" />} label={t('Factory reset')} disabled={busy || !printer || !modelEntry || isReadOnlyModel(modelEntry)} onClick={() => { void runTool('factory-reset'); }} tool="factory-reset" hint={t('Rewrites the EEPROM counters to factory state')} danger />
                </div>
                {waste && (
                  <div className="mt-1.5 rounded border border-border bg-panel2 px-2 py-1.5 text-[10px]" role="status">
                    {waste.readings.map((r, i) => (
                      <div key={i} className="mb-1 last:mb-0">
                        <div className="flex items-center justify-between">
                          <span className="text-muted">{t(r.label)}</span>
                          <span className={`tabular-nums font-semibold ${r.percent === null ? 'text-muted' : r.percent >= 90 ? 'text-danger' : r.percent >= 70 ? 'text-warn' : 'text-success'}`}>{r.percent === null ? '—' : `${r.percent}%`}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[9px] text-muted">{r.oids.map(a => `#${a}=${waste.values.get(a) !== undefined ? waste.values.get(a)!.toString(16).padStart(2, '0') : '??'}`).join(' ')}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <div className="field-label mb-1 flex items-center gap-1"><HardDriveDownload size={11} aria-hidden="true" />{t('EEPROM')}</div>
                <div className="grid grid-cols-3 gap-1">
                  <ToolButton icon={<Save size={12} aria-hidden="true" className="text-[#5b9cff]" />} label={t('Back up EEPROM')} disabled={busy || !printer || !modelEntry} onClick={() => { void runTool('eeprom-backup'); }} tool="eeprom-backup" hint={t('Reads the EEPROM counters and saves a JSON backup you can restore later')} />
                  <ToolButton icon={<Upload size={12} aria-hidden="true" className="text-[#5b9cff]" />} label={t('Restore backup')} disabled={busy || !printer || !modelEntry || isReadOnlyModel(modelEntry)} onClick={() => restoreInputRef.current?.click()} tool="eeprom-restore" hint={t('Writes a previously saved backup back to the EEPROM')} />
                  <ToolButton icon={<BarChart3 size={12} aria-hidden="true" className="text-[#5b9cff]" />} label={t('Read statistics')} disabled={busy || !printer || !modelEntry} onClick={() => { void runStats(); }} tool="stats" hint={t('Page, cleaning and usage counters from the EEPROM')} />
                </div>
                <input ref={restoreInputRef} type="file" accept=".json,application/json" hidden onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void onRestoreFile(file); }} />
                {stats && stats.length > 0 && (
                  <div className="mt-1.5 rounded border border-border bg-panel2 px-2 py-1.5 text-[10px]" role="status">
                    <div className="field-label mb-1!">{t('Statistics')}</div>
                    {stats.map((s, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span className="truncate text-muted">{t(s.name)}{s.detail ? ` · ${s.detail}` : ''}</span>
                        <span className="shrink-0 font-mono tabular-nums">{s.text ?? (s.value === null ? '—' : s.value.toLocaleString())}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <div className="field-label mb-1 flex items-center gap-1"><FlaskConical size={11} aria-hidden="true" />{t('Print head')}</div>
                <div className="grid grid-cols-2 gap-1">
                  <ToolButton icon={<FlaskConical size={12} aria-hidden="true" className="text-success" />} label={t('Head cleaning')} disabled={busy || !printer} onClick={() => { void runTool('head-clean'); }} tool="head-clean" hint={t('Cleaning cycle through the D4 transport (new-generation models)')} />
                  <ToolButton icon={<ListChecks size={12} aria-hidden="true" className="text-success" />} label={t('Nozzle check')} disabled={busy || !printer} onClick={() => { void runTool('nozzle-check'); }} tool="nozzle-check" hint={t('Prints the diagnostic grid so clogged nozzles show up')} />
                </div>
                {modelEntry && (
                  <EpsonCleanTools printer={printer} model={modelEntry} transport={toolTransport} host={host.trim() || undefined} log={logFn} disabled={busy} onBusy={setBusy} />
                )}
                <button type="button" className="btn mt-1.5 flex items-center gap-1 text-[10px]!" onClick={() => { void runTool('raw-workbench'); }}>
                  <ExternalLink size={10} aria-hidden="true" />{t('Open the Epson maintenance workbench for raw commands')}
                </button>
                {virtual && (
                  <button type="button" className="btn mt-1.5 flex items-center gap-1 text-[10px]!" onClick={() => { getVirtualPrinter(printer).powerCycle(); push('info', t('Power cycled — a temporary reset is undone.')); void poll(true); }} disabled={busy}>
                    <Power size={10} aria-hidden="true" />{t('Power cycle the virtual printer')}
                  </button>
                )}
              </section>
            </div>
          )}

          {/* ---------------- DEBUG ---------------- */}
          {tab === 'debug' && (
            <div role="tabpanel" aria-labelledby="printer-status-tab-debug" data-printer-pane="debug" className="space-y-3">
              <section>
                <div className="field-label mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1"><Bug size={11} aria-hidden="true" />{t('Print environment')}</span>
                  <button type="button" className="btn flex items-center gap-1 text-[10px]!" onClick={exportReport} disabled={!snapshot}>
                    <Download size={10} aria-hidden="true" />{t('Export diagnostics report')}
                  </button>
                </div>
                <div className="rounded border border-border bg-panel2 px-2 py-1.5 text-[10px] grid grid-cols-2 gap-x-4 gap-y-0.5" data-printer-env>
                  {envRows().map(r => <Row key={r.id} k={t(r.label)} v={r.value} />)}
                </div>
              </section>

              <section>
                <div className="field-label mb-1 flex items-center justify-between">
                  <span>{t('Print self-test')}</span>
                  <button type="button" className="btn flex items-center gap-1 text-[10px]!" onClick={() => { void runSelfTest(); }} disabled={busy || !printer} data-printer-selftest>
                    <Play size={10} aria-hidden="true" />{busy ? t('Running…') : t('Run self-test')}
                  </button>
                </div>
                {selfTest ? (
                  <ol className="space-y-0.5" data-printer-selftest-steps>
                    {selfTest.map((s, i) => (
                      <li key={i} className="flex items-start gap-1.5 text-[10px]" data-step-status={s.status}>
                        {s.status === 'pass' ? <CheckCircle2 size={11} aria-hidden="true" className="mt-px shrink-0 text-success" /> : s.status === 'fail' ? <XCircle size={11} aria-hidden="true" className="mt-px shrink-0 text-danger" /> : <Info size={11} aria-hidden="true" className="mt-px shrink-0 text-muted" />}
                        <span className="shrink-0 font-medium">{t(s.label)}</span>
                        {s.ms !== undefined && <span className="shrink-0 text-muted tabular-nums">{s.ms} ms</span>}
                        <span className={`min-w-0 break-words ${s.status === 'fail' ? 'text-danger' : 'text-ink/80'}`}>{s.detail}</span>
                      </li>
                    ))}
                  </ol>
                ) : <div className="text-[10px] text-muted">{t('Checks the runtime, transport, queue flags, bidirectional support, the network address and status, the raw channel, the status query and the driver’s trays.')}</div>}
              </section>

              <section>
                <div className="field-label mb-1">{t('Test pages')}</div>
                <div className="text-[10px] text-muted mb-1">{t('Sent through the same print pipeline as the Print dialog — print at 100% / Actual size.')}</div>
                <div className="grid grid-cols-5 gap-1">
                  {TEST_PAGE_KINDS.map(k => (
                    <button key={k.id} type="button" className="btn flex-col! items-center justify-center! py-1.5! h-auto! text-center" onClick={() => printTestPage(k.id)} title={t(k.hint)} data-test-page={k.id}>
                      <span className="text-[10px] font-medium">{t(k.label)}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section>
                <div className="field-label mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1"><Printer size={11} aria-hidden="true" />{t('Windows queue')}</span>
                  <span className="flex gap-1">
                    {queueNeedsResume && <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => { void runTool('resume-queue'); }} disabled={busy}>{t('Resume / take online')}</button>}
                    <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => { void refreshQueue(); }} disabled={busy}>{t('Refresh')}</button>
                    {jobs.length > 0 && <button type="button" className="btn py-0.5! px-1.5! text-[10px]! text-danger" onClick={() => { void runTool('clear-queue'); }} disabled={busy}>{t('Clear queue')}</button>}
                  </span>
                </div>
                {!native && !virtual && <div className="text-[10px] text-muted">{t('Queue jobs need the Windows desktop app.')}</div>}
                {spoolerView && (
                  <div className="mb-1.5 text-[10px]">
                    <span className="text-muted">{t('Flags')}:</span>{' '}
                    {describeSpoolerBits(spoolerView.status, spoolerView.attributes).map(n => t(n)).join(' · ') || <span className="text-success">{t('none — queue ready')}</span>}
                    <span className="ml-2 font-mono text-[9px] text-muted">0x{(spoolerView.status >>> 0).toString(16).padStart(8, '0')} · 0x{(spoolerView.attributes >>> 0).toString(16).padStart(8, '0')}</span>
                  </div>
                )}
                {jobs.length === 0 ? (
                  <div className="text-[10px] text-muted" data-printer-jobs="empty">{spoolerView || virtual ? t('Queue empty') : t('Refresh to read the queue.')}</div>
                ) : (
                  <ul className="divide-y divide-border rounded border border-border" data-printer-jobs={jobs.length}>
                    {jobs.map(j => (
                      <li key={j.id} className="flex items-center gap-2 px-2 py-1 text-[10px]">
                        <span className="font-mono text-muted">#{j.id}</span>
                        <span className="min-w-0 flex-1 truncate">{j.document || t('untitled')}</span>
                        <span className="shrink-0 text-muted tabular-nums">{j.pagesPrinted}/{j.totalPages}</span>
                        <span className="shrink-0 text-muted">{describeJobBits(j.status).map(n => t(n)).join(', ') || t('Waiting')}</span>
                        <span className="shrink-0 text-muted tabular-nums">{j.submittedMs > 0 ? fmtAge(j.submittedMs) : ''}</span>
                        <button type="button" className="btn py-0! px-1! text-[9px]! text-danger shrink-0" aria-label={t('Cancel job')} onClick={() => { void cancelSpoolerJob(printer, j.id).then(() => refreshQueue()); }}>
                          <X size={10} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section>
                <div className="field-label mb-1 flex items-center justify-between">
                  <span className="flex items-center gap-1"><Send size={11} aria-hidden="true" />{t('Raw command console')}</span>
                  <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={() => setEntries([])} title={t('Clear console')}><Trash2 size={11} aria-hidden="true" /></button>
                </div>
                <div className="flex items-center gap-1.5">
                  <select className="input w-44" defaultValue="" onChange={e => { const tpl = EPSON_TEMPLATES.find(x => x.id === e.target.value); if (tpl) setCustomHex(tpl.hex); }} aria-label={t('Command templates')}>
                    <option value="">{t('Command templates')}…</option>
                    {EPSON_TEMPLATES.filter(x => x.hex).map(tpl => <option key={tpl.id} value={tpl.id}>{t(tpl.label)}</option>)}
                  </select>
                  <input type="text" className="input font-mono flex-1" value={customHex} onChange={e => setCustomHex(e.target.value)} placeholder="1b 28 …" aria-label={t('Hex command')} spellCheck={false} />
                  <button type="button" className="btn flex items-center gap-1 shrink-0" onClick={() => { void sendCustom(); }} disabled={busy || !printer || !customHex.trim()}><Send size={12} aria-hidden="true" />{t('Send')}</button>
                </div>
                <div ref={logRef} className="mt-1.5 h-40 overflow-y-auto rounded border border-border bg-panel px-2 py-1 font-mono text-[10px] leading-relaxed" role="log" aria-label={t('Console')} aria-live="polite" data-printer-console>
                  {entries.length === 0 ? <div className="text-muted">{t('No traffic yet.')}</div> : entries.map(e => (
                    <div key={e.id} className="flex gap-1.5">
                      <span className="text-muted/70 tabular-nums shrink-0">{new Date(e.ts).toLocaleTimeString([], { hour12: false })}</span>
                      <span className={`shrink-0 font-semibold ${e.dir === 'tx' ? 'text-[#5b9cff]' : e.dir === 'rx' ? 'text-success' : e.dir === 'err' ? 'text-danger' : 'text-muted'}`}>{e.dir.toUpperCase()}</span>
                      <span className={`break-all ${e.dir === 'err' ? 'text-danger' : 'text-ink/90'}`}>{e.text}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Local building blocks
 */

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-2 min-w-0">
      <span className="w-28 shrink-0 text-muted">{k}</span>
      <span className={`min-w-0 truncate ${mono ? 'font-mono' : ''}`} title={v}>{v}</span>
    </div>
  );
}

function ToolButton({ icon, label, hint, disabled, onClick, tool, danger }: { icon: ReactNode; label: string; hint?: string; disabled?: boolean; onClick: () => void; tool: string; danger?: boolean }) {
  return (
    <button
      type="button" className={`btn justify-start! flex items-center gap-1.5 text-left ${danger ? 'border-danger/40! hover:border-danger!' : ''}`}
      disabled={disabled} onClick={onClick} title={hint} data-printer-tool={tool}
    >
      {icon}<span className="truncate">{label}</span>
    </button>
  );
}

function EntryCard({ entry, compact }: { entry: ErrorCodeEntry; compact?: boolean }) {
  const t = useT();
  return (
    <article className={`rounded border px-2 py-1.5 ${entry.severity === 'error' ? 'border-danger/40 bg-danger/5' : entry.severity === 'warning' ? 'border-warn/40 bg-warn/5' : 'border-border bg-panel2'}`} data-entry-id={entry.id}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={`font-mono text-[10px] font-semibold ${SEVERITY_CLASS[entry.severity]}`}>{t(entry.code)}</span>
        <span className="text-xs font-medium text-ink">{t(entry.title)}</span>
        <span className="ml-auto flex items-center gap-1 text-[9px] text-muted">
          <span className="rounded bg-panel px-1 py-px">{t(FAMILY_LABEL[entry.family])}</span>
          <span className="rounded bg-panel px-1 py-px">{t(SOURCE_LABEL[entry.source])}</span>
        </span>
      </div>
      {!compact && <p className="mt-0.5 text-[10px] text-ink/80 leading-relaxed">{t(entry.cause)}</p>}
      {!compact && (
        <ol className="mt-1 space-y-0.5 pl-3 text-[10px] text-ink/85 list-decimal">
          {entry.fixes.map(f => <li key={f}>{t(f)}</li>)}
        </ol>
      )}
      {!compact && entry.tools?.length ? (
        <div className="mt-1.5 text-[10px] text-muted">{t('Built-in tools')}: {entry.tools.map(tool => t(TOOL_LABEL[tool])).join(' · ')}</div>
      ) : null}
    </article>
  );
}

function fmtAge(ms: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  return `${Math.round(sec / 3600)} h`;
}
