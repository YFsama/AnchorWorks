/**
 * Vendor-neutral printer status over the network — the tier behind the
 * "any brand" promise of the Printer status tool.
 *
 * Two standard protocols, one result shape (`PrinterMibStatus`):
 *
 *  - SNMP: the Printer-MIB (RFC 3805) and Host Resources MIB (RFC 2790) —
 *    trays with their media and level, marker supplies (toner, ink, waste,
 *    drum) with their level, the alert table, the console display, the
 *    detected error bits and the page counter. Read through the Rust
 *    `snmp_get` command (src-tauri/src/snmp.rs) in a handful of batches.
 *    Devices built to the older RFC 1759 number the input / supply columns
 *    differently; the layout is detected from one column and applied.
 *  - IPP Get-Printer-Attributes (RFC 8011) over TCP 631 — the fallback for
 *    printers whose SNMP is switched off (many Epson home / photo models):
 *    marker names and levels, ready media per tray, state reasons, the
 *    IEEE-1284 device ID, and the unprintable margins of the ready media.
 *
 * Nothing here knows about a driver: the same read works for a Konica
 * Minolta bizhub, an HP LaserJet or a Brother. Everything is pure
 * parsing plus injected `callNative` calls, so the tests run without a
 * printer. Texts the UI shows (supply types, alert groups, states, media
 * names) are English literals rendered through `t()`.
 */

import { callNative, isTauri } from './runtime';

/** One varbind as the Rust client returns it (camelCase). */
export interface SnmpVarbind {
  oid: string;
  type: string;
  value: number | null;
  text: string | null;
  hex: string | null;
}

export interface NetworkOptions {
  /** SNMP community; `public` on nearly every printer. */
  community?: string;
  port?: number;
  timeoutMs?: number;
  /** `2c` first (missing OIDs answer per varbind), `1` for old agents. */
  version?: '1' | '2c';
  log?: (dir: 'tx' | 'rx' | 'info' | 'err', text: string) => void;
  /** For a table read: the column prefixes (`…table.col.1`) the OIDs belong
   *  to, so a v1-flavoured agent's rejection can be answered column by column. */
  columns?: string[];
}

/* ------------------------------------------------------------------ *
 * SNMP client wrapper
 */

export async function snmpGet(host: string, oids: string[], opts: NetworkOptions = {}): Promise<SnmpVarbind[]> {
  if (!isTauri()) throw new Error('SNMP queries need the Windows desktop app.');
  const vbs = await callNative<SnmpVarbind[]>('snmp_get', {
    host, oids, community: opts.community ?? 'public', port: opts.port ?? 161, timeoutMs: opts.timeoutMs ?? 1500,
    version: opts.version ?? '2c', next: false,
  }, async () => { throw new Error('SNMP queries need the Windows desktop app.'); });
  return Array.isArray(vbs) ? vbs : [];
}

/** True when a varbind says "no such value" (v2c exceptions). */
export function isMissingVb(vb: SnmpVarbind | undefined): boolean {
  return !vb || vb.type === 'noSuchObject' || vb.type === 'noSuchInstance' || vb.type === 'endOfMibView';
}

/** A v1-flavoured agent's rejection: which varbind it named, or -1 when none. */
function noSuchNameAt(msg: string): number | null {
  if (!/noSuchName/i.test(msg)) return null;
  const at = /noSuchName\).*?varbind (\d+)/i.exec(msg);
  return at ? Number(at[1]) - 1 : -1;
}

/**
 * Several OIDs at once, whatever the agent's temperament:
 *  - a v2c agent answers a missing OID per varbind;
 *  - a v1-flavoured agent (HP JetDirect among them) rejects the WHOLE
 *    batch with `noSuchName at varbind N` — a table read then asks its
 *    columns one by one (`opts.columns`): a rejection names the first
 *    missing row, a second one at the next row means the column (and the
 *    table) ends there, so two round trips settle a short column;
 *  - without columns (the identity batch) the named varbind is dropped and
 *    the rest asked again;
 *  - an agent that names no varbind gets the batch split in halves.
 * The round-trip cap is a safety net for a device that lacks most of a table.
 */
/** OIDs per request: a bizhub lists 17 supplies, and 24 rows × 7 columns in one
 *  PDU is a datagram an embedded agent drops without a word. */
export const MAX_PDU_OIDS = 48;

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export async function snmpGetAll(host: string, oids: string[], opts: NetworkOptions = {}): Promise<SnmpTable> {
  const table: SnmpTableImpl = new SnmpTableImpl();
  type Batch = { oids: string[]; column: string | null; rejections: number; lastAt: number };
  const queue: Batch[] = chunk(oids, MAX_PDU_OIDS).map(list => ({ oids: list, column: null, rejections: 0, lastAt: -1 }));
  let roundTrips = 0;
  const giveUp = (batch: Batch) => { for (const o of batch.oids) table.missing.add(o); };
  while (queue.length) {
    const batch = queue.shift()!;
    if (!batch.oids.length) continue;
    if (roundTrips++ > 48) { giveUp(batch); continue; }
    try {
      const vbs = await snmpGet(host, batch.oids, opts);
      opts.log?.('rx', `SNMP ${batch.oids.length} OID → ${vbs.length} varbinds`);
      vbs.forEach((vb, i) => table.set(batch.oids[i]!, vb));
      for (let i = vbs.length; i < batch.oids.length; i++) table.missing.add(batch.oids[i]!);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const idx = noSuchNameAt(msg);
      if (idx === null) {
        // The agent refused v2c outright: the whole list goes again as v1.
        if (opts.version !== '1' && !/no SNMP answer/i.test(msg)) {
          return snmpGetAll(host, oids, { ...opts, version: '1' });
        }
        throw e;
      }
      opts.log?.('info', msg);
      batch.rejections += 1;
      if (batch.column !== null) {
        // Column batch: the named row is missing; a second rejection at the
        // very next row ends the column (and whatever is left of it).
        const at = idx >= 0 && idx < batch.oids.length ? idx : 0;
        const before = batch.oids.slice(0, at);
        const after = batch.oids.slice(at + 1);
        table.missing.add(batch.oids[at]!);
        // The rows before the gap were in the rejected request and never answered: they go again.
        if (batch.rejections >= 2 && idx - 1 === batch.lastAt || batch.rejections >= 4) {
          for (const o of after) table.missing.add(o);
          if (before.length) queue.unshift({ oids: before, column: batch.column, rejections: 0, lastAt: -1 });
          continue;
        }
        batch.oids = [...before, ...after];
        if (!batch.oids.length) continue;
        batch.lastAt = idx - 1;
        queue.unshift(batch);
        continue;
      }
      // Row-major batch: switch to column batches once the agent shows its v1 temper.
      if (opts.columns && batch.oids.length > 1) {
        const rest = idx >= 0 && idx < batch.oids.length ? batch.oids.filter((_, i) => i !== idx) : batch.oids;
        if (idx >= 0 && idx < batch.oids.length) table.missing.add(batch.oids[idx]!);
        const groups = new Map<string, string[]>();
        const loose: string[] = [];
        for (const o of rest) {
          const col = opts.columns.find(c => o.startsWith(`${c}.`));
          if (col) groups.set(col, [...(groups.get(col) ?? []), o]);
          else loose.push(o);
        }
        const next: Batch[] = [...groups].map(([column, list]) => ({ oids: list, column, rejections: 0, lastAt: -1 }));
        if (loose.length) next.push({ oids: loose, column: null, rejections: batch.rejections, lastAt: -1 });
        queue.unshift(...next);
        continue;
      }
      if (idx >= 0 && idx < batch.oids.length) {
        table.missing.add(batch.oids[idx]!);
        const rest = batch.oids.filter((_, i) => i !== idx);
        if (rest.length) queue.unshift({ ...batch, oids: rest });
      } else if (batch.oids.length > 1) {
        const mid = Math.ceil(batch.oids.length / 2);
        queue.unshift({ ...batch, oids: batch.oids.slice(0, mid) }, { ...batch, oids: batch.oids.slice(mid) });
      } else {
        table.missing.add(batch.oids[0]!);
      }
    }
  }
  return table;
}

export interface SnmpTable {
  readonly map: Map<string, SnmpVarbind>;
  readonly missing: Set<string>;
  get(oid: string): SnmpVarbind | undefined;
  num(oid: string): number | null;
  text(oid: string): string | null;
  has(oid: string): boolean;
  set(oid: string, vb: SnmpVarbind): void;
}

class SnmpTableImpl implements SnmpTable {
  readonly map = new Map<string, SnmpVarbind>();
  readonly missing = new Set<string>();
  get(oid: string): SnmpVarbind | undefined {
    const vb = this.map.get(oid);
    return isMissingVb(vb) ? undefined : vb;
  }
  has(oid: string): boolean {
    return this.get(oid) !== undefined;
  }
  num(oid: string): number | null {
    const vb = this.get(oid);
    return vb && vb.value !== null ? vb.value : null;
  }
  text(oid: string): string | null {
    const vb = this.get(oid);
    return vb ? vb.text ?? null : null;
  }
  set(oid: string, vb: SnmpVarbind): void {
    this.map.set(oid, vb);
    // A v2c "no such instance" is an answer too — and a missing OID all the same.
    if (isMissingVb(vb)) this.missing.add(oid);
    else this.missing.delete(oid);
  }
}

/* ------------------------------------------------------------------ *
 * OIDs
 */

export const oid = (...arcs: Array<string | number>): string => arcs.join('.');

export const MIB = {
  sysDescr: oid(1, 3, 6, 1, 2, 1, 1, 1, 0),
  sysObjectID: oid(1, 3, 6, 1, 2, 1, 1, 2, 0),
  sysName: oid(1, 3, 6, 1, 2, 1, 1, 5, 0),
  hrDeviceDescr: oid(1, 3, 6, 1, 2, 1, 25, 3, 2, 1, 3, 1),
  hrDeviceStatus: oid(1, 3, 6, 1, 2, 1, 25, 3, 2, 1, 5, 1),
  hrPrinterStatus: oid(1, 3, 6, 1, 2, 1, 25, 3, 5, 1, 1, 1),
  hrPrinterDetectedErrorState: oid(1, 3, 6, 1, 2, 1, 25, 3, 5, 1, 2, 1),
  /** RFC 3805 columns: the serial is 17 (`prtGeneralSerialNumberLegacy` is the
   *  RFC 1759 column 4) and the default input is 6 — not 2 and 8, which are
   *  the localisation and the default marker. */
  prtGeneralSerialNumber: oid(1, 3, 6, 1, 2, 1, 43, 5, 1, 1, 17, 1),
  prtGeneralSerialNumberLegacy: oid(1, 3, 6, 1, 2, 1, 43, 5, 1, 1, 4, 1),
  prtInputDefaultIndex: oid(1, 3, 6, 1, 2, 1, 43, 5, 1, 1, 6, 1),
  prtInput: oid(1, 3, 6, 1, 2, 1, 43, 8, 2, 1),
  prtMarkerSupplies: oid(1, 3, 6, 1, 2, 1, 43, 11, 1, 1),
  prtMarkerLifeCount: oid(1, 3, 6, 1, 2, 1, 43, 10, 2, 1, 4, 1, 1),
  prtAlert: oid(1, 3, 6, 1, 2, 1, 43, 3, 1, 1),
  prtConsoleDisplayBufferText: oid(1, 3, 6, 1, 2, 1, 43, 16, 5, 1, 2, 1),
} as const;

/** Column numbers per layout. RFC 3805 is the current Printer-MIB; RFC
 *  1759 kept `prtInputFeedDimUnit` (shifting the input columns after it)
 *  and placed `prtMarkerSuppliesColorantIndex` last. */
const INPUT_COLS = {
  'rfc3805': { type: 2, dimUnit: 3, probe: 4, feedChosen: 6, xfeedChosen: 7, capacityUnit: 8, max: 9, level: 10, status: 11, mediaName: 12, name: 13, description: 18 },
  'rfc1759': { type: 2, dimUnit: 3, probe: 4, feedChosen: 7, xfeedChosen: 8, capacityUnit: 9, max: 10, level: 11, status: 12, mediaName: 13, name: 14, description: 19 },
} as const;
const SUPPLY_COLS = {
  'rfc3805': { colorant: 3, probe: 4, type: 5, description: 6, unit: 7, max: 8, level: 9 },
  'rfc1759': { colorant: 9, probe: 4, type: 4, description: 5, unit: 6, max: 7, level: 8 },
} as const;
const ALERT_COLS = { severity: 2, training: 3, group: 4, groupIndex: 5, location: 6, code: 7, description: 8 } as const;

export type MibLayout = keyof typeof INPUT_COLS;

/**
 * Which column numbering the agent uses. The probe column is a dimension
 * in 3805 (thousands of units, or -1…-3) and a unit enum in 1759 (3 or 4);
 * the supplies probe is a class (≤ 4) in 3805 and a type (≥ 3, toner is 3,
 * ink 5…) in 1759.
 */
export function detectInputLayout(probe: number | null): MibLayout {
  return probe !== null && probe >= 1 && probe <= 20 ? 'rfc1759' : 'rfc3805';
}
export function detectSupplyLayout(probe: number | null): MibLayout {
  return probe !== null && probe >= 5 ? 'rfc1759' : 'rfc3805';
}

/* ------------------------------------------------------------------ *
 * Result shape
 */

export type SupplyType = 'toner' | 'wasteToner' | 'ink' | 'inkCartridge' | 'wasteInk' | 'opc' | 'developer' | 'fuser' | 'transferUnit' | 'cleanerUnit' | 'fuserOil' | 'other';
export type SupplyColor = 'K' | 'C' | 'M' | 'Y' | 'other';

export interface MibSupply {
  index: number;
  /** What the printer calls it ("Toner Cartridge Cyan", "Black Cartridge HP W1370A"). */
  name: string;
  type: SupplyType;
  color: SupplyColor;
  /** 0–100, or null when the printer reports no usable level. */
  percent: number | null;
  level: number | null;
  max: number | null;
  /** A consumed supply, or a receptacle that fills (waste toner box). */
  receptacle: boolean;
}

export interface MibTray {
  index: number;
  name: string;
  /** Media as the printer names it (IPP: PWG media size; SNMP: prtInputMediaName). */
  media: string | null;
  /** Portrait [w, h] in mm when the printer reports a size. */
  dimsMm: [number, number] | null;
  /** 0–100 of the stated capacity, or null (capacity / level unknown, or "-3" partial). */
  percent: number | null;
  capacity: number | null;
  level: number | null;
  /** Unit of capacity / level: sheets, percent… */
  capacityUnit: string | null;
  status: {
    available: boolean;
    nonCritical: boolean;
    critical: boolean;
    offline: boolean;
    transitioning: boolean;
    /** Raw sub-unit status word (SNMP); null when the printer gave none. */
    raw: number | null;
  };
  type: string | null;
}

export interface MibAlert {
  index: number;
  severity: 'critical' | 'warning' | 'info';
  /** Sub-unit the alert is about (input, markerSupplies, cover…). */
  group: string;
  groupIndex: number | null;
  /** Printer-MIB alert code name, or the IPP alert code. */
  code: string | null;
  /** The printer's own words (KM puts its trouble code here). */
  description: string;
}

export type MibState = 'idle' | 'printing' | 'warmup' | 'offline' | 'unknown';

export interface PrinterMibStatus {
  source: 'snmp' | 'ipp';
  /** Vendor family by sysObjectID / queue name: epson, konica-minolta, hp… */
  vendor: string | null;
  model: string | null;
  serial: string | null;
  description: string | null;
  /** sysObjectID as dotted text (SNMP) — the certain vendor fingerprint. */
  sysObjectID: string | null;
  state: MibState;
  /** `hrPrinterDetectedErrorState` bits (SNMP) or the IPP state reasons, as the keys of ERROR_BITS. */
  errorBits: string[];
  /** The printer's own state-reason keywords (IPP). */
  reasons: string[];
  supplies: MibSupply[];
  trays: MibTray[];
  /** Index into `trays` of the default input, when the printer names one. */
  defaultTray: number | null;
  alerts: MibAlert[];
  display: string | null;
  /** Pages printed (prtMarkerLifeCount). */
  pages: number | null;
  /** Unprintable margins of the ready media (IPP media-col-ready), mm. */
  marginsMm: { top: number; bottom: number; left: number; right: number } | null;
  layout: MibLayout | null;
}

/* ------------------------------------------------------------------ *
 * Display-name tables (every value a literal — the static i18n guard)
 */

export const SUPPLY_TYPE_LABEL: Record<SupplyType, string> = {
  toner: 'Toner', wasteToner: 'Waste toner', ink: 'Ink', inkCartridge: 'Ink cartridge', wasteInk: 'Waste ink',
  opc: 'Drum (OPC)', developer: 'Developer', fuser: 'Fusing unit', transferUnit: 'Transfer unit', cleanerUnit: 'Cleaning unit', fuserOil: 'Fuser oil', other: 'Supply',
};

/** prtMarkerSuppliesType (RFC 3805). */
const SUPPLY_TYPES: Record<number, SupplyType> = {
  3: 'toner', 4: 'wasteToner', 5: 'ink', 6: 'inkCartridge', 7: 'other', 8: 'wasteInk', 9: 'opc', 10: 'developer',
  11: 'fuserOil', 14: 'other', 15: 'fuser', 18: 'cleanerUnit', 19: 'other', 20: 'transferUnit', 21: 'toner',
};

/** hrPrinterDetectedErrorState bits (RFC 2790) → the status tool's issue ids. */
export const ERROR_BITS = [
  'lowPaper', 'noPaper', 'lowToner', 'noToner', 'doorOpen', 'jammed', 'offline', 'serviceRequested',
  'inputTrayMissing', 'outputTrayMissing', 'markerSupplyMissing', 'outputNearFull', 'outputFull', 'inputTrayEmpty', 'overduePreventMaint',
] as const;
export type ErrorBit = typeof ERROR_BITS[number];

export const ERROR_BIT_LABEL: Record<ErrorBit, string> = {
  lowPaper: 'Paper low', noPaper: 'Out of paper', lowToner: 'Toner low', noToner: 'No toner', doorOpen: 'Cover or door open',
  jammed: 'Paper jam', offline: 'Offline', serviceRequested: 'Service requested', inputTrayMissing: 'Paper tray missing',
  outputTrayMissing: 'Output tray missing', markerSupplyMissing: 'Toner or ink cartridge missing', outputNearFull: 'Output tray almost full',
  outputFull: 'Output tray full', inputTrayEmpty: 'Paper tray empty', overduePreventMaint: 'Maintenance overdue',
};

export const HR_PRINTER_STATE: Record<number, MibState> = { 1: 'unknown', 2: 'unknown', 3: 'idle', 4: 'printing', 5: 'warmup' };

export const ALERT_GROUP_LABEL: Record<number, string> = {
  1: 'Other', 3: 'Storage', 4: 'Device', 5: 'Printer', 6: 'Cover', 7: 'Language', 8: 'Paper feed', 9: 'Output', 10: 'Marker',
  11: 'Supplies', 12: 'Colour', 13: 'Media path', 14: 'Interface', 15: 'Interpreter', 16: 'Display', 17: 'Lights', 18: 'Alerts',
};

/** prtAlertCode (RFC 3805) — the generic sub-unit codes and the group-specific ones a status tool meets. */
export const ALERT_CODE_LABEL: Record<number, string> = {
  1: 'Other', 2: 'Unknown', 3: 'Cover open', 4: 'Cover closed', 5: 'Interlock open', 7: 'Configuration changed', 8: 'Paper jam',
  9: 'Unit missing', 10: 'Unit near its end of life', 11: 'Unit at its end of life', 12: 'Supply almost empty', 13: 'Supply empty',
  14: 'Receptacle almost full', 15: 'Receptacle full', 16: 'Near limit', 17: 'At limit', 18: 'Unit opened', 22: 'Unit offline',
  23: 'Power save', 24: 'Warming up', 29: 'Recoverable failure', 30: 'Unrecoverable failure', 34: 'Memory exhausted',
  35: 'Under temperature', 36: 'Over temperature', 501: 'Door open', 502: 'Door closed', 507: 'Ready to print',
  801: 'Paper tray missing', 807: 'Paper supply low', 808: 'Paper supply empty', 809: 'Paper change requested', 810: 'Manual feed requested',
  813: 'Cannot feed the selected size', 901: 'Output tray missing', 902: 'Output tray almost full', 903: 'Output tray full',
  1001: 'Fuser under temperature', 1002: 'Fuser over temperature', 1005: 'Adjusting print quality',
  1101: 'Toner empty', 1102: 'Ink empty', 1104: 'Toner almost empty', 1105: 'Ink almost empty', 1107: 'Waste toner almost full',
  1109: 'Waste toner full', 1110: 'Waste ink full', 1111: 'Drum near its end of life', 1112: 'Drum at its end of life',
  1113: 'Developer almost empty', 1114: 'Developer empty', 1115: 'Toner cartridge missing',
  1301: 'Media path: tray missing', 1302: 'Media path: tray almost full', 1303: 'Media path: tray full', 1509: 'Complex page',
};

export const INPUT_TYPE_LABEL: Record<number, string> = {
  1: 'Other', 2: 'Unknown', 3: 'Removable tray', 4: 'Fixed tray', 5: 'Manual feed', 6: 'Roll', 7: 'Fanfold',
};

export const CAPACITY_UNIT_LABEL: Record<number, string> = {
  1: 'Other', 2: 'Unknown', 3: 'ten-thousandths of an inch', 4: 'micrometres', 7: 'impressions', 8: 'sheets', 11: 'hours',
  12: 'thousandths of an ounce', 13: 'tenths of a gram', 16: 'feet', 17: 'metres', 18: 'items', 19: 'percent',
};

/** Supply share at or below this is low; zero is empty (matches the Epson ink rule). */
export const SUPPLY_LOW_PERCENT = 10;
/** Waste receptacle at or above this share is nearly full. */
export const RECEPTACLE_HIGH_PERCENT = 90;

/** Colour word out of a supply description. */
export function supplyColor(description: string, type: SupplyType): SupplyColor {
  const d = description.toLowerCase();
  if (type === 'wasteToner' || type === 'wasteInk') return 'other';
  if (/\bblack\b/.test(d)) return 'K';
  if (/\bcyan\b/.test(d)) return 'C';
  if (/\bmagenta\b/.test(d)) return 'M';
  if (/\byellow\b/.test(d)) return 'Y';
  // Model-number colour letters ("TN-322C", "TNP-48M") and bare tokens.
  const token = /\b([kcmy])\b|(?:[-_ ]|^)([kcmy])(?:[-_ ]|$)|[a-z]{2,4}[-_]?\d{3,4}([kcmy])\b/i.exec(description);
  if (token) return (token[1] ?? token[2] ?? token[3])!.toUpperCase() as SupplyColor;
  return 'other';
}

/** A supply's class when the printer says only "other" (or names a part the
 *  type column mislabels): what the description calls it. The order matters
 *  — a bizhub's "Waste Toner Box" is waste before it is toner. */
export function inferSupplyType(description: string, type: SupplyType): SupplyType {
  const d = description.toLowerCase();
  const waste = /waste/.test(d);
  if (waste) return /ink/.test(d) && !/toner/.test(d) ? 'wasteInk' : 'wasteToner';
  if (type !== 'other') return type;
  if (/drum|opc|photoconductor|imaging unit|image unit/.test(d)) return 'opc';
  if (/develop/.test(d)) return 'developer';
  if (/fus/.test(d)) return 'fuser';
  if (/transfer/.test(d)) return 'transferUnit';
  if (/clean/.test(d)) return 'cleanerUnit';
  if (/ink/.test(d)) return 'ink';
  if (/toner/.test(d)) return 'toner';
  return type;
}

export const SUPPLY_COLORS: Record<SupplyColor, string> = {
  K: '#1f1f1f', C: '#19b5e6', M: '#e6328f', Y: '#f5d000', other: '#8a8a8a',
};

/** Bits that are set in an OCTET STRING carrying BITS (bit 0 = the high bit of byte 0). */
export function decodeBits(hex: string | null | undefined, count: number): number[] {
  const out: number[] = [];
  if (!hex) return out;
  for (let i = 0; i < count; i++) {
    const byte = parseInt(hex.slice(Math.floor(i / 8) * 2, Math.floor(i / 8) * 2 + 2), 16);
    if (Number.isFinite(byte) && (byte >> (7 - (i % 8))) & 1) out.push(i);
  }
  return out;
}

/** Sub-unit status word → flags (PrtSubUnitStatusTC). */
export function subUnitStatus(raw: number | null): MibTray['status'] {
  if (raw === null || !Number.isFinite(raw)) {
    return { available: true, nonCritical: false, critical: false, offline: false, transitioning: false, raw };
  }
  const availability = raw & 0x7;
  return {
    available: availability === 0 || availability === 2 || availability === 4 || availability === 6,
    nonCritical: (raw & 0x8) !== 0,
    critical: (raw & 0x10) !== 0,
    offline: (raw & 0x20) !== 0,
    transitioning: (raw & 0x40) !== 0,
    raw,
  };
}

/** A PWG self-describing media size ("iso_a4_210x297mm", "na_letter_8.5x11in") → portrait mm. */
export function mediaNameToMm(name: string | null | undefined): [number, number] | null {
  const m = /(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)(mm|in)$/i.exec(name ?? '');
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  const k = m[3]!.toLowerCase() === 'in' ? 25.4 : 1;
  return [Math.round(w * k * 100) / 100, Math.round(h * k * 100) / 100];
}

/** The usual PWG names as people say them. */
export function prettyMediaName(name: string | null | undefined): string | null {
  if (!name) return null;
  const known: Record<string, string> = {
    'iso_a4_210x297mm': 'A4', 'iso_a3_297x420mm': 'A3', 'iso_a5_148x210mm': 'A5', 'iso_a6_105x148mm': 'A6',
    'na_letter_8.5x11in': 'Letter', 'na_legal_8.5x14in': 'Legal', 'na_foolscap_8.5x13in': 'Foolscap', 'na_index-4x6_4x6in': '4×6 in',
    'na_index-5x7_5x7in': '5×7 in', 'jis_b4_257x364mm': 'B4 (JIS)', 'jis_b5_182x257mm': 'B5 (JIS)', 'iso_b5_176x250mm': 'B5 (ISO)',
    'iso_c5_162x229mm': 'Envelope C5', 'iso_dl_110x220mm': 'Envelope DL', 'na_number-10_4.125x9.5in': 'Envelope #10',
    'om_postcard_100x148mm': 'Postcard 100×148', 'na_executive_7.25x10.5in': 'Executive', 'iso_b4_250x353mm': 'B4 (ISO)',
  };
  const base = name.replace(/^_(\d+x\d+(?:mm|in)|custom-.*)$/, '');
  if (known[base]) return known[base];
  const mm = mediaNameToMm(name);
  if (mm) return `${mm[0]}×${mm[1]} mm`;
  return name;
}

/** Percent of a supply / tray from level and max, or the level itself when the unit is percent. */
export function percentOf(level: number | null, max: number | null, unit: number | null): number | null {
  if (level === null || level < 0) return null;
  if (unit === 19) return Math.min(100, level);
  if (max !== null && max > 0) return Math.max(0, Math.min(100, Math.round((level / max) * 100)));
  return null;
}

/** The `SN:` / `S:` serial in an IEEE-1284 device ID, and `MDL:` / `DES:` with it. */
export function parseDeviceId(id: string | null | undefined): { serial: string | null; model: string | null; description: string | null } {
  const out = { serial: null as string | null, model: null as string | null, description: null as string | null };
  if (!id) return out;
  for (const part of id.split(';')) {
    const m = /^([A-Z]{1,4}):(.*)$/.exec(part.trim());
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'SN' || key === 'S') out.serial ??= value.trim();
    else if (key === 'MDL') out.model = value.trim();
    else if (key === 'DES') out.description = value.trim();
  }
  return out;
}

/** Vendor family from a sysObjectID (enterprise arc) — the certain fingerprint. */
export function vendorFromSysObjectID(sysObjectID: string | null | undefined): string | null {
  if (!sysObjectID) return null;
  const m = /^1\.3\.6\.1\.4\.1\.(\d+)/.exec(sysObjectID);
  const enterprise = m ? Number(m[1]) : null;
  const byEnterprise: Record<number, string> = { 1248: 'epson', 11: 'hp', 18334: 'konica-minolta', 1602: 'canon', 2435: 'brother', 641: 'lexmark', 367: 'ricoh', 2579: 'kyocera', 1347: 'kyocera', 2365: 'samsung' };
  return enterprise !== null ? byEnterprise[enterprise] ?? null : null;
}

/** A Konica Minolta trouble code ("C0202", "C-0202", "CD25") in alert / display text. */
export function findTroubleCode(text: string | null | undefined): string | null {
  const m = /\bC-?([0-9A-F]{4})\b/i.exec(text ?? '');
  return m ? `C-${m[1]!.toUpperCase()}` : null;
}

/* ------------------------------------------------------------------ *
 * SNMP read
 */

/** Rows read per table: a bizhub lists 17 supplies — four toners, drums and developers per colour, fusing unit, transfer belt, filter. */
const MAX_SUPPLY_ROWS = 24;
const MAX_TRAY_ROWS = 12;
const MAX_ALERT_ROWS = 8;
const MAX_DISPLAY_ROWS = 4;

function emptyStatus(source: PrinterMibStatus['source']): PrinterMibStatus {
  return {
    source, vendor: null, model: null, serial: null, description: null, sysObjectID: null, state: 'unknown', errorBits: [], reasons: [],
    supplies: [], trays: [], defaultTray: null, alerts: [], display: null, pages: null, marginsMm: null, layout: null,
  };
}

/**
 * Read the Printer-MIB of one printer: identity and state, supplies,
 * trays, display and alerts — four batches, each tolerant of missing OIDs.
 * Throws when the printer does not answer at all; an answer that carries
 * nothing usable comes back as `null`.
 */
export async function readPrinterMib(host: string, opts: NetworkOptions = {}): Promise<PrinterMibStatus | null> {
  const t0 = Date.now();
  const head = await snmpGetAll(host, [
    MIB.sysDescr, MIB.sysObjectID, MIB.sysName, MIB.hrDeviceDescr, MIB.hrDeviceStatus, MIB.hrPrinterStatus, MIB.hrPrinterDetectedErrorState,
    MIB.prtGeneralSerialNumber, MIB.prtGeneralSerialNumberLegacy, MIB.prtInputDefaultIndex, MIB.prtMarkerLifeCount,
    oid(MIB.prtMarkerSupplies, SUPPLY_COLS.rfc3805.probe, 1, 1), oid(MIB.prtMarkerSupplies, SUPPLY_COLS.rfc3805.type, 1, 1),
    oid(MIB.prtInput, INPUT_COLS.rfc3805.probe, 1, 1),
  ], opts);
  // An agent that has none of the identity / state objects is no printer MIB.
  if (head.missing.size >= 11) return null;
  const out = emptyStatus('snmp');
  // Column 5 tells the supply layouts apart for certain: a number is the
  // 3805 type column, a string the 1759 description column (toner, type 3,
  // would otherwise read as the 3805 class "receptacle that fills").
  const probeType = head.get(oid(MIB.prtMarkerSupplies, SUPPLY_COLS.rfc3805.type, 1, 1));
  const supplyLayout: MibLayout = probeType && probeType.value === null && probeType.text
    ? 'rfc1759' : detectSupplyLayout(head.num(oid(MIB.prtMarkerSupplies, SUPPLY_COLS.rfc3805.probe, 1, 1)));
  const inputLayout = detectInputLayout(head.num(oid(MIB.prtInput, INPUT_COLS.rfc3805.probe, 1, 1)));
  out.layout = supplyLayout === inputLayout ? supplyLayout : 'rfc3805';

  const sc = SUPPLY_COLS[supplyLayout];
  const ic = INPUT_COLS[inputLayout];
  const rows = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  // The probe column (3805: the class, consumed or receptacle) is read for every row, not just the one the layout was detected on.
  const supplyOids = rows(MAX_SUPPLY_ROWS).flatMap(r => [...new Set([sc.type, sc.description, sc.unit, sc.max, sc.level, sc.colorant, sc.probe])].map(c => oid(MIB.prtMarkerSupplies, c, 1, r)));
  const inputOids = rows(MAX_TRAY_ROWS).flatMap(r => [ic.type, ic.dimUnit, ic.feedChosen, ic.xfeedChosen, ic.capacityUnit, ic.max, ic.level, ic.status, ic.mediaName, ic.name, ic.description].map(c => oid(MIB.prtInput, c, 1, r)));
  const alertOids = rows(MAX_ALERT_ROWS).flatMap(r => [ALERT_COLS.severity, ALERT_COLS.group, ALERT_COLS.groupIndex, ALERT_COLS.code, ALERT_COLS.description].map(c => oid(MIB.prtAlert, c, 1, r)));
  const displayOids = rows(MAX_DISPLAY_ROWS).map(r => oid(MIB.prtConsoleDisplayBufferText, 1, r));
  // The two table batches go out together; the small ones follow.
  const supplyColumns = [...new Set([sc.type, sc.description, sc.unit, sc.max, sc.level, sc.colorant, sc.probe])].map(c => oid(MIB.prtMarkerSupplies, c, 1));
  const inputColumns = [ic.type, ic.dimUnit, ic.feedChosen, ic.xfeedChosen, ic.capacityUnit, ic.max, ic.level, ic.status, ic.mediaName, ic.name, ic.description].map(c => oid(MIB.prtInput, c, 1));
  const alertColumns = [ALERT_COLS.severity, ALERT_COLS.group, ALERT_COLS.groupIndex, ALERT_COLS.code, ALERT_COLS.description].map(c => oid(MIB.prtAlert, c, 1));
  const [supplies, inputs, tail] = await Promise.all([
    snmpGetAll(host, supplyOids, { ...opts, columns: supplyColumns }),
    snmpGetAll(host, inputOids, { ...opts, columns: inputColumns }),
    snmpGetAll(host, [...displayOids, ...alertOids], { ...opts, columns: [oid(MIB.prtConsoleDisplayBufferText, 1), ...alertColumns] }),
  ]);
  const table = new SnmpTableImpl();
  for (const part of [head, supplies, inputs, tail]) for (const [o, vb] of part.map) table.set(o, vb);

  out.sysObjectID = table.text(MIB.sysObjectID);
  out.vendor = vendorFromSysObjectID(out.sysObjectID);
  out.description = table.text(MIB.hrDeviceDescr) ?? table.text(MIB.sysDescr);
  const sysDescr = table.text(MIB.sysDescr) ?? '';
  out.serial = (() => {
    const s = table.text(MIB.prtGeneralSerialNumber) ?? table.text(MIB.prtGeneralSerialNumberLegacy);
    if (s && /[A-Za-z]/.test(s)) return s;
    return parseDeviceId(sysDescr).serial;
  })();
  out.model = parseDeviceId(sysDescr).model ?? out.description;

  const printerState = table.num(MIB.hrPrinterStatus);
  const deviceState = table.num(MIB.hrDeviceStatus);
  const errorByte = table.get(MIB.hrPrinterDetectedErrorState)?.hex ?? null;
  out.errorBits = decodeBits(errorByte, ERROR_BITS.length).map(i => ERROR_BITS[i]!);
  out.state = deviceState === 5 ? 'offline' : (HR_PRINTER_STATE[printerState ?? -1] ?? 'unknown');
  if (out.state === 'unknown' && (out.errorBits.includes('offline'))) out.state = 'offline';
  out.pages = table.num(MIB.prtMarkerLifeCount);

  for (const r of rows(MAX_SUPPLY_ROWS)) {
    const at = (c: number) => oid(MIB.prtMarkerSupplies, c, 1, r);
    const name = table.text(at(sc.description));
    const level = table.num(at(sc.level));
    if (!name && level === null) continue;
    const type = inferSupplyType(name ?? '', SUPPLY_TYPES[table.num(at(sc.type)) ?? -1] ?? 'other');
    const max = table.num(at(sc.max));
    const unit = table.num(at(sc.unit));
    // 3805: the probe column is the class (3 = receptacle that fills, 4 = its full flag); 1759: the type is.
    const probe = table.num(at(sc.probe));
    const receptacle = supplyLayout === 'rfc3805' ? probe === 3 || probe === 4 || type === 'wasteToner' || type === 'wasteInk' : type === 'wasteToner' || type === 'wasteInk';
    out.supplies.push({
      index: r, name: name || SUPPLY_TYPE_LABEL[type], type, color: supplyColor(name ?? '', type),
      percent: percentOf(level, max, unit), level, max, receptacle,
    });
  }

  const defaultTray = table.num(MIB.prtInputDefaultIndex);
  for (const r of rows(MAX_TRAY_ROWS)) {
    const at = (c: number) => oid(MIB.prtInput, c, 1, r);
    const name = table.text(at(ic.name)) ?? table.text(at(ic.description));
    const statusRaw = table.num(at(ic.status));
    const level = table.num(at(ic.level));
    if (!name && statusRaw === null && level === null) continue;
    const capacityUnit = table.num(at(ic.capacityUnit));
    const dimUnit = table.num(at(ic.dimUnit));
    const feed = table.num(at(ic.feedChosen));
    const xfeed = table.num(at(ic.xfeedChosen));
    const toMm = (v: number | null) => (v === null || v < 0 ? null : dimUnit === 3 ? Math.round(v / 100) : dimUnit === 4 ? Math.round(v / 100) / 10 : v);
    const mediaName = table.text(at(ic.mediaName));
    const tray: MibTray = {
      index: r, name: name || `Tray ${r}`, media: mediaName, dimsMm: null,
      percent: percentOf(level, table.num(at(ic.max)), capacityUnit), capacity: table.num(at(ic.max)), level,
      capacityUnit: CAPACITY_UNIT_LABEL[capacityUnit ?? -1] ?? null, status: subUnitStatus(statusRaw),
      type: INPUT_TYPE_LABEL[table.num(at(ic.type)) ?? -1] ?? null,
    };
    const dims = [toMm(feed), toMm(xfeed)];
    if (dims[0] && dims[1]) tray.dimsMm = [Math.min(dims[0], dims[1]), Math.max(dims[0], dims[1])];
    out.trays.push(tray);
  }
  out.defaultTray = defaultTray !== null && out.trays.some(tr => tr.index === defaultTray) ? defaultTray : null;

  out.display = rows(MAX_DISPLAY_ROWS).map(r => table.text(oid(MIB.prtConsoleDisplayBufferText, 1, r)) ?? '').map(s => s.trim()).filter(Boolean).join(' · ') || null;

  for (const r of rows(MAX_ALERT_ROWS)) {
    const at = (c: number) => oid(MIB.prtAlert, c, 1, r);
    const severity = table.num(at(ALERT_COLS.severity));
    const description = table.text(at(ALERT_COLS.description)) ?? '';
    const code = table.num(at(ALERT_COLS.code));
    if (severity === null && !description && code === null) continue;
    const group = table.num(at(ALERT_COLS.group));
    out.alerts.push({
      index: r, severity: severity === 3 ? 'critical' : severity === 4 || severity === 5 ? 'warning' : 'info',
      group: ALERT_GROUP_LABEL[group ?? -1] ?? String(group ?? ''), groupIndex: table.num(at(ALERT_COLS.groupIndex)),
      code: code !== null ? ALERT_CODE_LABEL[code] ?? `code ${code}` : null, description,
    });
  }
  opts.log?.('info', `Printer-MIB: ${out.supplies.length} supplies, ${out.trays.length} trays, ${out.alerts.length} alerts (${out.layout}, ${Date.now() - t0} ms)`);
  return out;
}

/* ------------------------------------------------------------------ *
 * IPP read
 */

export interface IppValue { type: string; value: number | null; text: string | null }
export interface IppAttribute { name: string; values: IppValue[] }
export interface IppResponse { uri: string; status: number; attributes: IppAttribute[] }

/** Attributes one status read asks for; a printer answers those it has. */
export const IPP_ATTRIBUTES = [
  'printer-make-and-model', 'printer-state', 'printer-state-reasons', 'printer-up-time', 'queued-job-count', 'printer-device-id',
  'marker-names', 'marker-types', 'marker-levels', 'marker-high-levels', 'marker-low-levels', 'marker-colors',
  'media-ready', 'media-col-ready', 'printer-input-tray', 'printer-supply', 'printer-supply-description',
  'printer-alert', 'printer-alert-description', 'printer-console-description',
] as const;

export async function ippGetPrinterAttributes(host: string, opts: NetworkOptions = {}): Promise<IppResponse> {
  if (!isTauri()) throw new Error('IPP queries need the Windows desktop app.');
  const r = await callNative<IppResponse>('ipp_get_printer_attributes', {
    host, attributes: [...IPP_ATTRIBUTES], port: opts.port ?? 631, timeoutMs: opts.timeoutMs ?? 4000,
  }, async () => { throw new Error('IPP queries need the Windows desktop app.'); });
  if (!r || typeof r.status !== 'number') throw new Error('IPP: empty reply');
  return r;
}

/** IPP printer-state-reasons keywords → the detected-error bit they mean. */
const IPP_REASON_BITS: Record<string, ErrorBit> = {
  'media-empty': 'noPaper', 'media-empty-report': 'noPaper', 'media-needed': 'noPaper', 'media-low': 'lowPaper', 'media-low-report': 'lowPaper',
  'toner-low': 'lowToner', 'toner-low-report': 'lowToner', 'toner-empty': 'noToner', 'toner-empty-report': 'noToner', 'marker-supply-low': 'lowToner',
  'marker-supply-empty': 'noToner', 'marker-supply-missing': 'markerSupplyMissing', 'door-open': 'doorOpen', 'door-open-report': 'doorOpen', 'cover-open': 'doorOpen',
  'media-jam': 'jammed', 'media-jam-report': 'jammed', 'offline-report': 'offline', 'offline': 'offline', 'service-needed': 'serviceRequested', 'service-requested': 'serviceRequested',
  'input-tray-missing': 'inputTrayMissing', 'output-tray-missing': 'outputTrayMissing', 'output-area-almost-full': 'outputNearFull', 'output-full': 'outputFull',
  'output-near-full': 'outputNearFull', 'marker-waste-almost-full': 'outputNearFull', 'marker-waste-full': 'outputFull', 'preventive-maintenance-overdue': 'overduePreventMaint',
  'marker-waste-receptacle-almost-full': 'outputNearFull', 'marker-waste-receptacle-full': 'outputFull',
};
/** Reasons that mean "nothing to report". */
const IPP_NO_REASON = new Set(['none', 'no-errors', 'offline-report-going-to-active', 'paused']);

const IPP_MARKER_TYPES: Record<string, SupplyType> = {
  toner: 'toner', 'waste-toner': 'wasteToner', ink: 'ink', 'ink-cartridge': 'inkCartridge', 'waste-ink': 'wasteInk', opc: 'opc', developer: 'developer',
  fuser: 'fuser', 'transfer-unit': 'transferUnit', 'cleaner-unit': 'cleanerUnit', 'fuser-oil': 'fuserOil', 'solid-wax': 'other', 'ribbon-wax': 'other', 'waste-wax': 'other',
};

/** `type=sheetFeedAutoNonRemovableTray;maxcapacity=150;level=-3;status=0;name=tray-1;` → map. */
export function parseIppOctetCollection(text: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (text ?? '').split(';')) {
    const eq = pair.indexOf('=');
    if (eq > 0) out[pair.slice(0, eq).trim().toLowerCase()] = pair.slice(eq + 1).trim();
  }
  return out;
}

/** "tray-1" → "Tray 1", "manual" → "Manual feed", "by-pass-tray" → "Bypass tray". */
export function prettyTrayName(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = name.replace(/[_-]+/g, ' ').trim();
  const known: Record<string, string> = { auto: 'Auto', manual: 'Manual feed', 'manual feed': 'Manual feed', bypass: 'Bypass tray', 'by pass tray': 'Bypass tray', 'large capacity': 'Large-capacity tray', envelope: 'Envelope feeder', roll: 'Roll' };
  if (known[n.toLowerCase()]) return known[n.toLowerCase()]!;
  const m = /^(tray|cassette|paper tray|pf|mp|drawer)\s*(\d+)$/i.exec(n);
  if (m) return `${m[1]!.toLowerCase().startsWith('cassette') ? 'Cassette' : m[1]!.toLowerCase().startsWith('drawer') ? 'Drawer' : m[1]!.toLowerCase() === 'mp' ? 'MP Tray' : m[1]!.toLowerCase() === 'pf' ? 'PF' : 'Tray'} ${m[2]}`;
  return n.replace(/\b\w/g, c => c.toUpperCase());
}

/** Dictionary keys for the composed tray names (every key a literal — the static i18n guard). */
const NUMBERED_TRAY: Record<string, string> = { Tray: 'Tray {n}', Cassette: 'Cassette {n}', Drawer: 'Drawer {n}', PF: 'PF {n}', 'MP Tray': 'MP Tray {n}' };

/** A tray name for the UI: the composed ones ("Tray 3") go through the
 *  dictionary's "{n}" keys, every other name as it is. */
export function trayLabel(name: string, tf: (k: string, p: Record<string, string | number>) => string): string {
  const m = /^(Tray|Cassette|Drawer|PF|MP Tray) (\d+)$/.exec(name);
  const key = m ? NUMBERED_TRAY[m[1]!] : name;
  return key ? tf(key, m ? { n: Number(m[2]) } : {}) : name;
}

/**
 * Turn a Get-Printer-Attributes reply into the shared status shape. Pure —
 * the tests feed it canned replies; the UI never sees an IPP attribute.
 */
export function parseIppResponse(r: IppResponse): PrinterMibStatus {
  const out = emptyStatus('ipp');
  const get = (name: string): IppValue[] => r.attributes.find(a => a.name === name)?.values ?? [];
  const firstText = (name: string): string | null => get(name).find(v => v.text)?.text ?? null;
  const firstNum = (name: string): number | null => get(name).find(v => v.value !== null)?.value ?? null;
  out.model = firstText('printer-make-and-model');
  const id = parseDeviceId(firstText('printer-device-id'));
  out.serial = id.serial;
  out.description = id.description ?? out.model;
  if (!out.model && id.model) out.model = id.model;
  const state = firstNum('printer-state');
  // IPP knows idle / processing / stopped; "stopped" is only a fault when
  // a reason says so, and the reasons land in errorBits either way.
  out.state = state === 3 ? 'idle' : state === 4 ? 'printing'
    : state === 5 ? (get('printer-state-reasons').some(v => v.text === 'offline-report' || v.text === 'offline') ? 'offline' : 'unknown')
      : 'unknown';
  out.reasons = get('printer-state-reasons').map(v => v.text ?? '').filter(t => t && !IPP_NO_REASON.has(t));
  out.errorBits = [...new Set(out.reasons.map(reason => IPP_REASON_BITS[reason]).filter((b): b is ErrorBit => !!b))];

  const names = get('marker-names').map(v => v.text ?? '');
  const types = get('marker-types').map(v => v.text ?? '');
  const levels = get('marker-levels').map(v => v.value);
  const highs = get('marker-high-levels').map(v => v.value);
  out.supplies = names.map((name, i) => {
    const type: SupplyType = IPP_MARKER_TYPES[types[i] ?? ''] ?? 'other';
    const level = levels[i] ?? null;
    const high = highs[i] ?? null;
    return {
      index: i + 1, name: name || SUPPLY_TYPE_LABEL[type], type, color: supplyColor(name, type),
      // marker-levels count in marker-high-levels units.
      percent: percentOf(level, high, null), level, max: high, receptacle: type === 'wasteToner' || type === 'wasteInk',
    };
  });
  // Some printers expose supplies only as octet collections.
  if (out.supplies.length === 0) {
    const descriptions = get('printer-supply-description').map(v => v.text ?? '');
    out.supplies = get('printer-supply').map((v, i) => {
      const c = parseIppOctetCollection(v.text);
      const type: SupplyType = IPP_MARKER_TYPES[c.type ?? ''] ?? 'other';
      const max = Number(c.maxcapacity);
      const level = Number(c.level);
      return {
        index: i + 1, name: descriptions[i] || SUPPLY_TYPE_LABEL[type], type, color: supplyColor(c.colorantname ?? descriptions[i] ?? '', type),
        percent: level >= 0 && Number.isFinite(level) ? (Number.isFinite(max) && max > 0 ? Math.round((level / max) * 100) : level <= 100 ? level : null) : null,
        level: Number.isFinite(level) ? level : null, max: Number.isFinite(max) ? max : null, receptacle: type === 'wasteToner' || type === 'wasteInk',
      };
    });
  }

  // Ready media: one collection per loaded source, in order.
  const sources = get('media-col-ready.media-source').map(v => v.text ?? '');
  const sizes = get('media-col-ready.media-size.x-dimension').map(v => v.value);
  const sizesY = get('media-col-ready.media-size.y-dimension').map(v => v.value);
  const tops = get('media-col-ready.media-top-margin').map(v => v.value);
  const bottoms = get('media-col-ready.media-bottom-margin').map(v => v.value);
  const lefts = get('media-col-ready.media-left-margin').map(v => v.value);
  const rights = get('media-col-ready.media-right-margin').map(v => v.value);
  const ready = get('media-ready').map(v => v.text ?? '');
  const trayTables = get('printer-input-tray').map(v => parseIppOctetCollection(v.text));
  const seen = new Set<string>();
  out.trays = trayTables.map((c, i) => {
    const name = prettyTrayName(c.name) ?? `Tray ${i + 1}`;
    const key = (c.name ?? '').toLowerCase();
    const mediaAt = sources.findIndex(s => s.toLowerCase() === key);
    const media = mediaAt >= 0 ? prettyMediaName(ready[mediaAt] ?? sources[mediaAt]) : prettyMediaName(ready[i] ?? null);
    const dims = mediaAt >= 0 && sizes[mediaAt] != null && sizesY[mediaAt] != null
      ? [Math.min(sizes[mediaAt]!, sizesY[mediaAt]!) / 100, Math.max(sizes[mediaAt]!, sizesY[mediaAt]!) / 100] as [number, number]
      : mediaNameToMm(ready[mediaAt >= 0 ? mediaAt : i] ?? null);
    const max = Number(c.maxcapacity);
    const level = Number(c.level);
    const status = Number(c.status);
    seen.add(key);
    return {
      index: i + 1, name, media, dimsMm: dims, percent: level >= 0 && Number.isFinite(level) && Number.isFinite(max) && max > 0 ? Math.round((level / max) * 100) : null,
      capacity: Number.isFinite(max) && max >= 0 ? max : null, level: Number.isFinite(level) ? level : null, capacityUnit: Number.isFinite(max) && max > 0 && max < 1000 ? 'sheets' : null,
      status: subUnitStatus(Number.isFinite(status) ? status : null), type: null,
    };
  }).filter(tr => tr.name.toLowerCase() !== 'auto');
  // Ready media with no input-tray table: list the sources the media names.
  if (out.trays.length === 0) {
    out.trays = sources.flatMap((s, i) => {
      if (s.toLowerCase() === 'auto' || seen.has(s.toLowerCase())) return [];
      const dims = sizes[i] != null && sizesY[i] != null ? [Math.min(sizes[i]!, sizesY[i]!) / 100, Math.max(sizes[i]!, sizesY[i]!) / 100] as [number, number] : mediaNameToMm(ready[i]);
      return [{
        index: i + 1, name: prettyTrayName(s) ?? s, media: prettyMediaName(ready[i] ?? s), dimsMm: dims, percent: null, capacity: null, level: null, capacityUnit: null,
        status: subUnitStatus(null), type: null,
      }];
    });
  }
  const margin = (v: Array<number | null>) => v.find(x => x != null && x > 0);
  if (sources.length) {
    out.marginsMm = {
      top: (margin(tops) ?? 0) / 100, bottom: (margin(bottoms) ?? 0) / 100, left: (margin(lefts) ?? 0) / 100, right: (margin(rights) ?? 0) / 100,
    };
  }

  // The console text is the panel display (kept in `display`), not an alert; "ready" lines are none either.
  const alertTexts = get('printer-alert-description').map(v => v.text ?? '').filter(t => t && !/^(printer ?ready|ready( to print)?)$/i.test(t.trim()));
  const alertCodes = get('printer-alert').map(v => parseIppOctetCollection(v.text).code ?? v.text ?? '').filter(Boolean);
  out.display = get('printer-console-description').map(v => v.text ?? '').filter(Boolean).join(' · ') || null;
  out.alerts = [
    ...alertTexts.map((description, i) => ({
      index: i + 1, severity: 'warning' as const, group: ALERT_GROUP_LABEL[5]!, groupIndex: null,
      code: findTroubleCode(description) ? 'Trouble code' : null, description,
    })),
    ...alertCodes.filter(c => !/^printerReadyToPrint$|^other/i.test(c)).map((code, i) => ({
      index: alertTexts.length + i + 1, severity: 'info' as const, group: ALERT_GROUP_LABEL[5]!, groupIndex: null,
      code: code.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(), description: code,
    })),
  ].filter(a => a.code !== 'printerReadyToPrint');
  return out;
}

/** Read one printer over IPP; null when the printer answers but has nothing of interest. */
export async function readPrinterIpp(host: string, opts: NetworkOptions = {}): Promise<PrinterMibStatus | null> {
  const t0 = Date.now();
  const r = await ippGetPrinterAttributes(host, opts);
  if (r.status !== 0) throw new Error(`IPP status ${r.status}`);
  const out = parseIppResponse(r);
  if (!out.model && out.supplies.length === 0 && out.trays.length === 0 && out.reasons.length === 0) return null;
  opts.log?.('info', `IPP: ${out.supplies.length} supplies, ${out.trays.length} trays (${r.uri}, ${Date.now() - t0} ms)`);
  return out;
}

/** TCP ports an IPP read tries, in order: 631 (AirPrint class), then 80 — the
 *  embedded web server an MFP such as a bizhub serves IPP from. */
export const IPP_PORTS = [631, 80] as const;

/** The printer's own web page (a bizhub's Web Connection, an HP's EWS…) for a
 *  bare address or host name; null for anything that is not one, so a stray
 *  scheme or path from a queue name never ends up in a URL. */
export function printerWebUrl(host: string | null | undefined): string | null {
  const h = (host ?? '').trim();
  if (!h || !/^\[[0-9a-f:]+\](?::\d{1,5})?$|^[a-z0-9.-]+(?::\d{1,5})?$/i.test(h)) return null;
  return `http://${h}/`;
}

/**
 * The vendor-neutral network tier: SNMP first (richest), IPP when SNMP
 * stays silent or answers nothing (631, then 80). Returns which path answered.
 */

export async function readNetworkStatus(host: string, opts: NetworkOptions = {}): Promise<{ status: PrinterMibStatus; error: string | null } | null> {
  let snmpError: string | null = null;
  try {
    const mib = await readPrinterMib(host, { ...opts, timeoutMs: opts.timeoutMs ?? 1200 });
    if (mib) return { status: mib, error: null };
  } catch (e) {
    snmpError = e instanceof Error ? e.message : String(e);
  }
  // 631 is the AirPrint-class port; an MFP that serves IPP from its embedded
  // web server (a bizhub: Network → HTTP Server Setting → IPP, ON and
  // non-SSL by default) answers on 80 with the same paths. A port the caller
  // pinned is the only one asked.
  for (const port of opts.port !== undefined ? [opts.port] : IPP_PORTS) {
    try {
      const ipp = await readPrinterIpp(host, { ...opts, port });
      if (ipp) return { status: ipp, error: snmpError };
    } catch (e) {
      const ippError = e instanceof Error ? e.message : String(e);
      opts.log?.('info', `IPP port ${port}: ${ippError}`);
      snmpError = snmpError ? `${snmpError}; ${ippError}` : ippError;
    }
  }
  if (snmpError) throw new Error(snmpError);
  return null;
}
