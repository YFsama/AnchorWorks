/**
 * Virtual Epson inkjet — a pure-logic stand-in for a real printer.
 *
 * Feed it exactly the bytes the host would write to the spooler (D4 entry,
 * bare EPSON-CTRL frames, 1284.4 packets, REMOTE1 wrappers, @EJL probes,
 * print data — in any chunking) and it answers with the replies a real
 * machine sends back. Every reply is shaped so THIS project's own decoders
 * read it without changes:
 *
 *   st …       → parseSt2Status       vi / di    → parseFirmwareReply / parseDeviceIdReply
 *   ii …       → parseCartridgeReply  ST 0 1     → parseOldInkReply
 *   || … (EE:) → parseEepromReads / parseEepromStatus      rw → parseRwReply
 *   @EJL ID    → parseEjlIdReply      CH / VI    → consume ink, advance the waste counters
 *
 * No DOM, no timers, no spooler — `write()` is synchronous and returns the
 * reply bytes; the caller decides when each one reaches the UI. The
 * simulator models an ET-2800 (a very common tank printer), so every
 * model-keyed flow in epsonMaint.ts — waste read, factory reset, statistics,
 * EEPROM backup — runs against it unmodified.
 *
 * Scenarios are the baseline the tool demonstrates and the e2e tests drive:
 * healthy, ink-low, ink-out, waste-overflow, paper-jam, cover-open,
 * printing, paused, offline, use-printer-offline, stuck-job. Besides the
 * protocol side the simulator also emulates the Windows view of the queue
 * (status / attribute bits and the job list) so the knowledge base's
 * spooler entries can be exercised on any platform.
 */

import { EPSON_MODELS, type EpsonModelEntry } from './epsonModels';
import { JOB_STATUS_BITS, PRINTER_ATTRIBUTE_BITS, PRINTER_STATUS_BITS } from './printerErrors';
import { VIRTUAL_LASER_HOST, VIRTUAL_LASER_ID, VIRTUAL_LASER_LABEL, VIRTUAL_LASER_NAME, isVirtualLaser, laserCoarseStatus } from './virtualLaser';

/** Picker id of the virtual printer (same `virtual:` prefix as the virtual plotter port). */
export const VIRTUAL_PRINTER_ID = 'virtual:printer';
/** Model the simulator emulates — a key of EPSON_MODELS. */
export const VIRTUAL_PRINTER_MODEL = 'ET-2800';
/** i18n key of the picker label. */
export const VIRTUAL_PRINTER_LABEL = 'Virtual printer (demo)';
/** Queue name the simulated spooler reports. */
export const VIRTUAL_PRINTER_NAME = 'EPSON ET-2800 Series (Virtual)';
/** A second virtual queue, so the multi-printer views have something to show
 *  in every shell. It starts low on ink — the one thing the status bar is
 *  for — while its Windows queue still reads idle, like a real tank printer. */
export const VIRTUAL_PRINTER_2_ID = 'virtual:printer-2';
/** i18n key of the second virtual printer's picker label. */
export const VIRTUAL_PRINTER_2_LABEL = 'Virtual printer 2 (demo)';
/** Queue name the second simulated spooler reports. */
export const VIRTUAL_PRINTER_2_NAME = 'EPSON ET-2800 Series (Virtual #2)';

export interface VirtualPrinterDef {
  /** Picker id (the `virtual:` prefix matches the virtual plotter port). */
  id: string;
  /** Queue name the simulated spooler reports. */
  name: string;
  port: string;
  driver: string;
  /** i18n key of the picker label. */
  label: string;
  serial: string;
  /** Scenario a fresh simulator starts in. */
  scenario: PrinterSimScenario;
  /** Vendor family of the virtual queue: `epson` for the ST2 emulators,
   *  `konica-minolta` for the virtual laser (virtualLaser.ts). */
  vendor: string;
}

/** Every virtual queue, in picker order. Each has its own simulator. */
export const VIRTUAL_PRINTERS: ReadonlyArray<VirtualPrinterDef> = [
  {
    id: VIRTUAL_PRINTER_ID, name: VIRTUAL_PRINTER_NAME, port: 'USB003 (Virtual printer)',
    driver: 'EPSON ET-2800 Series (virtual)', label: VIRTUAL_PRINTER_LABEL, serial: 'V5TN072411', scenario: 'healthy',
    vendor: 'epson',
  },
  {
    id: VIRTUAL_PRINTER_2_ID, name: VIRTUAL_PRINTER_2_NAME, port: 'USB004 (Virtual printer)',
    driver: 'EPSON ET-2800 Series #2 (virtual)', label: VIRTUAL_PRINTER_2_LABEL, serial: 'V5TN072412', scenario: 'ink-low',
    vendor: 'epson',
  },
  {
    // The laser is not an ST2 emulator: it answers the vendor-neutral
    // tier from virtualLaser.ts, in every shell, as a network MFP would.
    id: VIRTUAL_LASER_ID, name: VIRTUAL_LASER_NAME, port: 'WSD-virtual-laser (IPP 631)',
    driver: 'KONICA MINOLTA C360iSeriesPCL (virtual)', label: VIRTUAL_LASER_LABEL, serial: 'A1B2C3D4E5F6', scenario: 'healthy',
    vendor: 'konica-minolta',
  },
];

/** The virtual queue behind a picker entry — its id, or the queue name the
 *  simulated spooler reports. Null for anything else. */
export function virtualPrinterId(name: string | null | undefined): string | null {
  const def = VIRTUAL_PRINTERS.find(p => p.id === name || p.name === name);
  return def ? def.id : null;
}

/** i18n key of a virtual printer's picker label; null for a real queue. */
export function virtualPrinterLabel(printer: string | null | undefined): string | null {
  return VIRTUAL_PRINTERS.find(p => p.id === (virtualPrinterId(printer) ?? ''))?.label ?? null;
}

export type PrinterSimScenario =
  | 'healthy' | 'ink-low' | 'ink-out' | 'waste-overflow' | 'paper-jam' | 'cover-open'
  | 'printing' | 'paused' | 'offline' | 'use-printer-offline' | 'stuck-job';

/** i18n keys of the scenario labels, in display order. */
export const PRINTER_SIM_SCENARIOS: ReadonlyArray<{ id: PrinterSimScenario; label: string }> = [
  { id: 'healthy', label: 'Healthy' },
  { id: 'ink-low', label: 'Ink low' },
  { id: 'ink-out', label: 'Ink out' },
  { id: 'waste-overflow', label: 'Waste ink pad overflow' },
  { id: 'paper-jam', label: 'Paper jam' },
  { id: 'cover-open', label: 'Cover open' },
  { id: 'printing', label: 'Printing' },
  { id: 'paused', label: 'Queue paused' },
  { id: 'offline', label: 'Printer offline' },
  { id: 'use-printer-offline', label: '“Use Printer Offline” ticked' },
  { id: 'stuck-job', label: 'Stuck job in queue' },
];

/** One ink position as the ST2 block carries it: cartridge id, colour id, level 0–100. */
export interface SimInk {
  cartridge: number;
  color: number;
  level: number;
}

/** A job in the simulated Windows queue — mirrors `SpoolerJob` in printer_status.rs. */
export interface SimJob {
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

export interface PrinterSimState {
  model: string;
  serial: string;
  /** "vi" firmware code (6 chars: 2 digits day, letter year, hex month, filler). */
  firmware: string;
  /** IEEE-1284 identification string (MFG/MDL/CLS/DES). */
  deviceId: string;
  /** ST2 status id (0x04 idle, 0x02 busy, 0x00 error, 0x07 cleaning, 0x0f nozzle check). */
  status: number;
  /** ST2 error ids. */
  errors: number[];
  /** ST2 warning ids. */
  warnings: number[];
  inks: SimInk[];
  maintenanceBox: { level: number; resetCount: number };
  pages: { normal: number; page: number; color: number; mono: number; blank: number };
  inkReplacementCounter: number[];
  maintenanceBoxReplacementCounter: number;
  /** False = powered off / unplugged: `write()` returns silence. */
  online: boolean;
  /** Simulated Windows view: raw PRINTER_STATUS_* / PRINTER_ATTRIBUTE_* bits. */
  spooler: { status: number; attributes: number };
  jobs: SimJob[];
  cleaningCount: number;
  nozzleChecks: number;
  printedBytes: number;
}

/* ------------------------------------------------------------------ *
 * Byte helpers
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder('latin1');

function ascii(text: string): number[] {
  return [...encoder.encode(text)];
}

function includesAscii(bytes: Uint8Array, needle: string): boolean {
  return decoder.decode(bytes).includes(needle);
}

/** (c >> 1 & 0x7f) | (c << 7 & 0x80) — the rotate check byte of a `||` frame. */
function eepromRot(c: number): number {
  return ((c >> 1) & 0x7f) | ((c << 7) & 0x80);
}

/* ------------------------------------------------------------------ *
 * ST2 encoder — the inverse of parseSt2Status (round-tripped in tests):
 * NUL "@BDC ST2\r\n" (11 bytes), LE16 payload length, then [type][len][item] TLVs.
 */

function le32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

const tlv = (type: number, data: number[]): number[] => [type, data.length & 0xff, ...data];

export function encodeSt2(st: PrinterSimState): Uint8Array {
  // Empty fields are omitted, as real firmware does: parseSt2Status's TLV
  // walk advances past a zero-length item by three bytes, so an empty TLV
  // would desynchronise everything after it.
  const payload = [
    tlv(0x01, [st.status]),
    tlv(0x02, st.errors),
    tlv(0x04, st.warnings),
    tlv(0x0f, [3, ...st.inks.flatMap(i => [i.cartridge, i.color, Math.max(0, Math.min(100, i.level))])]),
    tlv(0x37, [2, st.maintenanceBox.level, st.maintenanceBox.resetCount]),
    tlv(0x1f, ascii(st.serial)),
    tlv(0x36, [
      ...le32(st.pages.normal), ...le32(st.pages.page), ...le32(st.pages.color),
      ...le32(st.pages.mono), ...le32(st.pages.blank),
    ]),
    tlv(0x45, st.inkReplacementCounter),
    tlv(0x46, [st.maintenanceBoxReplacementCounter]),
  ].filter(item => item.length > 2).flat();
  return Uint8Array.from([0x00, ...ascii('@BDC ST2\r\n'), payload.length & 0xff, (payload.length >> 8) & 0xff, ...payload]);
}

/* ------------------------------------------------------------------ *
 * Frame extraction
 */

export interface CtrlFrame {
  cmd: string;
  args: number[];
  /** Offset of the command name inside the stream. */
  at: number;
}

/** Two-letter EPSON-CTRL commands the simulator understands. */
const KNOWN_CMDS = new Set(['st', 'vi', 'di', 'ii', 'CH', 'VI', 'ST', 'rw', '||']);

function isCmdChar(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x7c;
}

/**
 * Pull every `[name][LE16 argc][args]` EPSON-CTRL frame out of a byte
 * stream, skipping D4 entries, 1284.4 packet headers, REMOTE1 wrappers and
 * print data. A frame is accepted only for a known command name with a
 * plausible argument count, which is what keeps ASCII text ("REMOTE1",
 * "@EJL 1284.4") from being misread as a command.
 */
export function extractCtrlFrames(bytes: Uint8Array): CtrlFrame[] {
  const out: CtrlFrame[] = [];
  let i = 0;
  while (i + 4 <= bytes.length) {
    if (isCmdChar(bytes[i]) && isCmdChar(bytes[i + 1])) {
      const cmd = String.fromCharCode(bytes[i], bytes[i + 1]);
      if (KNOWN_CMDS.has(cmd)) {
        const n = bytes[i + 2] | (bytes[i + 3] << 8);
        if (n <= 128 && i + 4 + n <= bytes.length) {
          out.push({ cmd, args: [...bytes.subarray(i + 4, i + 4 + n)], at: i });
          i += 4 + n;
          continue;
        }
      }
    }
    i += 1;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * The simulator
 */

interface Baseline {
  inks: [number, number, number, number];
  errors: number[];
  warnings: number[];
  status: number;
  wasteMain: number;
  wasteBorderless: number;
  boxLevel: number;
  online: boolean;
  spoolerStatus: number;
  attributes: number;
  jobs: Array<Pick<SimJob, 'document' | 'status' | 'totalPages' | 'pagesPrinted'> & { ageMs: number }>;
}

/** Resting state per scenario (percentages for inks and pads, ids for ST2). */
const BASELINES: Record<PrinterSimScenario, Baseline> = {
  'healthy': {
    inks: [78, 64, 71, 90], errors: [], warnings: [], status: 0x04,
    wasteMain: 21, wasteBorderless: 12, boxLevel: 0, online: true,
    spoolerStatus: 0, attributes: 0, jobs: [],
  },
  'ink-low': {
    inks: [14, 9, 52, 63], errors: [], warnings: [0x10, 0x11], status: 0x04,
    wasteMain: 37, wasteBorderless: 20, boxLevel: 0, online: true,
    spoolerStatus: 0, attributes: 0, jobs: [],
  },
  'ink-out': {
    inks: [0, 40, 55, 70], errors: [0x05], warnings: [0x10], status: 0x00,
    wasteMain: 44, wasteBorderless: 25, boxLevel: 0, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.ERROR, attributes: 0, jobs: [],
  },
  'waste-overflow': {
    inks: [66, 58, 61, 72], errors: [0x10], warnings: [], status: 0x00,
    wasteMain: 100.6, wasteBorderless: 48, boxLevel: 2, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.ERROR | PRINTER_STATUS_BITS.USER_INTERVENTION, attributes: 0, jobs: [],
  },
  'paper-jam': {
    inks: [70, 60, 66, 80], errors: [0x04], warnings: [], status: 0x00,
    wasteMain: 29, wasteBorderless: 15, boxLevel: 0, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.PAPER_JAM | PRINTER_STATUS_BITS.ERROR, attributes: 0,
    jobs: [{ document: 'Anchorworks – stickers.pdf', status: JOB_STATUS_BITS.ERROR, totalPages: 3, pagesPrinted: 1, ageMs: 90_000 }],
  },
  'cover-open': {
    inks: [70, 60, 66, 80], errors: [0x02], warnings: [], status: 0x00,
    wasteMain: 29, wasteBorderless: 15, boxLevel: 0, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.ERROR, attributes: 0, jobs: [],
  },
  'printing': {
    inks: [70, 60, 66, 80], errors: [], warnings: [], status: 0x02,
    wasteMain: 31, wasteBorderless: 16, boxLevel: 0, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.PRINTING | PRINTER_STATUS_BITS.PROCESSING, attributes: 0,
    jobs: [{ document: 'Anchorworks – gang sheet.pdf', status: JOB_STATUS_BITS.PRINTING, totalPages: 5, pagesPrinted: 2, ageMs: 20_000 }],
  },
  'paused': {
    inks: [70, 60, 66, 80], errors: [], warnings: [], status: 0x04,
    wasteMain: 31, wasteBorderless: 16, boxLevel: 0, online: true,
    spoolerStatus: PRINTER_STATUS_BITS.PAUSED, attributes: 0,
    jobs: [
      { document: 'Proof print', status: JOB_STATUS_BITS.BLOCKED_DEVQ, totalPages: 1, pagesPrinted: 0, ageMs: 3 * 60_000 },
      { document: 'Tile print 2×3', status: JOB_STATUS_BITS.BLOCKED_DEVQ, totalPages: 6, pagesPrinted: 0, ageMs: 3 * 60_000 + 4000 },
    ],
  },
  'offline': {
    inks: [70, 60, 66, 80], errors: [], warnings: [], status: 0x04,
    wasteMain: 31, wasteBorderless: 16, boxLevel: 0, online: false,
    spoolerStatus: PRINTER_STATUS_BITS.OFFLINE, attributes: 0,
    jobs: [{ document: 'Anchorworks – stickers.pdf', status: JOB_STATUS_BITS.OFFLINE, totalPages: 2, pagesPrinted: 0, ageMs: 8 * 60_000 }],
  },
  'use-printer-offline': {
    inks: [70, 60, 66, 80], errors: [], warnings: [], status: 0x04,
    wasteMain: 31, wasteBorderless: 16, boxLevel: 0, online: true,
    spoolerStatus: 0, attributes: PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE,
    jobs: [{ document: 'Anchorworks – stickers.pdf', status: JOB_STATUS_BITS.OFFLINE, totalPages: 2, pagesPrinted: 0, ageMs: 4 * 60_000 }],
  },
  'stuck-job': {
    inks: [70, 60, 66, 80], errors: [], warnings: [], status: 0x04,
    wasteMain: 31, wasteBorderless: 16, boxLevel: 0, online: true,
    spoolerStatus: 0, attributes: 0,
    jobs: [
      { document: 'Old job', status: 0, totalPages: 1, pagesPrinted: 0, ageMs: 45 * 60_000 },
      { document: 'Waiting behind it', status: 0, totalPages: 1, pagesPrinted: 0, ageMs: 45 * 60_000 + 5000 },
    ],
  },
};

/** Factory attributes of the simulated queue. */
const BASE_ATTRIBUTES = PRINTER_ATTRIBUTE_BITS.DEFAULT | PRINTER_ATTRIBUTE_BITS.LOCAL | PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI;

export class PrinterSimulator {
  readonly model: EpsonModelEntry;
  scenario: PrinterSimScenario;
  state: PrinterSimState;
  /** EEPROM bytes, address → value. */
  readonly eeprom = new Map<number, number>();
  /** Status ids reported by the next status queries before the resting one. */
  private pendingStatus: number[] = [];
  /** Until when a factory cleaning keeps the printer busy (wall clock). */
  private busyUntil = 0;
  /** The queue the emulated spooler reports, and the serial in the EEPROM (VIRTUAL_PRINTERS entries). */
  readonly queue: { name: string; port: string; driver: string; serial: string };
  /** Counter bytes as they were at power-on — a temporary reset is undone by `powerCycle()`. */
  private powerOnCounters = new Map<number, number>();
  private nextJobId = 7;

  constructor(
    scenario: PrinterSimScenario = 'healthy',
    model = VIRTUAL_PRINTER_MODEL,
    queue: { name: string; port: string; driver: string; serial: string } = {
      name: VIRTUAL_PRINTER_NAME, port: 'USB003 (Virtual printer)', driver: 'EPSON ET-2800 Series (virtual)', serial: 'V5TN072411',
    },
  ) {
    this.queue = queue;
    const entry = EPSON_MODELS[model];
    if (!entry) throw new Error(`no EEPROM database entry for ${model}`);
    // The simulator seeds counters by percentage, so it needs their scale.
    if (entry.mainWaste.divider === undefined || entry.borderlessWaste?.divider === undefined) throw new Error(`no counter scale for ${model}`);
    this.model = entry;
    this.scenario = scenario;
    this.state = PrinterSimulator.blankState(model, queue.serial);
    this.loadScenario(scenario);
  }

  private static blankState(model: string, serial: string): PrinterSimState {
    return {
      model, serial, firmware: 'AW23K5',
      deviceId: 'MFG:EPSON;CMD:ESCPL2,BDC;MDL:ET-2800 Series;CLS:PRINTER;DES:EPSON ET-2800 Series;',
      status: 0x04, errors: [], warnings: [],
      inks: [
        { cartridge: 0x01, color: 0x00, level: 78 },
        { cartridge: 0x03, color: 0x01, level: 64 },
        { cartridge: 0x04, color: 0x02, level: 71 },
        { cartridge: 0x05, color: 0x03, level: 90 },
      ],
      maintenanceBox: { level: 0, resetCount: 0 },
      pages: { normal: 1284, page: 1284, color: 1102, mono: 182, blank: 0 },
      inkReplacementCounter: [0x02, 0x01, 0x01, 0x03],
      maintenanceBoxReplacementCounter: 0,
      online: true,
      spooler: { status: 0, attributes: BASE_ATTRIBUTES },
      jobs: [],
      cleaningCount: 6, nozzleChecks: 2, printedBytes: 0,
    };
  }

  /** Reset to the baseline of a scenario (fresh EEPROM, fresh queue). */
  loadScenario(scenario: PrinterSimScenario): void {
    this.scenario = scenario;
    const b = BASELINES[scenario];
    const s = this.state;
    s.inks.forEach((ink, i) => { ink.level = b.inks[i] ?? 0; });
    s.errors = [...b.errors];
    s.warnings = [...b.warnings];
    s.status = b.status;
    s.maintenanceBox = { level: b.boxLevel, resetCount: 0 };
    s.online = b.online;
    s.spooler = { status: b.spoolerStatus, attributes: BASE_ATTRIBUTES | b.attributes };
    const now = Date.now();
    s.jobs = b.jobs.map((j, i) => ({
      id: this.nextJobId++,
      document: j.document,
      user: 'operator',
      machine: 'STUDIO-PC',
      dataType: 'RAW',
      status: j.status,
      statusText: '',
      position: i + 1,
      totalPages: j.totalPages,
      pagesPrinted: j.pagesPrinted,
      submittedMs: now - j.ageMs,
    }));
    this.pendingStatus = [];
    this.seedEeprom(b.wasteMain, b.wasteBorderless);
    this.powerOnCounters = new Map(this.wasteAddresses().map(a => [a, this.eeprom.get(a) ?? 0]));
  }

  /* ---------------- EEPROM ------------------------------------------- */

  private wasteAddresses(): number[] {
    const m = this.model;
    return [...new Set([...m.mainWaste.oids, ...(m.borderlessWaste?.oids ?? [])])];
  }

  /** Deterministic filler plus the counters the model database knows. */
  private seedEeprom(wasteMain: number, wasteBorderless: number): void {
    const m = this.model;
    this.eeprom.clear();
    let x = 0x2a;
    for (let a = 0; a < 2048; a++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      this.eeprom.set(a, (x >> 16) & 0xff);
    }
    this.setCounter(m.mainWaste.oids, wasteMain, m.mainWaste.divider!);
    if (m.borderlessWaste) this.setCounter(m.borderlessWaste.oids, wasteBorderless, m.borderlessWaste.divider!);
    // Further counters (third pad) start at zero instead of filler bytes.
    for (const c of [m.thirdWaste, ...(m.extraWaste ?? [])]) if (c?.divider) this.setCounter(c.oids, 0, c.divider);
    // Completion bytes of the reset sit at their post-reset value (bit cleared).
    for (const [a, mask] of Object.entries(m.resetCommit ?? {})) this.eeprom.set(Number(a), (this.eeprom.get(Number(a)) ?? 0xff) | ~mask & 0xff);
    // Big-endian counters: the FIRST address holds the most significant byte.
    const setBE = (addrs: number[] | undefined, value: number) => {
      if (!addrs) return;
      addrs.forEach((a, i) => this.eeprom.set(a, (value >>> (8 * (addrs.length - 1 - i))) & 0xff));
    };
    setBE(m.stats?.['Total print page counter'], this.state.pages.page);
    setBE(m.stats?.['Total print pass counter'], 9120);
    setBE(m.stats?.['Total scan counter'], 96);
    const one = (name: string, v: number) => { const a = m.stats?.[name]; if (a && a.length === 1) this.eeprom.set(a[0], v & 0xff); };
    one('Manual cleaning counter', this.state.cleaningCount);
    one('Power cleaning counter', 0);
    one('Timer cleaning counter', 12);
    one('Ink replacement counter - Black', this.state.inkReplacementCounter[0] ?? 0);
    one('Ink replacement counter - Cyan', this.state.inkReplacementCounter[1] ?? 0);
    one('Ink replacement counter - Magenta', this.state.inkReplacementCounter[2] ?? 0);
    one('Ink replacement counter - Yellow', this.state.inkReplacementCounter[3] ?? 0);
    for (const [name, addrs] of Object.entries(m.stats ?? {})) {
      if (name.startsWith('Maintenance required level') && addrs.length === 1) this.eeprom.set(addrs[0], 94);
    }
    // ASCII serial at the model's serial addresses.
    const serialAddr = m.serial ?? [];
    [...this.state.serial].forEach((ch, i) => { if (i < serialAddr.length) this.eeprom.set(serialAddr[i], ch.charCodeAt(0)); });
  }

  /** Counter bytes: oids[0] is the least significant byte (wastePercent reads
   *  them reversed). `wastePercent` is `raw ÷ divider` read as a percentage,
   *  so one percent is `divider` raw units. */
  private setCounter(oids: number[], percent: number, divider: number): void {
    const raw = Math.max(0, Math.round(percent * divider));
    oids.forEach((a, k) => this.eeprom.set(a, (raw >>> (8 * k)) & 0xff));
  }

  private counterPercent(oids: number[], divider: number): number {
    const raw = oids.reduce((acc, a, k) => acc + (this.eeprom.get(a) ?? 0) * 2 ** (8 * k), 0);
    return Math.round((raw / divider) * 100) / 100;
  }

  /** Waste-counter readings in the shape the UI shows. */
  wasteReadings(): Array<{ label: string; percent: number }> {
    const out = [{ label: 'Main waste pad', percent: this.counterPercent(this.model.mainWaste.oids, this.model.mainWaste.divider!) }];
    if (this.model.borderlessWaste) {
      out.push({ label: 'Borderless waste', percent: this.counterPercent(this.model.borderlessWaste.oids, this.model.borderlessWaste.divider!) });
    }
    if (this.model.thirdWaste?.divider) {
      out.push({ label: 'Third waste counter', percent: this.counterPercent(this.model.thirdWaste.oids, this.model.thirdWaste.divider) });
    }
    return out;
  }

  private addWaste(points: number): void {
    const m = this.model;
    this.setCounter(m.mainWaste.oids, this.counterPercent(m.mainWaste.oids, m.mainWaste.divider!) + points, m.mainWaste.divider!);
  }

  /* ---------------- Power --------------------------------------------- */

  /** Power cycle: a temporary reset is undone, transient states cleared, jams
   *  and cover errors stay (they are physical). */
  powerCycle(): void {
    for (const [a, v] of this.powerOnCounters) this.eeprom.set(a, v);
    this.pendingStatus = [];
  }

  /* ---------------- Protocol ----------------------------------------- */

  /** Feed host bytes; returns everything the machine would answer. */
  write(bytes: Uint8Array): Uint8Array {
    const s = this.state;
    if (!s.online) return new Uint8Array(0);
    const out: number[] = [];
    if (includesAscii(bytes, '@EJL ID')) {
      out.push(...ascii(`\0@EJL ID\r\n${s.deviceId}\r\n@EJL \r\n@EJL\r\n`));
    }
    const frames = extractCtrlFrames(bytes);
    for (const f of frames) out.push(...this.answer(f));
    // Print data: a form feed after a run of printable text is a page.
    if (frames.length === 0 && /[\x20-\x7e]{8,}/.test(decoder.decode(bytes))) {
      s.printedBytes += bytes.length;
      for (const b of bytes) if (b === 0x0c) { s.pages.page += 1; s.pages.color += 1; this.addWaste(0.3); }
    }
    return Uint8Array.from(out);
  }

  private ps(body: string): number[] {
    return ascii(`\0@BDC PS\r\n${body}`);
  }

  private answer(f: CtrlFrame): number[] {
    const s = this.state;
    switch (f.cmd) {
      case 'st': {
        // New-generation status: the next pending transient state wins once.
        if (this.pendingStatus.length > 0) s.status = this.pendingStatus.shift() ?? 0x04;
        else s.status = this.restingStatus();
        return [...encodeSt2(s)];
      }
      case 'ST':
        return this.ps(`IQ:${s.inks.map(i => Math.max(0, i.level).toString(16).padStart(2, '0')).join('')};ST:OK;`);
      case 'vi':
        return this.ps(`vi:00:${s.firmware};`);
      case 'di':
        return ascii(`\0@EJL ID\r\n${s.deviceId}\r\n@EJL \r\n@EJL\r\n`);
      case 'ii': {
        const slot = f.args[1] ?? f.args[0] ?? 1;
        const ink = s.inks[slot - 1];
        if (!ink) return this.ps('II:00;');
        const ic1 = [0x0713, 0x0714, 0x0715, 0x0716][slot - 1] ?? 0x0713;
        return this.ps(`II:03;IC1:${ic1.toString(16).padStart(4, '0')};IQT:${Math.max(0, ink.level).toString(16)};PDY:6;PDM:7;SID:${(s.serial + '00').slice(slot - 1, slot + 5)};LOG:EPSON;`);
      }
      case 'CH':
        s.cleaningCount += 1;
        for (const ink of s.inks) ink.level = Math.max(0, ink.level - 1);
        this.addWaste(0.4);
        this.pendingStatus.push(0x07, 0x11);
        return [];
      case 'VI':
        s.nozzleChecks += 1;
        for (const ink of s.inks) ink.level = Math.max(0, ink.level - 1);
        s.pages.page += 1; s.pages.color += 1;
        this.addWaste(0.2);
        this.pendingStatus.push(0x0f);
        return [];
      case 'rw': {
        // epson_print_conf temporary_reset_waste: mode 1 + SHA-1(serial).
        // The digest is not verified here (no SHA-1 in pure logic); the
        // frame shape is.
        const ok = f.args[0] === 1 && f.args.length === 22;
        if (ok) {
          s.errors = s.errors.filter(e => e !== 0x10);
          s.status = this.restingStatus();
          for (const a of this.wasteAddresses()) this.eeprom.set(a, 0);
        }
        return this.ps(`rw:${String(f.args[0] ?? 0).padStart(2, '0')}:${ok ? 'OK' : 'NA'};`);
      }
      case '||':
        return this.eepromAnswer(f.args);
      default:
        return [];
    }
  }

  /** Resting status: errors win, the printing scenario is busy, else idle. */
  private restingStatus(): number {
    if (Date.now() < this.busyUntil) return 0x02;
    if (this.state.errors.length > 0) return 0x00;
    return this.scenario === 'printing' ? 0x02 : 0x04;
  }

  /** `||` EEPROM read / write and the keyed factory command — authenticated by
   *  the model's keys. */
  private eepromAnswer(args: number[]): number[] {
    const m = this.model;
    const [rk0, rk1, op] = args;
    if (rk0 !== m.readKey[0] || rk1 !== m.readKey[1]) return this.ps(':NA;');
    // The command byte travels with its complement and a rotate check byte.
    if (args[3] !== (~op & 0xff) || args[4] !== eepromRot(op ?? 0)) return this.ps(':NA;');
    // The address field is as wide as the frame says: one byte on the old
    // Stylus models, two on the rest (a read carries 6 or 7 payload bytes; a
    // write is 14 payload bytes — key, command, value, 8-byte key — plus the
    // address, so its length tells too).
    const width = op === 0x41 ? args.length - 5 : op === 0x42 ? args.length - 14 : 2;
    const addr = width === 1 ? (args[5] ?? 0) : (args[5] ?? 0) | ((args[6] ?? 0) << 8);
    const echo = addr.toString(16).padStart(width * 2, '0');
    if (op === 0x41) {
      return this.ps(`EE:${echo}${(this.eeprom.get(addr) ?? 0).toString(16).padStart(2, '0')};`);
    }
    if (op === 0x42) {
      // writeKey travels Caesar-shifted +1 per byte.
      const key = String.fromCharCode(...args.slice(6 + width).map(b => (b === 0 ? 0 : b - 1) & 0xff));
      if (!m.writeKey || key !== m.writeKey) return this.ps(':NA;');
      this.eeprom.set(addr, (args[5 + width] ?? 0) & 0xff);
      return this.ps(':OK;');
    }
    if (op === 0x84) return this.factoryAnswer(args.slice(5));
    return this.ps(':NA;');
  }

  /** Keyed factory command 0x84 — a cleaning level or the ink charge the model
   *  lists. Accepted only on a printer without an error; it then stays busy
   *  for a moment (a real cleaning takes 30 s to minutes) and reports idle. */
  private factoryAnswer(payload: number[]): number[] {
    // What a firmware accepts is its own business: the keyed command goes
    // through on a printer without an error, whatever level the byte names.
    if (payload.length !== 1 || this.state.errors.length > 0) return this.ps(':84:NA;');
    this.busyUntil = Date.now() + 80;
    this.state.cleaningCount += 1;
    for (const ink of this.state.inks) ink.level = Math.max(0, ink.level - 1);
    this.addWaste(0.3);
    return this.ps(':84:OK;');
  }

  /* ---------------- Simulated Windows queue --------------------------- */

  /** The picker row's coarse word, derived from the emulated spooler words. */
  coarseStatus(): 'idle' | 'printing' | 'offline' | 'paper-out' | 'paper-jam' | 'error' | 'paused' {
    if (!this.state.online || (this.state.spooler.attributes & PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE) !== 0) return 'offline';
    const s = this.state.spooler.status;
    if ((s & PRINTER_STATUS_BITS.PAPER_JAM) !== 0) return 'paper-jam';
    if ((s & PRINTER_STATUS_BITS.PAPER_OUT) !== 0) return 'paper-out';
    if ((s & PRINTER_STATUS_BITS.PAUSED) !== 0) return 'paused';
    if ((s & (PRINTER_STATUS_BITS.ERROR | PRINTER_STATUS_BITS.USER_INTERVENTION | PRINTER_STATUS_BITS.OFFLINE)) !== 0) return 'error';
    if ((s & (PRINTER_STATUS_BITS.PRINTING | PRINTER_STATUS_BITS.PROCESSING)) !== 0) return 'printing';
    return 'idle';
  }

  spoolerStatus(): { name: string; port: string; driver: string; status: number; attributes: number; jobCount: number; averagePpm: number } {
    const s = this.state;
    return {
      name: this.queue.name, port: this.queue.port, driver: this.queue.driver,
      status: s.spooler.status, attributes: s.spooler.attributes, jobCount: s.jobs.length, averagePpm: 7,
    };
  }

  listJobs(): SimJob[] {
    return this.state.jobs.map((j, i) => ({ ...j, position: i + 1 }));
  }

  cancelJob(id: number): boolean {
    const before = this.state.jobs.length;
    this.state.jobs = this.state.jobs.filter(j => j.id !== id);
    return this.state.jobs.length !== before;
  }

  clearJobs(): { cancelled: number; failed: number } {
    const n = this.state.jobs.length;
    this.state.jobs = [];
    return { cancelled: n, failed: 0 };
  }

  /** Resume a paused queue and/or take it back online — the "resume-queue" fix. */
  configureQueue(opts: { paused?: boolean; workOffline?: boolean }): void {
    if (opts.paused === false) this.state.spooler.status &= ~PRINTER_STATUS_BITS.PAUSED;
    if (opts.paused === true) this.state.spooler.status |= PRINTER_STATUS_BITS.PAUSED;
    if (opts.workOffline === false) this.state.spooler.attributes &= ~PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE;
    if (opts.workOffline === true) this.state.spooler.attributes |= PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE;
  }
}

/* ------------------------------------------------------------------ *
 * Shared instance
 */

const shared = new Map<string, PrinterSimulator>();

/** The simulator behind a virtual queue (state survives dialog closes). An
 *  unknown or missing name means the first one, so single-printer callers
 *  need no argument. */
export function getVirtualPrinter(printer: string = VIRTUAL_PRINTER_ID): PrinterSimulator {
  const id = virtualPrinterId(printer) ?? VIRTUAL_PRINTER_ID;
  let sim = shared.get(id);
  if (!sim) {
    const def = VIRTUAL_PRINTERS.find(p => p.id === id)!;
    sim = new PrinterSimulator(def.scenario, VIRTUAL_PRINTER_MODEL, def);
    shared.set(id, sim);
  }
  return sim;
}

/** Test hook: forget every shared simulator. */
export function resetVirtualPrinter(): void {
  shared.clear();
}

export function isVirtualPrinter(name: string | null | undefined): boolean {
  return virtualPrinterId(name) !== null;
}

export interface VirtualPrinterRow {
  name: string; port: string; driver: string; isDefault: boolean; isNetwork: boolean; status: string; isEpson: boolean;
  vendor: string; host: string | null; hostSource: string | null;
}

/** A virtual printer as a row of the printer picker (SystemPrinter shape). */
export function virtualPrinterRow(printer: string = VIRTUAL_PRINTER_ID): VirtualPrinterRow {
  const def = VIRTUAL_PRINTERS.find(p => p.id === (virtualPrinterId(printer) ?? VIRTUAL_PRINTER_ID))!;
  return {
    name: def.id,
    port: def.port,
    driver: def.driver,
    isDefault: false,
    isNetwork: def.vendor !== 'epson',
    status: isVirtualLaser(def.id) ? laserCoarseStatus() : getVirtualPrinter(def.id).coarseStatus(),
    isEpson: def.vendor === 'epson',
    vendor: def.vendor,
    host: isVirtualLaser(def.id) ? VIRTUAL_LASER_HOST : null,
    hostSource: isVirtualLaser(def.id) ? 'wsd' : null,
  };
}

/** Every virtual printer as picker rows, in picker order. */
export function virtualPrinterRows(): VirtualPrinterRow[] {
  return VIRTUAL_PRINTERS.map(p => virtualPrinterRow(p.id));
}
