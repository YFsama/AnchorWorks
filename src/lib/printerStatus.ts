/**
 * Printer status monitor — the shared state behind the Printer status
 * dialog and the status-bar chip (the plotter side's plotterJobMonitor, for
 * printers).
 *
 * Two tiers of polling, because they cost differently:
 *
 *  - Spooler tier (cheap, zero printer traffic): `printers_list` (printers.rs,
 *    any platform) gives every queue's coarse word; `printer_spooler_status`
 *    (printer_status.rs, Windows) one queue's raw status / attribute bits
 *    and `printer_spooler_jobs` its queue. The status-bar chip runs this
 *    every 15 s while the page is visible — it never sends a job.
 *  - Protocol tier (a RAW spooler job per query on Windows, or a UDP frame
 *    over SNMP): the ST2 status block — ink, errors, warnings, maintenance
 *    box, serial, page counters — plus, on request, the EEPROM waste read.
 *    Only the dialog runs it, on Refresh or on its auto-refresh timer while
 *    it is open.
 *
 * Both tiers end in `diagnose()` (printerErrors.ts). The `PrinterSnapshot`
 * they produce is what the chip, the dialog and the diagnostics report read,
 * so all three always tell the same story, dialog open or closed. The last
 * protocol snapshot is cached in localStorage so the chip has ink bars to
 * show on a cold start (with its age on display).
 *
 * The virtual printer (printerSimulator.ts) answers both tiers from its
 * simulator, so the whole flow runs in every shell.
 */

import { callNative, isElectron, isTauri } from './runtime';
import { fetchSystemPrinters, type SystemPrinter } from './systemPrinters';
import { EPSON_MODELS } from './epsonModels';
import {
  buildD4Command, buildD4SessionSteps, buildDeviceIdQuery, buildVersionQuery, epsonCtrlBytes,
  epsonReadWaste, epsonScript, epsonSnmpCtrl, epsonTransact, extractD4CtrlPayloads, guessEpsonModel,
  hostFromPortName, parseDeviceIdReply, parseFirmwareReply, parseHex, parseSt2Status, toHex,
  type EpsonTransport, type St2InkEntry, type St2MaintenanceBox, type St2Status,
} from './epsonMaint';
import { diagnose, windowsErrorNumber, type Issue, type PrinterHealth } from './printerErrors';
import {
  VIRTUAL_PRINTERS, VIRTUAL_PRINTER_MODEL, VIRTUAL_PRINTER_NAME, getVirtualPrinter, isVirtualPrinter, virtualPrinterRow, virtualPrinterRows,
} from './printerSimulator';

export type ShellKind = 'tauri' | 'electron' | 'web';

export function shellKind(): ShellKind {
  if (isTauri()) return 'tauri';
  if (isElectron()) return 'electron';
  return 'web';
}

/* ------------------------------------------------------------------ *
 * Shapes mirrored from printer_status.rs (camelCase)
 */

export interface SpoolerPrinterStatus {
  name: string;
  port: string;
  driver: string;
  status: number;
  attributes: number;
  jobCount: number;
  averagePpm: number;
}

export interface SpoolerJob {
  id: number;
  document: string;
  user: string;
  machine: string;
  dataType: string;
  status: number;
  statusText: string;
  position: number;
  totalPages: number;
  pagesPrinted: number;
  submittedMs: number;
}

/** `spooler.status` bits + `spooler.attributes` bits is all diagnose() needs. */
export interface SpoolerBits {
  status: number;
  attributes: number;
}

export interface WasteReadingUI {
  label: string;
  percent: number | null;
}

export interface PrinterSnapshot {
  /** When this snapshot was taken (ms). */
  at: number;
  /** Queue name, or VIRTUAL_PRINTER_ID. */
  printer: string;
  /** Display name of the queue (the virtual printer's simulated queue name). */
  printerLabel: string;
  port: string;
  driver: string;
  isEpson: boolean;
  virtual: boolean;
  transport: EpsonTransport;
  /** Coarse spooler word from the queue list (idle / offline / paper-jam …). */
  coarse: string | null;
  spooler: SpoolerBits | null;
  jobs: SpoolerJob[] | null;
  st2: St2Status | null;
  /** IEEE-1284 identity string (di / @EJL ID). */
  identity: string;
  firmware: string;
  /** Database model (selected or guessed) — keys the EEPROM tools. */
  model: string;
  serial: string;
  waste: WasteReadingUI[] | null;
  ink: St2InkEntry[];
  maintenanceBoxes: St2MaintenanceBox[];
  health: PrinterHealth;
  issues: Issue[];
  /** A protocol query ran while taking this snapshot. */
  queried: boolean;
  gotReply: boolean;
  /** Last error text from a query or spooler call. */
  error: string | null;
  /** True when the queue list came back empty (nothing installed). */
  noPrinters: boolean;
}

export type StatusLogFn = (dir: 'tx' | 'rx' | 'info' | 'err', text: string) => void;

export interface PollOptions {
  printer: string;
  transport: EpsonTransport;
  host?: string;
  /** Database model for the EEPROM waste read (required by `readWaste`). */
  model?: string;
  /** Include the EEPROM waste-counter read — many frames, noticeably slower. */
  readWaste?: boolean;
  /** Query the protocol tier at all (false = spooler tier only). */
  queryProtocol?: boolean;
  /** Refresh the job list (false = keep whatever the queue had). */
  queryJobs?: boolean;
  /** Shell override for tests; defaults to the running one. */
  shell?: ShellKind;
  log?: StatusLogFn;
  now?: number;
}

/* ------------------------------------------------------------------ *
 * Printer list — the virtual printer first, then the OS queues.
 */

export interface StatusPrinterList {
  printers: SystemPrinter[];
  /** '' when the list is trustworthy. */
  error: string;
}

export async function listStatusPrinters(): Promise<StatusPrinterList> {
  const list = await fetchSystemPrinters();
  return { printers: [...virtualPrinterRows(), ...list.printers], error: list.error };
}

/* ------------------------------------------------------------------ *
 * Spooler tier
 */

async function spoolerBits(printer: string): Promise<{ bits: SpoolerBits | null; error: string | null }> {
  if (!isTauri()) return { bits: null, error: null };
  try {
    const s = await callNative<SpoolerPrinterStatus | null>('printer_spooler_status', { printer }, async () => null);
    return s ? { bits: { status: s.status, attributes: s.attributes }, error: null } : { bits: null, error: null };
  } catch (e) {
    return { bits: null, error: e instanceof Error ? e.message : String(e) };
  }
}

async function spoolerJobs(printer: string): Promise<{ jobs: SpoolerJob[] | null; error: string | null }> {
  if (!isTauri()) return { jobs: null, error: null };
  try {
    const jobs = await callNative<SpoolerJob[] | null>('printer_spooler_jobs', { printer }, async () => null);
    return { jobs: Array.isArray(jobs) ? jobs : [], error: null };
  } catch (e) {
    return { jobs: null, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Cancel one queued job (Windows: SetJob + JOB_CONTROL_DELETE). */
export async function cancelSpoolerJob(printer: string, jobId: number): Promise<void> {
  if (isVirtualPrinter(printer)) {
    getVirtualPrinter(printer).cancelJob(jobId);
    return;
  }
  await callNative<void>('printer_spooler_cancel_job', { printer, jobId }, async () => {
    throw new Error('Queue jobs need the Windows desktop app.');
  });
}

/** Delete every queued job. */
export async function clearSpoolerJobs(printer: string): Promise<{ cancelled: number; failed: number }> {
  if (isVirtualPrinter(printer)) return getVirtualPrinter(printer).clearJobs();
  return callNative<{ cancelled: number; failed: number }>('printer_spooler_clear_jobs', { printer }, async () => {
    throw new Error('Queue jobs need the Windows desktop app.');
  });
}

/** The "resume-queue" fix: resume a paused queue and/or take it back online. */
export async function configureSpoolerQueue(printer: string, opts: { paused?: boolean; workOffline?: boolean }): Promise<void> {
  if (isVirtualPrinter(printer)) {
    getVirtualPrinter(printer).configureQueue(opts);
    return;
  }
  await callNative<void>('printer_spooler_configure', { printer, paused: opts.paused ?? null, workOffline: opts.workOffline ?? null }, async () => {
    throw new Error('Queue settings need the Windows desktop app.');
  });
}

/* ------------------------------------------------------------------ *
 * Protocol tier
 */

async function ctrl(
  printer: string, frames: number[][], transport: EpsonTransport, readMs: number, host: string | undefined, log?: StatusLogFn,
): Promise<Uint8Array> {
  const hexOf = (b: number[]) => toHex(Uint8Array.from(b));
  log?.('tx', `${frames.map(f => hexOf(f)).join(' ')} (${transport})`);
  let reply: Uint8Array;
  if (transport === 'virtual' || isVirtualPrinter(printer)) {
    const flat = new Uint8Array(frames.flat());
    reply = getVirtualPrinter(printer).write(flat);
  } else if (transport === 'snmp') {
    if (!host) throw new Error('SNMP transport needs a printer IP address.');
    const out: number[] = [];
    for (const f of frames) out.push(...await epsonSnmpCtrl(host, f, Math.max(readMs, 1200)));
    reply = new Uint8Array(out);
  } else if (transport === 'd4') {
    const replies = await epsonScript(printer, buildD4SessionSteps(frames, readMs));
    reply = new Uint8Array(extractD4CtrlPayloads(replies));
  } else {
    // Bare escputil mode: each frame behind its own D4 entry, one RAW job.
    const hex = frames.map(f => buildD4Command(String.fromCharCode(f[0]!, f[1]!), ...f.slice(4))).join('');
    reply = await epsonTransact(printer, hex, Math.max(readMs, 1200));
  }
  if (reply.length > 0) log?.('rx', `${reply.length} B`);
  return reply;
}

/* ------------------------------------------------------------------ *
 * One poll → one snapshot
 */

function emptySnapshot(printer: string, transport: EpsonTransport, now: number): PrinterSnapshot {
  return {
    at: now, printer, printerLabel: printer, port: '', driver: '', isEpson: false, virtual: isVirtualPrinter(printer),
    transport, coarse: null, spooler: null, jobs: null, st2: null, identity: '', firmware: '', model: '', serial: '',
    waste: null, ink: [], maintenanceBoxes: [], health: 'unknown', issues: [], queried: false, gotReply: false,
    error: null, noPrinters: false,
  };
}

/**
 * Poll the selected printer. Spooler tier always; protocol tier when
 * `queryProtocol` (default) — the ST2 block first, the identity / firmware
 * queries only when ST2 stayed silent, the EEPROM waste read when asked.
 * Never throws: failures land in `snapshot.error` and become issues.
 */
export async function pollPrinterStatus(opts: PollOptions): Promise<PrinterSnapshot> {
  const now = opts.now ?? Date.now();
  const { printer, transport, log } = opts;
  const snap = emptySnapshot(printer, transport, now);
  const virtual = isVirtualPrinter(printer);

  // --- Queue list row (name, port, driver, Epson flag, coarse word) -------
  if (virtual) {
    const sim = getVirtualPrinter(printer);
    const row = virtualPrinterRow(printer);
    snap.printerLabel = row.driver.replace(' (virtual)', '');
    snap.port = row.port;
    snap.driver = row.driver;
    snap.isEpson = true;
    snap.coarse = row.status;
    const sp = sim.spoolerStatus();
    snap.spooler = { status: sp.status, attributes: sp.attributes };
    snap.jobs = sim.listJobs();
    if (!opts.host) {
      // The model the simulator emulates is known exactly.
      snap.model = VIRTUAL_PRINTER_MODEL;
    }
  } else if (isTauri()) {
    const list = await listStatusPrinters();
    if (list.error) snap.error = list.error;
    const row = list.printers.find(p => p.name === printer) ?? null;
    snap.noPrinters = list.printers.every(p => isVirtualPrinter(p.name));
    if (row) {
      snap.printerLabel = row.name;
      snap.port = row.port;
      snap.driver = row.driver;
      snap.isEpson = row.isEpson;
      snap.coarse = row.status;
    }
    const bits = await spoolerBits(printer);
    snap.spooler = bits.bits;
    if (bits.error) snap.error = bits.error;
    if (opts.queryJobs !== false) {
      const jobs = await spoolerJobs(printer);
      snap.jobs = jobs.jobs;
      if (jobs.error && !snap.error) snap.error = jobs.error;
    }
  } else {
    snap.error = null;
  }

  // --- Protocol tier -----------------------------------------------------
  if (opts.queryProtocol !== false) {
    const host = opts.host?.trim() || (snap.port ? hostFromPortName(snap.port) ?? undefined : undefined);
    snap.queried = true;
    let reply: Uint8Array;
    try {
      reply = await ctrl(printer, [epsonCtrlBytes('st', 1)], transport, 1500, host, log);
      const st2 = parseSt2Status(reply);
      if (st2) {
        snap.st2 = st2;
        snap.ink = st2.ink;
        snap.maintenanceBoxes = st2.maintenanceBoxes;
        snap.serial = st2.serial ?? st2.serialInfo ?? '';
      } else if (reply.length > 0) {
        log?.('info', `ST2 not recognised in reply: ${toHex(reply.slice(0, 24))}`);
      }
      // Identity and firmware only when ST2 stayed silent — one RAW job fewer.
      if (!st2) {
        const id = await ctrl(printer, [buildDeviceIdQuery()], transport, 1200, host, log);
        const idText = parseDeviceIdReply(id) ?? '';
        if (idText) snap.identity = idText;
        const fw = await ctrl(printer, [buildVersionQuery()], transport, 1000, host, log);
        snap.firmware = parseFirmwareReply(fw)?.code ?? '';
        snap.gotReply = id.length > 0 || fw.length > 0;
      } else {
        snap.gotReply = true;
      }
    } catch (e) {
      snap.error = snap.error ?? (e instanceof Error ? e.message : String(e));
      log?.('err', snap.error!);
    }

    if (virtual) {
      const sim = getVirtualPrinter(printer);
      snap.identity = sim.state.deviceId;
      snap.firmware = sim.state.firmware;
      snap.serial = snap.serial || sim.state.serial;
      snap.gotReply = sim.state.online;
      snap.queried = true;
    }

    if (!snap.model) snap.model = guessEpsonModel(snap.printerLabel, snap.identity) ?? '';

    if (opts.readWaste && snap.model && EPSON_MODELS[snap.model]) {
      try {
        if (virtual) {
          snap.waste = getVirtualPrinter(printer).wasteReadings();
        } else {
          const result = await epsonReadWaste(printer, EPSON_MODELS[snap.model]!, { log, transport, host });
          snap.waste = result.readings;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log?.('err', msg);
        snap.error = snap.error ?? msg;
      }
    }
  }

  const d = diagnose({
    st2: snap.st2, spooler: snap.spooler, jobs: snap.jobs, waste: snap.waste,
    printer: { name: snap.printerLabel, isEpson: snap.isEpson }, shell: opts.shell ?? shellKind(), virtual: snap.virtual,
    queried: snap.queried, gotReply: snap.gotReply, error: snap.error, noPrinters: snap.noPrinters, now,
  });
  snap.issues = d.issues;
  snap.health = d.health;
  return snap;
}

/** Re-diagnose an existing snapshot with fresh spooler bits — the chip's
 *  cheap poll merges into the last protocol snapshot this way. */
export function mergeSpoolerIntoSnapshot(
  prev: PrinterSnapshot, update: { coarse?: string | null; spooler?: SpoolerBits | null; jobs?: SpoolerJob[] | null; error?: string | null }, now = Date.now(),
  shell: ShellKind = shellKind(),
): PrinterSnapshot {
  const next: PrinterSnapshot = {
    ...prev, at: now,
    coarse: update.coarse !== undefined ? update.coarse : prev.coarse,
    spooler: update.spooler !== undefined ? update.spooler : prev.spooler,
    jobs: update.jobs !== undefined ? update.jobs : prev.jobs,
    error: update.error !== undefined ? update.error : prev.error,
  };
  const d = diagnose({
    st2: next.st2, spooler: next.spooler, jobs: next.jobs, waste: next.waste,
    printer: { name: next.printerLabel, isEpson: next.isEpson }, shell, virtual: next.virtual,
    queried: next.queried, gotReply: next.gotReply, error: next.error, noPrinters: next.noPrinters, now,
  });
  next.issues = d.issues;
  next.health = d.health;
  return next;
}

/** Spooler-tier refresh for one printer (no protocol query, no job sent).
 *  `list` saves a queue enumeration when the caller polls several queues. */
export async function pollSpoolerTier(printer: string, now = Date.now(), list?: StatusPrinterList): Promise<PrinterSnapshot> {
  const virtual = isVirtualPrinter(printer);
  // A cold start has no reading yet: the cached copy of the last dialog
  // session is the base, so its ink and protocol-derived issues carry on.
  const cached = snapshots.has(printer) ? null : loadCachedSnapshot(printer);
  const prev = snapshots.get(printer) ?? (cached ? cachedBase(cached, now) : null);
  const base = { ...(prev && prev.printer === printer ? prev : emptySnapshot(printer, virtual ? 'virtual' : 'bare', now)) };
  // A cold start has no list row yet: the emulator is an Epson by definition,
  // a real queue is judged by its name until the next full poll confirms it —
  // otherwise the spooler tier would file every Epson under "Epson only".
  if (!base.isEpson) {
    if (virtual) { base.isEpson = true; base.printerLabel = VIRTUAL_PRINTER_NAME; }
    else if (/epson/i.test(printer)) base.isEpson = true;
  }
  if (virtual) {
    const sim = getVirtualPrinter(printer);
    const sp = sim.spoolerStatus();
    return mergeSpoolerIntoSnapshot(base, { coarse: sim.coarseStatus(), spooler: { status: sp.status, attributes: sp.attributes }, jobs: sim.listJobs() }, now);
  }
  if (!isTauri()) return mergeSpoolerIntoSnapshot(base, {}, now);
  const rows = list ?? await listStatusPrinters();
  const row = rows.printers.find(p => p.name === printer) ?? null;
  const bits = await spoolerBits(printer);
  const jobs = await spoolerJobs(printer);
  return mergeSpoolerIntoSnapshot(
    base,
    {
      coarse: row?.status ?? 'unknown', spooler: bits.bits, jobs: jobs.jobs,
      error: bits.error ?? jobs.error ?? rows.error ?? null,
    },
    now,
  );
}

/** Raw Windows status bits of one queue — the Print debug "Windows view" card. */
export async function readSpoolerStatus(printer: string): Promise<SpoolerPrinterStatus | null> {
  if (isVirtualPrinter(printer)) return getVirtualPrinter(printer).spoolerStatus();
  if (!isTauri()) return null;
  return callNative<SpoolerPrinterStatus | null>('printer_spooler_status', { printer }, async () => null);
}

export async function readSpoolerJobs(printer: string): Promise<SpoolerJob[]> {
  if (isVirtualPrinter(printer)) return getVirtualPrinter(printer).listJobs();
  const r = await spoolerJobs(printer);
  return r.jobs ?? [];
}

/* ------------------------------------------------------------------ *
 * Shared snapshot + subscriptions
 */

type Listener = (s: PrinterSnapshot | null) => void;
type MapListener = (s: PrinterSnapshot) => void;
const listeners = new Set<Listener>();
const mapListeners = new Set<MapListener>();
let current: PrinterSnapshot | null = null;
/** Every printer's last reading — the picker strip and the chip's overview read the ones that are not selected. */
const snapshots = new Map<string, PrinterSnapshot>();

/** The selected printer's snapshot, or one printer's by name. */
export function getPrinterSnapshot(printer?: string): PrinterSnapshot | null {
  if (printer === undefined) return current;
  return snapshots.get(printer) ?? null;
}

/** Every printer read so far (most recent last). */
export function listPrinterSnapshots(): PrinterSnapshot[] {
  return [...snapshots.values()];
}

/** Publish the selected printer's reading (null clears everything). The
 *  selected printer is remembered as the pick, so a cold start (chip and
 *  dialog) opens on it rather than on whatever the list happens to start with. */
export function setPrinterSnapshot(s: PrinterSnapshot | null): void {
  current = s;
  if (s) {
    rememberPrinterSnapshot(s);
    if (loadPrinterStatusPrefs().printer !== s.printer) savePrinterStatusPrefs({ printer: s.printer });
  } else snapshots.clear();
  listeners.forEach(l => l(s));
}

/** Keep a printer's reading without making it the selected one — the chip's
 *  round-robin over the other queues, the dialog's picker strip. */
export function rememberPrinterSnapshot(s: PrinterSnapshot): void {
  snapshots.delete(s.printer);
  snapshots.set(s.printer, s);
  saveCachedSnapshot(s);
  mapListeners.forEach(l => l(s));
}

/** The selected printer changed (null = none). */
export function subscribePrinterSnapshot(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Any printer's reading arrived or changed. */
export function subscribePrinterSnapshots(fn: MapListener): () => void {
  mapListeners.add(fn);
  return () => { mapListeners.delete(fn); };
}

/** The tab the dialog should open on next (set by the chip's "Fix…" links). */
export type PrinterStatusTab = 'status' | 'errors' | 'tools' | 'debug';
let pendingTab: PrinterStatusTab | null = null;

export function requestPrinterStatusTab(tab: PrinterStatusTab): void {
  pendingTab = tab;
}

export function consumePendingPrinterStatusTab(): PrinterStatusTab | null {
  const t = pendingTab;
  pendingTab = null;
  return t;
}

/* ------------------------------------------------------------------ *
 * Persistence
 */

export interface PrinterStatusPrefs {
  printer: string;
  transport: EpsonTransport;
  host?: string;
  model?: string;
  /** Auto-refresh interval of the dialog in ms; 0 = off. */
  autoRefreshMs: number;
  /** Read the EEPROM waste counters on every protocol poll. */
  readWaste: boolean;
}

const PREFS_KEY = 'vector.printer.status.prefs';
const CACHE_KEY = 'vector.printer.status.last';
const AUTO_REFRESH_CHOICES = [0, 15_000, 30_000, 60_000] as const;

export { AUTO_REFRESH_CHOICES };

export function loadPrinterStatusPrefs(): Partial<PrinterStatusPrefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as Partial<PrinterStatusPrefs>) : {};
  } catch {
    return {};
  }
}

export function savePrinterStatusPrefs(prefs: Partial<PrinterStatusPrefs>): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrinterStatusPrefs(), ...prefs }));
  } catch { /* storage unavailable — prefs are a convenience */ }
}

/** Compact, storage-safe copy of a snapshot for the chip's cold start: what
 *  the chip draws, plus the protocol tier a spooler-only refresh needs to
 *  re-derive the issues it caused (ink-low, waste pad, maintenance box). */
export interface CachedPrinterSnapshot {
  at: number;
  printer: string;
  printerLabel: string;
  virtual: boolean;
  isEpson: boolean;
  health: PrinterHealth;
  ink: Array<{ cartridge: string; color: string; level: number }>;
  issues: Array<{ id: string; severity: 'error' | 'warning' | 'info'; code: string; title: string; detail?: string }>;
  st2: St2Status | null;
  waste: WasteReadingUI[] | null;
  model: string;
  serial: string;
}

export function toCachedSnapshot(s: PrinterSnapshot): CachedPrinterSnapshot {
  return {
    at: s.at, printer: s.printer, printerLabel: s.printerLabel, virtual: s.virtual, isEpson: s.isEpson, health: s.health,
    ink: s.ink.map(i => ({ cartridge: i.cartridge, color: i.color, level: i.level })),
    issues: s.issues.slice(0, 8).map(i => ({ id: i.id, severity: i.severity, code: i.code, title: i.title, detail: i.detail })),
    st2: s.st2, waste: s.waste, model: s.model, serial: s.serial,
  };
}

/** A snapshot rebuilt from a cached copy — the base for the first spooler
 *  tick after a cold start, so the ink bars and the protocol-derived
 *  warnings survive it (the merge re-diagnoses from the stored block).
 *  Entries written by older versions carry less; every field is optional. */
function cachedBase(c: CachedPrinterSnapshot, now: number): PrinterSnapshot {
  const s = emptySnapshot(c.printer, c.virtual ? 'virtual' : 'bare', now);
  s.printerLabel = c.printerLabel;
  s.isEpson = c.isEpson === true;
  s.health = c.health;
  s.ink = c.ink.map(i => ({ ...i }));
  s.st2 = c.st2 ?? null;
  s.maintenanceBoxes = s.st2?.maintenanceBoxes ?? [];
  s.waste = c.waste ?? null;
  s.model = c.model ?? '';
  s.serial = c.serial ?? '';
  s.queried = s.st2 !== null;
  s.gotReply = s.st2 !== null;
  return s;
}

/** The last cached reading of one printer (null when it was never read). */
export function loadCachedSnapshot(printer: string): CachedPrinterSnapshot | null {
  return loadCachedSnapshots().get(printer) ?? null;
}

export function loadCachedSnapshots(): Map<string, CachedPrinterSnapshot> {
  const out = new Map<string, CachedPrinterSnapshot>();
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const data = raw ? (JSON.parse(raw) as Record<string, CachedPrinterSnapshot>) : null;
    if (!data || typeof data !== 'object') return out;
    for (const [printer, snap] of Object.entries(data)) {
      if (snap && typeof snap.at === 'number' && typeof snap.printer === 'string') out.set(printer, snap);
    }
  } catch { /* corrupt or unavailable — start cold */ }
  return out;
}

/** The most recently cached reading, whichever printer it came from — the
 *  chip's stand-in selection on a cold start. */
export function latestCachedSnapshot(): CachedPrinterSnapshot | null {
  let best: CachedPrinterSnapshot | null = null;
  for (const c of loadCachedSnapshots().values()) if (!best || c.at > best.at) best = c;
  return best;
}

/** The most recent readings kept across cold starts (one per printer). */
export const CACHE_MAX_PRINTERS = 16;

function saveCachedSnapshot(s: PrinterSnapshot): void {
  try {
    const all = loadCachedSnapshots();
    // Re-inserted last, so two readings in the same millisecond still rank by recency.
    all.delete(s.printer);
    all.set(s.printer, toCachedSnapshot(s));
    const order = [...all.keys()];
    const kept = [...all.values()]
      .sort((a, b) => b.at - a.at || order.indexOf(b.printer) - order.indexOf(a.printer))
      .slice(0, CACHE_MAX_PRINTERS);
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(kept.map(c => [c.printer, c]))));
  } catch { /* quota or private mode — the chip just starts cold */ }
}

/* ------------------------------------------------------------------ *
 * Several printers at once — the picker strip and the chip's overview
 */

const HEALTH_RANK: Record<PrinterHealth, number> = { ok: 0, unknown: 1, warn: 2, offline: 3, error: 4 };

/** The verdict for several printers: the worst one wins. Nothing read = ok. */
export function worstHealth(healths: Array<PrinterHealth | null | undefined>): PrinterHealth {
  let worst: PrinterHealth = 'ok';
  for (const h of healths) {
    if (h && HEALTH_RANK[h] > HEALTH_RANK[worst]) worst = h;
  }
  return worst;
}

/** The health a queue's coarse word implies on its own (before any reading). */
export function healthFromCoarse(coarse: string | null | undefined): PrinterHealth {
  switch (coarse) {
    case 'error': case 'paper-jam': case 'paper-out': return 'error';
    case 'offline': return 'offline';
    case 'paused': return 'warn';
    case 'idle': case 'printing': return 'ok';
    default: return 'unknown';
  }
}

export interface PrinterOverviewRow {
  /** Picker id: the queue name, or the virtual printer's id. */
  printer: string;
  /** i18n key for the virtual printers, the queue name otherwise. */
  label: string;
  virtual: boolean;
  isEpson: boolean;
  isDefault: boolean;
  /** Coarse spooler word from the list, or from the last reading. */
  coarse: string | null;
  health: PrinterHealth;
  /** Issues that are not info. */
  alerts: number;
  ink: St2InkEntry[];
  /** Age of the last reading; null when the queue was never read. */
  ageMs: number | null;
}

/** What the overview needs to know about a queue — a full snapshot, or the
 *  compact copy the chip caches (which has no coarse word of its own). */
export type OverviewSource = Pick<PrinterSnapshot, 'health' | 'ink' | 'at'> & {
  coarse?: string | null;
  issues: ReadonlyArray<Pick<Issue, 'severity'>>;
};

/** One line per queue of the list, enriched with whatever was read about it
 *  (the module's snapshots unless a lookup is injected). */
export function buildPrinterOverview(
  list: StatusPrinterList,
  now = Date.now(),
  lookup: (printer: string) => OverviewSource | undefined = (name) => snapshots.get(name),
): PrinterOverviewRow[] {
  return list.printers.map((row) => {
    const s = lookup(row.name);
    const coarse = s?.coarse ?? row.status;
    const health = s?.health ?? healthFromCoarse(coarse);
    return {
      printer: row.name,
      label: VIRTUAL_PRINTERS.find(v => v.id === row.name)?.label ?? row.name,
      virtual: isVirtualPrinter(row.name),
      isEpson: row.isEpson,
      isDefault: row.isDefault,
      coarse,
      health,
      alerts: s ? s.issues.filter(i => i.severity !== 'info').length : health === 'error' || health === 'warn' ? 1 : 0,
      ink: s?.ink ?? [],
      ageMs: s ? Math.max(0, now - s.at) : null,
    };
  });
}

/** How many queues the chip keeps an eye on: spooler words are cheap, but a
 *  print server with hundreds of queues is not the shop case. */
export const MAX_WATCHED_PRINTERS = 32;

/** The spooler tier of every queue (no protocol query, no job sent), in the
 *  order the list gives them. Callers `rememberPrinterSnapshot` each one. */
export async function pollAllSpoolerTier(printers: string[], now = Date.now()): Promise<PrinterSnapshot[]> {
  const list = await listStatusPrinters();
  return Promise.all(printers.slice(0, MAX_WATCHED_PRINTERS).map(name => pollSpoolerTier(name, now, list)));
}

/** Queues that print to a file or an app instead of paper (Microsoft Print
 *  to PDF, XPS, OneNote, fax, `PORTPROMPT:`): fine to print to, but nothing
 *  to monitor, so they are not what the tools open on. */
export function isDocumentPrinter(row: Pick<SystemPrinter, 'name' | 'port' | 'driver'>): boolean {
  return /PORTPROMPT:|PDF|XPS|onenote|fax|document writer/i.test(`${row.port} ${row.driver} ${row.name}`);
}

/** The queue the tools focus when nothing was picked yet — paper queues
 *  before document printers, the Windows default before the rest: the default
 *  paper queue, else the first paper queue, else the default real queue, else
 *  the first real queue, and only on a machine without any printer the
 *  virtual demo one. */
export function defaultFocusPrinter(list: Pick<StatusPrinterList, 'printers'>): string {
  const real = list.printers.filter(p => !isVirtualPrinter(p.name));
  const paper = real.filter(p => !isDocumentPrinter(p));
  return (paper.find(p => p.isDefault) ?? paper[0] ?? real.find(p => p.isDefault) ?? real[0] ?? list.printers[0])?.name ?? '';
}

/** What one round of the chip's polling brings back: the queue list plus a
 *  spooler-tier reading for every queue it watches. */
export interface WatchedPoll {
  list: StatusPrinterList;
  /** The queue the readings make the focus: the selected one, or the default
   *  focus when a trustworthy list no longer has it (the queue was removed). */
  focus: string;
  /** The focus queue first (when there is one), then the list's order. */
  snapshots: PrinterSnapshot[];
}

/** The spooler tier of the selected queue and of every other queue the list
 *  has (bounded by MAX_WATCHED_PRINTERS) — one enumeration for all of them,
 *  which is what the chip runs every tick. A selected queue the list no
 *  longer has is still read, so its own error is reported, but it gives way
 *  to the default focus (`focus`); while the enumeration itself failed the
 *  selection stands, since nothing better is known. */
export async function pollWatchedSpoolerTier(selected: string, now = Date.now()): Promise<WatchedPoll> {
  const list = await listStatusPrinters();
  const known = list.error !== '' || list.printers.some(p => p.name === selected);
  const focus = selected && known ? selected : defaultFocusPrinter(list);
  const names = [focus, selected, ...list.printers.map(p => p.name)]
    .filter((name, i, all) => name && all.indexOf(name) === i)
    .slice(0, MAX_WATCHED_PRINTERS);
  return { list, focus, snapshots: await Promise.all(names.map(name => pollSpoolerTier(name, now, list))) };
}

/* ------------------------------------------------------------------ *
 * Diagnostics report — one plain-text bundle for a bug report or a forum
 * post: environment, printer, the last snapshot's verdict and issues, the
 * queue, and the console lines.
 */

export interface PrinterReportInput {
  snapshot: PrinterSnapshot | null;
  env: Array<[string, string]>;
  spoolerStatus: SpoolerPrinterStatus | null;
  jobs: SpoolerJob[];
  /** Steps of the last print self-test, when one ran. */
  selfTestSteps?: Array<{ label: string; status: 'pass' | 'fail' | 'info'; detail: string; ms?: number }>;
  /** Pre-formatted console lines (most recent last). */
  logLines: string[];
  now?: Date;
}

const hex32 = (v: number | null | undefined): string => (v === null || v === undefined ? '—' : `0x${(v >>> 0).toString(16).padStart(8, '0')}`);

export function buildPrinterStatusReport(input: PrinterReportInput): string {
  const s = input.snapshot;
  const stamp = (input.now ?? new Date()).toISOString();
  const lines: string[] = ['Anchorworks printer status report', '=====================================', `Generated: ${stamp}`, '', 'Environment'];
  for (const [k, v] of input.env) lines.push(`- ${k}: ${v}`);
  lines.push('', 'Printer');
  if (!s) {
    lines.push('- (no snapshot — poll the printer first)');
  } else {
    lines.push(
      `- Queue: ${s.printerLabel}${s.virtual ? ' (virtual printer)' : ''}`,
      `- Driver: ${s.driver || '—'} · port: ${s.port || '—'}`,
      `- Transport: ${s.transport} · Epson: ${s.isEpson ? 'yes' : 'no'}`,
      `- Spooler word: ${s.coarse ?? '—'}`,
      `- Snapshot age: ${Math.max(0, ((input.now ?? new Date()).getTime() - s.at) / 1000).toFixed(0)} s`,
      `- Health: ${s.health}`,
    );
    if (s.identity) lines.push(`- Identity: ${s.identity}`);
    if (s.firmware) lines.push(`- Firmware: ${s.firmware}`);
    if (s.model) lines.push(`- EEPROM model: ${s.model}`);
    if (s.serial) lines.push(`- Serial: ${s.serial}`);
    if (s.st2?.status) lines.push(`- Reported state: ${s.st2.status}`);
    for (const ink of s.ink) lines.push(`- Ink ${ink.cartridge}${ink.color !== ink.cartridge ? ` (${ink.color})` : ''}: ${ink.level}%`);
    for (const w of s.waste ?? []) lines.push(`- ${w.label}: ${w.percent === null ? '—' : `${w.percent}%`}`);
    if (s.spooler) lines.push(`- Status bits: ${hex32(s.spooler.status)} · attribute bits: ${hex32(s.spooler.attributes)}`);
    lines.push('', `Issues (${s.issues.length})`);
    if (s.issues.length === 0) lines.push('- none');
    for (const i of s.issues) {
      lines.push(`- [${i.severity}] ${i.code}${i.detail ? ` (${i.detail})` : ''} — ${i.title}`);
      for (const f of i.fixes) lines.push(`    · ${f}`);
    }
    if (s.error) lines.push('', 'Last error', `- ${s.error}`);
  }
  lines.push('', `Windows queue (${input.jobs.length} job${input.jobs.length === 1 ? '' : 's'})`);
  if (input.jobs.length === 0) lines.push('- empty');
  input.jobs.forEach((j, i) => {
    const age = ((input.now ?? new Date()).getTime() - j.submittedMs) / 1000;
    lines.push(`- #${j.id} ${j.document || '(untitled)'} · ${j.dataType} · status ${hex32(j.status)} · ${j.pagesPrinted}/${j.totalPages} pages · ${Number.isFinite(age) && j.submittedMs > 0 ? `${Math.round(age)} s ago` : 'time unknown'} · pos ${i + 1}`);
  });
  if (input.spoolerStatus) {
    lines.push('', 'Spooler (GetPrinter)', `- Status bits: ${hex32(input.spoolerStatus.status)} · attribute bits: ${hex32(input.spoolerStatus.attributes)} · jobs ${input.spoolerStatus.jobCount} · ${input.spoolerStatus.averagePpm} ppm`);
  }
  if (input.selfTestSteps && input.selfTestSteps.length > 0) {
    lines.push('', `Print self-test (${input.selfTestSteps.length} steps)`);
    for (const s of input.selfTestSteps) lines.push(`  [${s.status}] ${s.label}${s.ms !== undefined ? ` (${s.ms} ms)` : ''} — ${s.detail}`);
  }
  lines.push('', `Console log (last ${input.logLines.length} lines)`);
  if (input.logLines.length === 0) lines.push('  (empty)');
  for (const l of input.logLines) lines.push(`  ${l}`);
  return lines.join('\n');
}

/** Did the last error text carry a Windows error number the KB knows? */
export function lastWindowsErrorCode(snapshot: PrinterSnapshot | null): number | null {
  return windowsErrorNumber(snapshot?.error);
}

/** The ST2 query frame as hex — what the status poll puts on the wire. */
export function statusQueryHex(): string {
  return buildD4Command('st', 1);
}

export function parseHexSafe(text: string): Uint8Array {
  try {
    return parseHex(text);
  } catch {
    return new Uint8Array(0);
  }
}
