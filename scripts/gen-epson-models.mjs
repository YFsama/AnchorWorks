#!/usr/bin/env node
/**
 * Regenerates the Epson EEPROM model tables from the two upstream databases:
 *
 *   1. epson_print_conf (Ircama/epson_print_conf, EUPL-1.2) — the PRINTER_CONFIG
 *      table, alias and same-as entries expanded with that project's merge
 *      semantics ({**target, **self})  →  src/lib/epsonModelsData.ts (base table,
 *      loaded at startup)
 *   2. EWR database.json (RxNaison/Epson-Waste-Reset, Apache-2.0) — every model the
 *      base table lacks that has a 2-byte read key, a write key and reset addresses
 *      →  src/lib/epsonModelsEwr.ts (lazy chunk)
 *
 * Usage: node scripts/gen-epson-models.mjs <epson_print_conf.py> <database.json>
 *
 * Both inputs are read as text and data only — never imported or executed. The
 * Python literal subset of PRINTER_CONFIG is parsed by a small recursive-descent
 * reader below.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , epcPath, ewrPath] = process.argv;
if (!epcPath || !ewrPath) {
  console.error('usage: node scripts/gen-epson-models.mjs <epson_print_conf.py> <database.json>');
  process.exit(2);
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- epson_print_conf PRINTER_CONFIG ----------------------- */

function parsePrinterConfig(text) {
  const src = text.replace(/\r\n/g, '\n');
  const start = src.indexOf('    PRINTER_CONFIG = {');
  if (start < 0) throw new Error('no PRINTER_CONFIG');
  const end = src.indexOf('\n    }\n', start);
  const body = src.slice(start + '    PRINTER_CONFIG = '.length, end + 6);
  let i = 0;
  const ws = () => {
    for (;;) {
      while (i < body.length && /\s/.test(body[i])) i++;
      if (body[i] === '#') { while (i < body.length && body[i] !== '\n') i++; continue; }
      return;
    }
  };
  const string = () => {
    const q = body[i]; i++;
    let s = '';
    while (body[i] !== q) {
      if (body[i] === '\\') { i++; s += ({ n: '\n', t: '\t', '\\': '\\', '"': '"', "'": "'" })[body[i]] ?? body[i]; i++; continue; }
      s += body[i++];
    }
    i++;
    return s;
  };
  // Dict keys come out sorted (numbers numerically) so the output is stable
  // whatever order the upstream literal uses.
  const keyOrder = (keys) => keys.slice().sort((a, b) => (keys.every(k => typeof k === 'number') ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
  function value() {
    ws();
    const c = body[i];
    if (c === '{') {
      i++; const o = {}; const keys = [];
      for (;;) {
        ws(); if (body[i] === '}') { i++; break; }
        const k = value(); ws(); if (body[i] !== ':') throw new Error('key at ' + i); i++;
        o[k] = value(); keys.push(k); ws(); if (body[i] === ',') i++;
      }
      const sorted = {}; for (const k of keyOrder(keys)) sorted[k] = o[k];
      return sorted;
    }
    if (c === '[') { i++; const a = []; for (;;) { ws(); if (body[i] === ']') { i++; break; } a.push(value()); ws(); if (body[i] === ',') i++; } return a; }
    if (c === '"' || c === "'") return string();
    const m = /^(?:b|r)?["']/.exec(body.slice(i, i + 3));
    if (m) { i += m[0].length - 1; return string(); }
    const r = /^range\(\s*(0x[0-9A-Fa-f]+|\d+)\s*,\s*(0x[0-9A-Fa-f]+|\d+)\s*\)/.exec(body.slice(i));
    if (r) { i += r[0].length; return Array.from({ length: Number(r[2]) - Number(r[1]) }, (_, k) => Number(r[1]) + k); }
    const ch = /^(?:itertools\.)?chain\(/.exec(body.slice(i));
    if (ch) { i += ch[0].length; const a = []; for (;;) { ws(); if (body[i] === ')') { i++; break; } a.push(...value()); ws(); if (body[i] === ',') i++; } return a; }
    const n = /^-?(?:0x[0-9A-Fa-f]+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/.exec(body.slice(i));
    if (n) { i += n[0].length; return Number(n[0]); }
    const w = /^[A-Za-z_]+/.exec(body.slice(i));
    if (w) { i += w[0].length; if (w[0] === 'True') return true; if (w[0] === 'False') return false; if (w[0] === 'None') return null; throw new Error('word ' + w[0] + ' at ' + i); }
    throw new Error('value at ' + i + ': ' + body.slice(i, i + 40));
  }
  return value();
}

const MAPPED_EPC_FIELDS = new Set(['read_key', 'write_key', 'main_waste', 'borderless_waste', 'third_waste', 'raw_waste_reset', 'waste_reset_commit', 'stats', 'serial_number', 'alias', 'same-as']);

function entryFromEpc(m) {
  const counter = (c) => ({ oids: c.oids, divider: c.divider });
  const entry = {
    readKey: m.read_key,
    writeKey: m.write_key,
    mainWaste: counter(m.main_waste),
  };
  if (m.borderless_waste) entry.borderlessWaste = counter(m.borderless_waste);
  if (m.third_waste) entry.thirdWaste = counter(m.third_waste);
  entry.rawReset = { ...(m.raw_waste_reset ?? {}) };
  if (m.waste_reset_commit) entry.resetCommit = { ...m.waste_reset_commit };
  if (m.stats && Object.keys(m.stats).length) entry.stats = m.stats;
  if (m.serial_number) entry.serial = m.serial_number;
  entry.source = 'epson_print_conf';
  return entry;
}

function buildBase(table) {
  // expand_printer_conf order: every alias is a full copy of its model first,
  // then "same-as" models merge as {**target, **self} (own keys win). The
  // aliases of a same-as model share the merged body.
  const raw = { ...table };
  for (const [name, m] of Object.entries(table)) {
    for (const a of m.alias ?? []) if (!(a in raw)) raw[a] = m;
  }
  for (const [name, m] of Object.entries(table)) {
    const targets = Array.isArray(m['same-as']) ? m['same-as'] : m['same-as'] ? [m['same-as']] : [];
    for (const target of targets) {
      if (!(target in raw)) throw new Error(`same-as target ${target} of ${name} missing`);
      const merged = { ...raw[target], ...m };
      raw[name] = merged;
      for (const a of m.alias ?? []) raw[a] = merged;
    }
  }
  const out = {};
  const skippedFields = new Set();
  const incomplete = [];
  for (const [name, m] of Object.entries(raw)) {
    for (const k of Object.keys(m)) if (!MAPPED_EPC_FIELDS.has(k)) skippedFields.add(k);
    // A model without write key or reset map is left to the EWR pass (which
    // may know it) rather than shipped half-usable.
    if (!m.read_key || !m.write_key || !m.main_waste || !m.raw_waste_reset) { incomplete.push(name); continue; }
    out[name] = entryFromEpc(m);
  }
  return { out, skipped: [...skippedFields], incomplete };
}

/* ---------------- EWR database ------------------------------------------ */

const norm = (s) => String(s).toUpperCase().replace(/[\s\-_/]/g, '').replace(/^EPSON/, '');

/** Splits "ET-2812/2814/2816/2818" or "Epson L18050/L18058" into full model names. */
function expandEwrName(raw) {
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
function humanizeReportKey(key) {
  const words = String(key).split('_').filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'cd' && words[i + 1] === 'r') { out.push('CD-R'); i++; continue; }
    out.push(ACRONYM[w] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  }
  const text = out.join(' ');
  const m = /^(.* counter) (.+)$/.exec(text);
  return m ? `${m[1]} - ${m[2].charAt(0).toUpperCase()}${m[2].slice(1)}` : text;
}

function counterFromEwr(c) {
  const parts = [];
  let plainIndex = 0;
  for (const b of c.bytes ?? []) {
    if (typeof b === 'object' && b !== null) {
      parts.push({ addr: b.addr, mask: b.mask ?? 255, weight: b.weight ?? 1 });
    } else {
      // A bare address list is a plain little-endian integer (EWR CounterByte).
      parts.push({ addr: b, mask: 255, weight: 256 ** plainIndex });
      plainIndex += 1;
    }
  }
  const counter = { oids: [...new Set(parts.map(p => p.addr))] };
  // The plain model (every byte unmasked, weights 1/256/65536…) needs no parts.
  if (parts.some((p, i) => p.mask !== 255 || p.weight !== 256 ** i)) counter.parts = parts;
  // EWR's max is the value at 100 %; the app's divider is the value per percent.
  if (c.max > 0) counter.divider = Math.round(c.max * 100) / 10000;
  return counter;
}

function entryFromEwr(m) {
  const entry = {
    readKey: [m.rkey & 0xff, (m.rkey >>> 8) & 0xff],
    writeKey: m.wkey1,
  };
  const rawReset = {};
  const zeroAddrs = [];
  const allAddrs = [];
  for (const g of m.pad_groups ?? []) {
    (g.addresses ?? []).forEach((a, i) => {
      const v = g.reset?.[i];
      if (v === undefined) return;
      if (a in rawReset && rawReset[a] !== v) throw new Error('reset conflict');
      rawReset[a] = v;
      allAddrs.push(a);
      if (v === 0) zeroAddrs.push(a);
    });
  }
  entry.rawReset = rawReset;
  const counters = (m.pad_groups ?? []).flatMap(g => g.counters ?? []);
  const byDesc = (re) => counters.find(c => re.test(c.desc ?? ''));
  const main = byDesc(/^main/i);
  const platen = byDesc(/platen|borderless/i);
  const third = byDesc(/counter\s*3$/i);
  // No counter definition: the pad bytes are known (they are what the reset
  // zeroes) but not their scale — the entry stays usable for reset/backup.
  entry.mainWaste = main ? counterFromEwr(main) : { oids: [...new Set(zeroAddrs.length ? zeroAddrs : allAddrs)] };
  if (platen) entry.borderlessWaste = counterFromEwr(platen);
  if (third) entry.thirdWaste = counterFromEwr(third);
  const extras = counters.filter(c => c !== main && c !== platen && c !== third && /counter\s*[4-9]$/i.test(c.desc ?? ''));
  if (extras.length) entry.extraWaste = extras.map(counterFromEwr);
  if (m.close?.length) {
    entry.resetCommit = {};
    for (const c of m.close) entry.resetCommit[c.addr] = c.and ?? c.value ?? 0xff;
  }
  const stats = {};
  for (const r of m.report ?? []) {
    if (!r.addresses?.length || r.addresses.some(a => typeof a !== 'number')) continue;
    const label = humanizeReportKey(r.key);
    // EWR lists counters least-significant byte first; the app's stats reader
    // expects the most significant byte first (epson_print_conf order).
    const addrs = [...r.addresses].reverse();
    const key = label in stats && JSON.stringify(stats[label]) !== JSON.stringify(addrs) ? `${label} (2)` : label;
    stats[key] = addrs;
  }
  if (Object.keys(stats).length) entry.stats = stats;
  if (m.serial?.length) entry.serial = m.serial;
  if (m.mem_high > 0) entry.memHigh = m.mem_high;
  entry.source = 'ewr';
  return entry;
}

function buildEwr(db, baseNames) {
  const taken = new Set(Object.keys(baseNames).map(norm));
  const out = {};
  const dropped = { oneByte: [], noKey: [], noPads: [], collision: [] };
  for (const [name, own] of Object.entries(db.models ?? {})) {
    const m = { ...(own.spec ? db.specs?.[own.spec] ?? {} : {}), ...own };
    const names = expandEwrName(name);
    if (m.rlen !== 2 || m.wlen !== 2) { dropped.oneByte.push(name); continue; }
    if (!m.rkey || !m.wkey1) { dropped.noKey.push(name); continue; }
    if (!m.pad_groups?.some(g => g.addresses?.length && g.reset?.length)) { dropped.noPads.push(name); continue; }
    for (const a of m.aliases ?? []) names.push(...expandEwrName(a));
    const entry = entryFromEwr(m);
    for (const n of names) {
      if (n.length < 3 || !/[0-9]/.test(n)) continue;
      const k = norm(n);
      if (taken.has(k)) { dropped.collision.push(n); continue; }
      taken.add(k);
      out[n] = entry;
    }
  }
  return { out, dropped };
}

/* ---------------- emission ---------------------------------------------- */

const q = (s) => JSON.stringify(String(s));

function counterLit(c) {
  const parts = [`oids: [${c.oids.join(', ')}]`];
  if (c.divider !== undefined) parts.push(`divider: ${c.divider}`);
  if (c.parts) parts.push(`parts: [${c.parts.map(p => `{ addr: ${p.addr}, mask: ${p.mask}, weight: ${p.weight} }`).join(', ')}]`);
  return `{ ${parts.join(', ')} }`;
}

function entryLit(e) {
  const parts = [`readKey: [${e.readKey.join(', ')}]`, `writeKey: ${q(e.writeKey)}`, `mainWaste: ${counterLit(e.mainWaste)}`];
  if (e.borderlessWaste) parts.push(`borderlessWaste: ${counterLit(e.borderlessWaste)}`);
  if (e.thirdWaste) parts.push(`thirdWaste: ${counterLit(e.thirdWaste)}`);
  if (e.extraWaste) parts.push(`extraWaste: [${e.extraWaste.map(counterLit).join(', ')}]`);
  parts.push(`rawReset: { ${Object.entries(e.rawReset).map(([a, v]) => `${a}: ${v}`).join(', ')} }`);
  if (e.resetCommit) parts.push(`resetCommit: { ${Object.entries(e.resetCommit).map(([a, v]) => `${a}: ${v}`).join(', ')} }`);
  if (e.stats) parts.push(`stats: { ${Object.entries(e.stats).map(([k, v]) => `${q(k)}: [${v.join(', ')}]`).join(', ')} }`);
  if (e.serial) parts.push(`serial: [${e.serial.join(', ')}]`);
  if (e.memHigh) parts.push(`memHigh: ${e.memHigh}`);
  parts.push(`source: ${q(e.source)}`);
  return parts.join(', ');
}

function emitTable({ header, exportName, entries }) {
  const bodies = [];
  const bodyIndex = new Map();
  const lines = [];
  for (const n of Object.keys(entries).sort()) {
    const lit = entryLit(entries[n]);
    if (!bodyIndex.has(lit)) { bodyIndex.set(lit, bodies.length); bodies.push(lit); }
    lines.push(`  ${q(n)}: B${bodyIndex.get(lit)},`);
  }
  const out = [header, `import type { EpsonModelEntry } from './epsonModels';`, ''];
  bodies.forEach((b, i) => out.push(`const B${i}: EpsonModelEntry = { ${b} };`));
  out.push('', `export const ${exportName}: Record<string, EpsonModelEntry> = {`, ...lines, '};', '');
  return out.join('\n');
}

/* ---------------- main --------------------------------------------------- */

const table = parsePrinterConfig(readFileSync(epcPath, 'utf8'));
const base = buildBase(table);
const ewr = buildEwr(JSON.parse(readFileSync(ewrPath, 'utf8')), base.out);

const baseHeader = `/**
 * Epson EEPROM model database — base table. GENERATED by
 * scripts/gen-epson-models.mjs from the PRINTER_CONFIG table of
 * epson_print_conf (Ircama/epson_print_conf, EUPL-1.2,
 * https://github.com/Ircama/epson_print_conf); do not edit by hand.
 *
 * Every alias is a full copy of its model; "same-as" models merge as
 * {**target, **self}. Identical bodies are shared through the B* constants.
 * Field reference: epsonModels.ts.
 */`;

const ewrHeader = `/**
 * Epson EEPROM model database — extended table. GENERATED by
 * scripts/gen-epson-models.mjs from database.json of EWR
 * (RxNaison/Epson-Waste-Reset, Apache-2.0,
 * https://github.com/RxNaison/Epson-Waste-Reset): every model the base table
 * lacks that has a 2-byte read key, a write key and reset addresses. Loaded on
 * demand (ensureEpsonModelDatabase) — never imported at startup.
 *
 * readKey = the little-endian bytes of EWR's rkey; writeKey = wkey1 (plain —
 * the +1 Caesar shift is applied on the wire); rawReset = every pad group's
 * addresses/reset pairs; resetCommit = the "close" AND masks; a counter with
 * no "max" keeps only its addresses (scale unknown, no percentage); divider is
 * EWR's max / 100 (the value per percent, as in epson_print_conf).
 * Field reference: epsonModels.ts.
 */`;

writeFileSync(join(root, 'src/lib/epsonModelsData.ts'), emitTable({ header: baseHeader, exportName: 'EPSON_MODELS_BASE', entries: base.out }));
writeFileSync(join(root, 'src/lib/epsonModelsEwr.ts'), emitTable({ header: ewrHeader, exportName: 'EPSON_MODELS_EWR', entries: ewr.out }));

const ewrNames = Object.keys(ewr.out);
const noScale = ewrNames.filter(n => ewr.out[n].mainWaste.divider === undefined);
console.log(`base: ${Object.keys(base.out).length} names from ${Object.keys(table).length} upstream models; incomplete (left to EWR): ${base.incomplete.join(', ') || 'none'}; unmapped upstream fields: ${base.skipped.join(', ') || 'none'}`);
console.log(`ewr: +${ewrNames.length} names (${new Set(Object.values(ewr.out)).size} distinct bodies); no scale for ${noScale.length}`);
console.log(`ewr dropped: one-byte address models ${ewr.dropped.oneByte.length}, no key ${ewr.dropped.noKey.length}, no reset addresses ${ewr.dropped.noPads.length}, name already in base ${ewr.dropped.collision.length}`);
console.log('base names:', Object.keys(base.out).sort().join(', '));
console.log('has L3250:', 'L3250' in base.out, '| L18050:', 'L18050' in ewr.out, '| ET-8550:', 'ET-8550' in ewr.out, '| L8188:', 'L8188' in ewr.out);
console.log('L18050 entry:', JSON.stringify(ewr.out['L18050']));
console.log('L3250 entry:', JSON.stringify(base.out['L3250']));
console.log('ET-2814 entry:', JSON.stringify(base.out['ET-2814']));
console.log('sample with parts:', JSON.stringify(Object.values(ewr.out).find(e => e.mainWaste.parts)));
console.log('sample with stats:', JSON.stringify(Object.values(ewr.out).find(e => e.stats && e.source === 'ewr')).slice(0, 900));
