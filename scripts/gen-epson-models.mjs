#!/usr/bin/env node
/**
 * Regenerates the Epson EEPROM model tables from the two upstream databases:
 *
 *   1. epson_print_conf (Ircama/epson_print_conf, EUPL-1.2) — the PRINTER_CONFIG
 *      table, alias and same-as entries expanded with that project's merge
 *      semantics ({**target, **self})  →  src/lib/epsonModelsData.ts (base table,
 *      loaded at startup)
 *   2. EWR database.json (RxNaison/Epson-Waste-Reset, Apache-2.0) — every model
 *      the base table lacks, converted by src/lib/epsonEwr.ts, the same code that
 *      converts a copy downloaded at run time  →  src/lib/epsonModelsEwr.ts (a
 *      lazy chunk; the app can replace it with a newer download)
 *
 * Usage: node scripts/gen-epson-models.mjs <epson_print_conf.py> <database.json>
 *
 * Both inputs are read as text and data only — never imported or executed. The
 * Python literal subset of PRINTER_CONFIG is parsed by a small recursive-descent
 * reader below. Needs Node 23.6+ (type stripping loads epsonEwr.ts as is).
 */
import { createHash } from 'node:crypto';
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

const MAPPED_EPC_FIELDS = new Set(['read_key', 'write_key', 'main_waste', 'borderless_waste', 'third_waste', 'raw_waste_reset', 'waste_reset_commit', 'stats', 'serial_number', 'printer_head_id_h', 'printer_head_id_f', 'wifi_mac_address', 'last_printer_fatal_errors', 'alias', 'same-as']);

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
  // Identity bytes (read for information, never written back) and the
  // fatal-error log, where upstream knows them.
  const headId = [...(m.printer_head_id_h ?? []), ...(m.printer_head_id_f ?? [])];
  const identity = {};
  if (headId.length) identity.headId = headId;
  if (m.wifi_mac_address?.length) identity.netId = m.wifi_mac_address;
  if (Object.keys(identity).length) entry.identity = identity;
  if (m.last_printer_fatal_errors?.length) entry.fatalLog = m.last_printer_fatal_errors;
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

/* ---------------- emission ---------------------------------------------- */

const q = (s) => JSON.stringify(String(s));
const LIST = (v) => `[${v.join(', ')}]`;

function counterLit(c) {
  const parts = [`oids: [${c.oids.join(', ')}]`];
  if (c.divider !== undefined) parts.push(`divider: ${c.divider}`);
  if (c.parts) parts.push(`parts: [${c.parts.map(p => `{ addr: ${p.addr}, mask: ${p.mask}, weight: ${p.weight} }`).join(', ')}]`);
  return `{ ${parts.join(', ')} }`;
}

function levelsLit(table) {
  return `{ ${Object.entries(table).map(([k, v]) => `${q(k)}: [${v.join(', ')}]`).join(', ')} }`;
}

function entryLit(e) {
  const parts = [`readKey: [${e.readKey.join(', ')}]`, `writeKey: ${q(e.writeKey)}`];
  if (e.addrBytes) parts.push(`addrBytes: { read: ${e.addrBytes.read}, write: ${e.addrBytes.write} }`);
  parts.push(`mainWaste: ${counterLit(e.mainWaste)}`);
  if (e.borderlessWaste) parts.push(`borderlessWaste: ${counterLit(e.borderlessWaste)}`);
  if (e.thirdWaste) parts.push(`thirdWaste: ${counterLit(e.thirdWaste)}`);
  if (e.extraWaste) parts.push(`extraWaste: [${e.extraWaste.map(counterLit).join(', ')}]`);
  parts.push(`rawReset: { ${Object.entries(e.rawReset).map(([a, v]) => `${a}: ${v}`).join(', ')} }`);
  if (e.resetCommit && Object.keys(e.resetCommit).length) parts.push(`resetCommit: { ${Object.entries(e.resetCommit).map(([a, v]) => `${a}: ${v}`).join(', ')} }`);
  if (e.stats) parts.push(`stats: { ${Object.entries(e.stats).map(([k, v]) => `${q(k)}: [${v.join(', ')}]`).join(', ')} }`);
  if (e.serial) parts.push(`serial: ${LIST(e.serial)}`);
  if (e.firstUse) parts.push(`firstUse: ${LIST(e.firstUse)}`);
  if (e.fatal) parts.push(`fatal: [${e.fatal.map(f => `{ kind: ${q(f.kind)}, slot: ${f.slot}, oids: ${LIST(f.oids)} }`).join(', ')}]`);
  if (e.fatalLog) parts.push(`fatalLog: ${LIST(e.fatalLog)}`);
  if (e.identity) parts.push(`identity: { ${Object.entries(e.identity).map(([k, v]) => `${k}: ${LIST(v)}`).join(', ')} }`);
  if (e.cleaning) parts.push(`cleaning: { ${Object.entries(e.cleaning).filter(([, v]) => v).map(([k, v]) => `${k}: ${levelsLit(v)}`).join(', ')} }`);
  if (e.memHigh) parts.push(`memHigh: ${e.memHigh}`);
  if (e.conflict) parts.push('conflict: true');
  parts.push(`source: ${q(e.source)}`);
  return parts.join(', ');
}

/** The table as TS: identical bodies (aliases, families) share one constant. */
function tableLines(entries) {
  const bodies = [];
  const bodyIndex = new Map();
  const lines = [];
  for (const n of Object.keys(entries).sort()) {
    const lit = entryLit(entries[n]);
    if (!bodyIndex.has(lit)) { bodyIndex.set(lit, bodies.length); bodies.push(lit); }
    lines.push(`  ${q(n)}: B${bodyIndex.get(lit)},`);
  }
  const out = [];
  bodies.forEach((b, i) => out.push(`const B${i}: EpsonModelEntry = { ${b} };`));
  out.push('');
  return { consts: out, lines };
}

/* ---------------- main --------------------------------------------------- */

const table = parsePrinterConfig(readFileSync(epcPath, 'utf8'));
const base = buildBase(table);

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
{
  const { consts, lines } = tableLines(base.out);
  writeFileSync(join(root, 'src/lib/epsonModelsData.ts'), [
    baseHeader, `import type { EpsonModelEntry } from './epsonModels';`, '',
    ...consts,
    `export const EPSON_MODELS_BASE: Record<string, EpsonModelEntry> = {`, ...lines, '};', '',
  ].join('\n'));
}

// The EWR half goes through the app's own converter (src/lib/epsonEwr.ts):
// the bundled snapshot and a copy downloaded at run time are built the same way.
const { convertEwrDatabase, ewrNameKey, EWR_SCHEMA_VERSION } = await import('../src/lib/epsonEwr.ts');
const ewrBytes = readFileSync(ewrPath);
const ewr = JSON.parse(ewrBytes.toString('utf8'));
const taken = new Set(Object.keys(base.out).map(ewrNameKey));
const converted = convertEwrDatabase(ewr, { taken });
const today = new Date().toISOString().slice(0, 10);
const sha256 = createHash('sha256').update(ewrBytes).digest('hex');

const ewrHeader = `/**
 * Epson EEPROM model database — extended table. GENERATED by
 * scripts/gen-epson-models.mjs from database.json of EWR
 * (RxNaison/Epson-Waste-Reset, Apache-2.0,
 * https://github.com/RxNaison/Epson-Waste-Reset): every model the base table
 * lacks that has a read key. Loaded on demand (ensureEpsonModelDatabase) —
 * never imported at startup — and replaceable by a newer download that goes
 * through the same converter (epsonEwr.ts). Field reference: epsonModels.ts.
 */`;
{
  const { consts, lines } = tableLines(converted.entries);
  const info = converted.stats;
  writeFileSync(join(root, 'src/lib/epsonModelsEwr.ts'), [
    ewrHeader, `import type { EpsonDatabaseInfo, EpsonModelEntry } from './epsonModels';`, '',
    ...consts,
    `export const EPSON_MODELS_EWR: Record<string, EpsonModelEntry> = {`, ...lines, '};', '',
    '/** SHA-256 of the database.json this snapshot was built from — a download with the same hash is the same table. */',
    `export const EWR_BUNDLED_SHA256 = '${sha256}';`, '',
    '/** Where the snapshot comes from, shown in the tool next to the model list. */',
    `export const EWR_BUNDLED_INFO: EpsonDatabaseInfo = { origin: 'bundled', date: '${today}', schemaVersion: ${ewr.schema_version ?? 'null'}, models: ${info.models}, names: ${info.names}, sha256: null };`, '',
  ].join('\n'));
}

const st = converted.stats;
console.log(`base: ${Object.keys(base.out).length} names from ${Object.keys(table).length} upstream models; incomplete (left to EWR): ${base.incomplete.join(', ') || 'none'}; unmapped upstream fields: ${base.skipped.join(', ') || 'none'}`);
console.log(`ewr: +${st.names} names (${st.bodies} distinct bodies of ${st.models} models; read-only ${st.readOnly}, one-byte address ${st.oneByteAddress}, without scale ${st.withoutScale}, no key ${st.noKey}, malformed ${st.malformed.length}, conflicts ${st.conflicts.length}); schema ${ewr.schema_version ?? 1}, converter knows ${EWR_SCHEMA_VERSION}`);
console.log('has L3250:', 'L3250' in base.out, '| L18050:', 'L18050' in converted.entries, '| ET-8550:', 'ET-8550' in converted.entries, '| L8188:', 'L8188' in converted.entries);
console.log('L18050 entry:', JSON.stringify(converted.entries['L18050']));
console.log('sample read-only:', JSON.stringify(Object.entries(converted.entries).find(([, e]) => !e.writeKey || !Object.keys(e.rawReset).length)));
console.log('sample one-byte:', JSON.stringify(Object.entries(converted.entries).find(([, e]) => e.addrBytes)).slice(0, 600));
console.log('L3250 entry:', JSON.stringify(base.out['L3250']));
