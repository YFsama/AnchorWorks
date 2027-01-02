/**
 * EWR database.json → Epson model entries.
 *
 * One mapping for both ways the table reaches the app: the bundled snapshot
 * (scripts/gen-epson-models.mjs imports this file) and a copy downloaded at
 * run time (epsonEwrUpdate.ts). Pure functions only — nothing is imported at
 * run time, so the generator can load the file under plain Node.
 *
 * EWR — RxNaison/Epson-Waste-Reset, Apache-2.0. Field reference: the
 * DbPrinterModel / CounterSpec / CloseOp structures in include/ewr/database.h
 * and their loading in src/database.cpp.
 */
import type { EpsonFatalSlot, EpsonModelEntry, EpsonWasteCounter } from './epsonModels';

/** Where EWR publishes its database (rebuilt weekly; the file is ~4 MB). */
export const EWR_DATABASE_URL = 'https://raw.githubusercontent.com/RxNaison/Epson-Waste-Reset/main/database.json';

/** The highest database.json schema this converter was written against. */
export const EWR_SCHEMA_VERSION = 4;

/** A body larger than this is not a database. */
export const EWR_MAX_BYTES = 12 * 1024 * 1024;

export interface EwrCounterByte { addr: number; mask?: number; weight?: number }
export interface EwrCounter { desc?: string; bytes?: Array<number | EwrCounterByte>; max?: number; slot?: number }
export interface EwrPadGroup { desc?: string; kind?: string; addresses?: number[]; reset?: number[]; counters?: EwrCounter[] }
export type EwrCleanLevels = Record<string, number[]>;
export interface EwrBody {
  spec?: string;
  aliases?: string[];
  rkey?: number;
  wkey?: string;
  wkey1?: string;
  rlen?: number;
  wlen?: number;
  serial?: number[];
  mem_high?: number;
  pad_groups?: EwrPadGroup[];
  close?: Array<{ addr: number; and?: number; or?: number }>;
  report?: Array<{ key: string; addresses?: number[] }>;
  first_use?: number[];
  fatal?: Array<{ kind?: string; slot?: number; addresses?: number[] }>;
  identity?: { head_id?: number[]; net_id?: number[]; usb_id?: number[] };
  cleaning?: { clean?: EwrCleanLevels; black?: EwrCleanLevels; color?: EwrCleanLevels; charge?: EwrCleanLevels };
  addresses?: number[];
  reset?: number[];
  ink_groups?: unknown[];
  /** "jig" models live in keyless_models and are never converted. */
  access?: string;
  brand?: string;
  conflict?: boolean;
}
export interface EwrDatabase { schema_version?: number; models: Record<string, EwrBody>; specs?: Record<string, EwrBody>; keyless_models?: unknown }

/** Normalised model name for "same printer" tests: case, spaces, dashes and
 *  slashes ignored, a leading EPSON and a trailing SERIES dropped — EWR's
 *  "Epson ET-2800 Series" is the base table's "ET-2800". */
export function ewrNameKey(name: string): string {
  return String(name).toUpperCase().replace(/[\s\-_/]/g, '').replace(/^EPSON/, '').replace(/SERIES$/, '');
}

/** Splits "ET-2812/2814/2816/2818" or "Epson L18050/L18058" into full model names. */
export function expandEwrName(raw: string): string[] {
  const parts = String(raw).split('/').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return [];
  const first = parts[0].replace(/^Epson\s+/i, '');
  // A bare number ("2814") continues the first name's letter prefix ("ET-").
  const prefix = (first.match(/^[^0-9]*/) ?? [''])[0];
  return parts.map((p, idx) => {
    const q = p.replace(/^Epson\s+/i, '');
    return idx > 0 && /^[0-9]/.test(q) ? prefix + q : q;
  });
}

const ACRONYM = { cd: 'CD', r: 'R', ti: 'TI', usb: 'USB', lan: 'LAN' };

/** "total_print_cd_r_counter" → "Total print CD-R counter"; words after
 *  "counter" become a " - Suffix" ("total_print_page_counter_mono" →
 *  "Total print page counter - Mono") — the base table's spelling. */
export function humanizeReportKey(key: string): string {
  const words = String(key).split('_').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'cd' && words[i + 1] === 'r') { out.push('CD-R'); i++; continue; }
    out.push(ACRONYM[w as keyof typeof ACRONYM] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  }
  const text = out.join(' ');
  const m = /^(.* counter) (.+)$/.exec(text);
  return m ? `${m[1]} - ${m[2].charAt(0).toUpperCase()}${m[2].slice(1)}` : text;
}

function counterFromEwr(c: EwrCounter, maxAddr: number): EpsonWasteCounter | null {
  const parts: Array<{ addr: number; mask: number; weight: number }> = [];
  let plainIndex = 0;
  for (const b of c.bytes ?? []) {
    if (typeof b === 'object' && b !== null) {
      if (!Number.isInteger(b.addr) || b.addr < 0) return null;
      parts.push({ addr: b.addr, mask: b.mask ?? 255, weight: b.weight ?? 1 });
    } else {
      // A bare address list is a plain little-endian integer (EWR CounterByte).
      if (!Number.isInteger(b) || b < 0) return null;
      parts.push({ addr: b, mask: 255, weight: 256 ** plainIndex });
      plainIndex += 1;
    }
  }
  if (!parts.length) return null;
  // An address the model's frame cannot name makes the counter unreadable.
  if (parts.some(p => p.addr > maxAddr)) return null;
  const counter: EpsonWasteCounter = { oids: [...new Set(parts.map(p => p.addr))] };
  // The plain model (every byte unmasked, weights 1/256/65536…) needs no parts.
  if (parts.some((p, i) => p.mask !== 255 || p.weight !== 256 ** i)) counter.parts = parts;
  if (typeof c.max === 'number' && c.max > 0) counter.divider = Math.round(c.max * 100) / 10000;
  return counter;
}

function cleanStats(report: EwrBody['report']): Record<string, number[]> | undefined {
  const stats: Record<string, number[]> = {};
  for (const r of report ?? []) {
    if (!r?.addresses?.length || r.addresses.some(a => !Number.isInteger(a) || a < 0)) continue;
    const label = humanizeReportKey(r.key);
    // EWR lists counters least-significant byte first; the app's stats reader
    // expects the most significant byte first (epson_print_conf order).
    const addrs = [...r.addresses].reverse();
    const key = label in stats && JSON.stringify(stats[label]) !== JSON.stringify(addrs) ? `${label} (2)` : label;
    stats[key] = addrs;
  }
  return Object.keys(stats).length ? stats : undefined;
}

/** EWR lists both spellings: wkey1 is the plain key the frames Caesar-shift on
 *  the wire, wkey the shifted form. An ASCII wkey without a wkey1 still gives
 *  the plain key (each byte − 1). */
function plainWriteKey(m: EwrBody): string {
  if (typeof m.wkey1 === 'string' && m.wkey1) return m.wkey1;
  if (typeof m.wkey === 'string' && /^[\x20-\x7e]+$/.test(m.wkey)) return [...m.wkey].map(ch => String.fromCharCode(ch.charCodeAt(0) - 1)).join('');
  return '';
}

/** One resolved model body (family spec merged with the model's own keys). */
export function entryFromEwr(m: EwrBody): EpsonModelEntry {
  const rkey = m.rkey;
  if (rkey === undefined || !Number.isInteger(rkey) || rkey <= 0 || rkey > 0xffff) throw new Error('no read key');
  const read = m.rlen === 1 ? 1 : 2;
  const write = m.wlen === 1 ? 1 : 2;
  const memHigh = m.mem_high !== undefined && Number.isInteger(m.mem_high) && m.mem_high > 0 ? m.mem_high : 0x7ff;
  const entry: EpsonModelEntry = {
    readKey: [rkey & 0xff, (rkey >>> 8) & 0xff],
    writeKey: plainWriteKey(m),
    mainWaste: { oids: [] },
    rawReset: {},
    memHigh,
    source: 'ewr',
  };
  if (read !== 2 || write !== 2) entry.addrBytes = { read: read as 1 | 2, write: write as 1 | 2 };

  const rawReset: Record<string, number> = {};
  const zeroAddrs: number[] = [];
  const allAddrs: number[] = [];
  for (const g of m.pad_groups ?? []) {
    (g.addresses ?? []).forEach((a, i) => {
      const v = g.reset?.[i];
      if (a === undefined || !Number.isInteger(a) || a < 0 || v === undefined || !Number.isInteger(v) || v < 0 || v > 0xff) return;
      // Above the model's memory, or beyond what a 1-byte write frame can
      // name, the byte cannot be written (EWR: skip and warn).
      if (a > memHigh || (write === 1 && a > 0xff)) return;
      if (a in rawReset && rawReset[a] !== v) throw new Error('conflicting reset values');
      rawReset[a] = v;
      allAddrs.push(a);
      if (v === 0) zeroAddrs.push(a);
    });
  }
  entry.rawReset = rawReset;

  const counters = (m.pad_groups ?? []).flatMap(g => g.counters ?? []);
  const byDesc = (re: RegExp) => counters.find(c => re.test(c.desc ?? ''));
  const main = byDesc(/^main/i), platen = byDesc(/platen|borderless/i), third = byDesc(/counter\s*3$/i);
  const extras = counters.filter(c => c !== main && c !== platen && c !== third && /counter\s*[4-9]$/i.test(c.desc ?? ''));
  const convert = (c?: EwrCounter) => (c ? counterFromEwr(c, read === 1 ? 0xff : 0xffff) : null);
  const mainCounter = convert(main);
  // No counter definition: the pad bytes are known (they are what the reset
  // zeroes) but not their scale — the entry stays usable for reset/backup.
  entry.mainWaste = mainCounter ?? { oids: [...new Set(zeroAddrs.length ? zeroAddrs : allAddrs)] };
  const platenCounter = convert(platen);
  if (platenCounter) entry.borderlessWaste = platenCounter;
  const thirdCounter = convert(third);
  if (thirdCounter) entry.thirdWaste = thirdCounter;
  const extra = extras.map(convert).filter((c): c is EpsonWasteCounter => c !== null);
  if (extra.length) entry.extraWaste = extra;

  if (m.close?.length) {
    entry.resetCommit = {};
    for (const c of m.close) if (Number.isInteger(c.addr)) entry.resetCommit[c.addr] = c.and ?? 0xff;
  }
  const stats = cleanStats(m.report);
  if (stats) entry.stats = stats;
  if (Array.isArray(m.serial) && m.serial.length && m.serial.every(a => Number.isInteger(a))) entry.serial = m.serial;
  if (Array.isArray(m.first_use) && m.first_use.length && m.first_use.every(a => Number.isInteger(a) && a >= 0 && a <= (read === 1 ? 0xff : 0xffff))) {
    entry.firstUse = [...m.first_use].reverse();
  }
  const fatal: EpsonFatalSlot[] = [];
  for (const f of m.fatal ?? []) {
    if (!Array.isArray(f.addresses) || !f.addresses.length) continue;
    if (f.addresses.some(a => !Number.isInteger(a) || a < 0 || a > (read === 1 ? 0xff : 0xffff))) continue;
    fatal.push({ kind: f.kind ?? 'general', slot: f.slot ?? 1, oids: f.addresses });
  }
  if (fatal.length) entry.fatal = fatal;
  const id = m.identity ?? {};
  const ok = (list?: number[]) => Array.isArray(list) && list.length > 0 && list.every(a => Number.isInteger(a) && a >= 0);
  if (ok(id.head_id) || ok(id.net_id) || ok(id.usb_id)) {
    entry.identity = { ...(ok(id.head_id) ? { headId: id.head_id } : {}), ...(ok(id.net_id) ? { netId: id.net_id } : {}), ...(ok(id.usb_id) ? { usbId: id.usb_id } : {}) };
  }
  const cl = m.cleaning;
  const levels = (t?: EwrCleanLevels) => (t && typeof t === 'object' ? Object.fromEntries(Object.entries(t).filter(([, v]) => Array.isArray(v))) : undefined);
  if (cl && (cl.clean || cl.black || cl.color || cl.charge)) {
    entry.cleaning = { clean: levels(cl.clean), black: levels(cl.black), color: levels(cl.color), charge: levels(cl.charge) };
  }
  if (m.conflict === true) entry.conflict = true;
  return entry;
}

export interface EwrConvertStats {
  /** Models in the database. */
  models: number;
  /** Names the table ended up with. */
  names: number;
  /** Distinct model bodies (families share one). */
  bodies: number;
  readOnly: number;
  oneByteAddress: number;
  withoutScale: number;
  /** No read key at all — nothing can be done with these. */
  noKey: number;
  /** Left out because a model body did not make sense. */
  malformed: string[];
  conflicts: string[];
}

export interface EwrConvertResult {
  entries: Record<string, EpsonModelEntry>;
  stats: EwrConvertStats;
}

/**
 * Converts the database. Names already taken (the base table's, normalised
 * with ewrNameKey) are skipped — the base table wins where both know a
 * printer. A malformed model costs that model, never the table.
 */
export function convertEwrDatabase(db: EwrDatabase, opts: { taken?: Iterable<string> } = {}): EwrConvertResult {
  const taken = new Set([...(opts.taken ?? [])]);
  const entries: Record<string, EpsonModelEntry> = {};
  const stats: EwrConvertStats = { models: 0, names: 0, bodies: 0, readOnly: 0, oneByteAddress: 0, withoutScale: 0, noKey: 0, malformed: [], conflicts: [] };
  const bodies = new Set<EpsonModelEntry>();
  for (const [name, own] of Object.entries(db.models ?? {})) {
    if (!own || typeof own !== 'object') { stats.malformed.push(name); continue; }
    stats.models += 1;
    const m: EwrBody = own.spec ? { ...(db.specs?.[own.spec] ?? {}), ...own } : own;
    if (!m.rkey) { stats.noKey += 1; continue; }
    let entry: EpsonModelEntry;
    try {
      entry = entryFromEwr(m);
    } catch {
      stats.malformed.push(name);
      continue;
    }
    if (entry.conflict) stats.conflicts.push(name);
    const names = expandEwrName(name);
    if (!names.includes(name.replace(/^Epson\s+/i, ''))) names.unshift(name.replace(/^Epson\s+/i, ''));
    for (const a of m.aliases ?? []) names.push(...expandEwrName(a));
    for (const n of names) {
      if (n.length < 3 || !/[0-9]/.test(n)) continue;
      const k = ewrNameKey(n);
      if (taken.has(k)) continue;
      taken.add(k);
      entries[n] = entry;
      if (!bodies.has(entry)) {
        bodies.add(entry);
        if (!entry.writeKey || Object.keys(entry.rawReset).length === 0) stats.readOnly += 1;
        if (entry.addrBytes) stats.oneByteAddress += 1;
        if (entry.mainWaste.oids.length > 0 && entry.mainWaste.divider === undefined) stats.withoutScale += 1;
      }
    }
  }
  stats.names = Object.keys(entries).length;
  stats.bodies = bodies.size;
  return { entries, stats };
}

/** Structural check of a downloaded file before anything is converted. */
export function validateEwrDatabase(db: unknown): EwrDatabase {
  if (!db || typeof db !== 'object' || Array.isArray(db)) throw new Error('not a JSON object');
  const root = db as EwrDatabase;
  if (root.schema_version !== undefined && (!Number.isInteger(root.schema_version) || root.schema_version < 1)) throw new Error('unknown schema version');
  if ((root.schema_version ?? 1) > EWR_SCHEMA_VERSION) throw new Error(`schema ${root.schema_version} is newer than this build reads (${EWR_SCHEMA_VERSION})`);
  if (!root.models || typeof root.models !== 'object' || Array.isArray(root.models)) throw new Error('no models table');
  const models = Object.values(root.models);
  if (models.length < 500) throw new Error(`only ${models.length} models — not the EWR database`);
  if (!models.some(m => m && typeof m === 'object' && 'rkey' in m)) throw new Error('no model carries a read key');
  return root;
}

/** The fields the converter reads, nothing else (what gets stored). */
export function slimEwrDatabase(db: EwrDatabase): EwrDatabase {
  const slim = (b: EwrBody): EwrBody => {
    const o: EwrBody = {};
    for (const k of ['spec', 'aliases', 'rkey', 'wkey', 'wkey1', 'rlen', 'wlen', 'serial', 'mem_high', 'first_use', 'identity', 'cleaning', 'addresses', 'reset', 'conflict'] as const) {
      if (b[k] !== undefined) (o as Record<string, unknown>)[k] = b[k];
    }
    if (b.pad_groups) o.pad_groups = b.pad_groups.map(g => ({ ...(g.kind ? { kind: g.kind } : {}), addresses: g.addresses, reset: g.reset, ...(g.counters ? { counters: g.counters.map(c => ({ desc: c.desc, bytes: c.bytes, max: c.max })) } : {}) }));
    if (b.close) o.close = b.close.map(c => ({ addr: c.addr, and: c.and }));
    if (b.report) o.report = b.report.map(r => ({ key: r.key, addresses: r.addresses }));
    if (b.fatal) o.fatal = b.fatal.map(f => ({ kind: f.kind, slot: f.slot, addresses: f.addresses }));
    return o;
  };
  return {
    schema_version: db.schema_version,
    models: Object.fromEntries(Object.entries(db.models).map(([n, b]) => [n, slim(b)])),
    ...(db.specs ? { specs: Object.fromEntries(Object.entries(db.specs).map(([n, b]) => [n, slim(b)])) } : {}),
  };
}

/** Read key and plain write key of the models both tables know: a downloaded
 *  table that disagrees with the base table (epson_print_conf) is not EWR. */
export function crossCheckEwr(entries: Record<string, EpsonModelEntry>, base: Record<string, EpsonModelEntry>): { shared: number; agree: number } {
  const baseByKey = new Map<string, EpsonModelEntry>();
  for (const [n, e] of Object.entries(base)) baseByKey.set(ewrNameKey(n), e);
  let shared = 0, agree = 0;
  for (const [n, e] of Object.entries(entries)) {
    const b = baseByKey.get(ewrNameKey(n));
    if (!b) continue;
    shared += 1;
    if (b.readKey[0] === e.readKey[0] && b.readKey[1] === e.readKey[1] && (!e.writeKey || !b.writeKey || e.writeKey === b.writeKey)) agree += 1;
  }
  return { shared, agree };
}

/** EWR's FactoryPayload: the one byte the keyed factory command 0x84 carries
 *  for a cleaning. null when the model lists none, or lists 0xFF (listed
 *  where it is not known what it does). */
export function cleaningPayload(
  entry: EpsonModelEntry, action: 'clean' | 'charge', group: 'all' | 'black' | 'color' = 'all', level = 'normal',
): number | null {
  const cl = entry.cleaning;
  if (!cl) return null;
  const table = action === 'charge' ? cl.charge : group === 'black' ? cl.black : group === 'color' ? cl.color : cl.clean;
  const payload = table?.[action === 'charge' ? 'normal' : level];
  if (!payload || payload.length !== 1 || payload[0] === 0xff) return null;
  return payload[0];
}
