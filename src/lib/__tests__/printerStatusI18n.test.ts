import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

// The repo-wide i18n guard only insists on quote-containing t() literals; the
// printer status tool is a zh-complete feature (half of what it shows is
// diagnosis text, which is useless untranslated), so this test closes the gap
// for its own files: every key the UI hands to t()/tf(), every label table it
// renders and every parser name it shows must have a zhDict entry.
// Knowledge-base prose is covered by printerErrors.test.ts.

// Record every key printDebug.ts translates. Its dynamic details are
// translated inside the lib (t / tf at creation time), so the honest way to
// enumerate them is to drive every branch and watch the calls.
const seen = new Set<string>();
vi.mock('../i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../i18n')>();
  return {
    ...actual,
    t: (k: string) => { seen.add(k); return actual.t(k); },
    tf: (k: string, p: Record<string, string | number>) => { seen.add(k); return actual.tf(k, p); },
  };
});

import { zhDict } from '../i18n-zh';
import { ST2_ERROR_IDS, ST2_STATUS_IDS } from '../epsonMaint';
import {
  FAMILY_LABEL, HEALTH_LABEL, INK_COLORS, JOB_STATUS_BITS, PRINTER_ATTRIBUTE_BITS, PRINTER_STATUS_BITS, SEVERITY_LABEL, SOURCE_LABEL, TOOL_LABEL,
} from '../printerErrors';
import { getVirtualPrinter, PRINTER_SIM_SCENARIOS, resetVirtualPrinter, VIRTUAL_PRINTER_2_LABEL, VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_LABEL, VIRTUAL_PRINTERS } from '../printerSimulator';
import { printerStatusLabelKey } from '../systemPrinters';
import { describePrintEnvironment, runPrintSelfTest, JOB_FLAG_NAMES, SPOOLER_BIT_NAMES, type PrintDiagStep, type PrintSelfTestDeps } from '../printDebug';
import { buildEjlIdRequest, buildD4Command } from '../epsonMaint';

const here = dirname(fileURLToPath(import.meta.url));
const UI_FILES = [
  '../../components/PrinterStatusDialog.tsx',
  '../../components/PrinterStatusChip.tsx',
  '../printDebug.ts',
];

/** Decode a TS string-literal body to its runtime value (same rules as i18n.test.ts). */
function unescapeLiteral(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const c = s[i + 1];
      if (c === 'n') { out += '\n'; i++; continue; }
      if (c === 't') { out += '\t'; i++; continue; }
      out += c;
      i++;
      continue;
    }
    out += s[i];
  }
  return out;
}

/**
 * Every single- or double-quoted literal handed straight to t() or tf(), plus
 * every `label: '…'` object-literal property (tab tables rendered as t(label)).
 */
function translationLiterals(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:t|tf)\(\s*(['"])((?:[^\\]|\\.)*?)\1/g)) out.push(unescapeLiteral(m[2]!));
  for (const m of text.matchAll(/\blabel\s*:\s*(['"])((?:[^\\]|\\.)*?)\1/g)) out.push(unescapeLiteral(m[2]!));
  return out.filter(Boolean);
}

/* ---------------- printDebug fixtures: one per branch ---------------- */

type Queue = { name: string; port: string; driver: string; isDefault: boolean; isNetwork: boolean; status: string; isEpson: boolean };
const queue = (name: string, over: Partial<Queue> = {}): Queue => ({ name, port: 'USB003', driver: 'EPSON', isDefault: false, isNetwork: false, status: 'idle', isEpson: true, ...over });

const hexToBytes = (hex: string): Uint8Array => Uint8Array.from(hex.replace(/\s+/g, '').match(/.{2}/g)!.map(b => parseInt(b, 16)));
const ST2_OK = () => getVirtualPrinter().write(hexToBytes(buildD4Command('st', 1)));
const ID_OK = () => getVirtualPrinter().write(hexToBytes(buildEjlIdRequest()));
const GARBAGE = () => new Uint8Array([0x30, 0x31, 0x32, 0x33, 0x41, 0x42]);
const job = (id: number, status: number, ageMs: number) => ({
  id, document: `doc${id}`, user: '', machine: '', dataType: 'RAW', status, statusText: '', position: 1, totalPages: 1, pagesPrinted: 0,
  submittedMs: Date.now() - ageMs,
});

function deps(over: Partial<PrintSelfTestDeps> = {}): PrintSelfTestDeps {
  return {
    printer: VIRTUAL_PRINTER_ID, virtual: true, transport: 'virtual', shell: 'web',
    listPrinters: async () => ({ printers: [], error: '' }),
    spoolerStatus: async () => null,
    spoolerJobs: async () => [],
    rawTransact: async () => new Uint8Array(0),
    ...over,
  };
}

async function drivePrintDebug(): Promise<void> {
  for (const shell of ['web', 'electron', 'tauri'] as const) {
    describePrintEnvironment({ shell, defaultPrinter: 'EPSON ET-2800', queueCount: 2 }).forEach(r => seen.add(r.label));
  }
  describePrintEnvironment({ shell: 'tauri', queueCount: 0 }).forEach(r => seen.add(r.label));

  const runs: Array<Promise<PrintDiagStep[]>> = [];
  const collect = (p: Promise<PrintDiagStep[]>) => runs.push(p);

  // Virtual printer: every step passes / is info.
  collect(runPrintSelfTest(deps({ rawTransact: async (_p, hex) => getVirtualPrinter().write(hexToBytes(hex)) })));
  // Nothing selected.
  collect(runPrintSelfTest(deps({ printer: null, virtual: false })));
  // Tauri, one Epson queue, paused, bidirectional on.
  collect(runPrintSelfTest(deps({
    virtual: false, shell: 'tauri', transport: 'bare',
    listPrinters: async () => ({ printers: [queue('EPSON ET-2800 Series', { isDefault: true })], error: '' }),
    spoolerStatus: async () => ({ name: 'EPSON ET-2800 Series', port: 'USB003', driver: 'EPSON', status: PRINTER_STATUS_BITS.PAUSED, attributes: PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI, jobCount: 0, averagePpm: 0 }),
  })));
  // Tauri, several queues, informational flags, bidirectional off, unrecognised replies over d4.
  collect(runPrintSelfTest(deps({
    virtual: false, shell: 'tauri', transport: 'd4',
    listPrinters: async () => ({ printers: [queue('A'), queue('B'), queue('C')], error: '' }),
    spoolerStatus: async () => ({ name: 'A', port: 'USB003', driver: 'EPSON', status: PRINTER_STATUS_BITS.POWER_SAVE, attributes: PRINTER_ATTRIBUTE_BITS.LOCAL, jobCount: 0, averagePpm: 0 }),
    rawTransact: async () => GARBAGE(),
  })));
  // Tauri, no queues.
  collect(runPrintSelfTest(deps({
    virtual: false, shell: 'tauri', transport: 'bare',
    listPrinters: async () => ({ printers: [], error: '' }),
    spoolerStatus: async () => ({ name: 'A', port: 'USB003', driver: 'EPSON', status: PRINTER_STATUS_BITS.PRINTING, attributes: PRINTER_ATTRIBUTE_BITS.DEFAULT | PRINTER_ATTRIBUTE_BITS.SHARED | PRINTER_ATTRIBUTE_BITS.NETWORK, jobCount: 0, averagePpm: 0 }),
    rawTransact: async (_p, hex) => (hex === buildEjlIdRequest() ? ID_OK() : ST2_OK()),
  })));
  // Tauri, list error, spooler throws, raw channel and status query throw.
  collect(runPrintSelfTest(deps({
    virtual: false, shell: 'tauri', transport: 'bare',
    listPrinters: async () => ({ printers: [], error: 'EnumPrinters failed' }),
    spoolerStatus: async () => { throw new Error('OpenPrinter failed'); },
    rawTransact: async () => { throw new Error('WritePrinter failed'); },
  })));
  // Queue sanity: errored / stuck / moving, singular and plural; jobs call throws.
  const withJobs = (jobs: ReturnType<typeof job>[], over: Partial<PrintSelfTestDeps> = {}) => deps({
    virtual: false, shell: 'tauri', transport: 'bare', listPrinters: async () => ({ printers: [queue('A')], error: '' }), spoolerJobs: async () => jobs, ...over,
  });
  collect(runPrintSelfTest(withJobs([job(1, JOB_STATUS_BITS.ERROR, 60_000)])));
  collect(runPrintSelfTest(withJobs([job(1, JOB_STATUS_BITS.ERROR, 60_000), job(2, JOB_STATUS_BITS.ERROR, 60_000)])));
  collect(runPrintSelfTest(withJobs([job(1, 0, 46 * 60_000)])));
  collect(runPrintSelfTest(withJobs([job(1, 0, 46 * 60_000), job(2, 0, 46 * 60_000)])));
  collect(runPrintSelfTest(withJobs([job(1, JOB_STATUS_BITS.PRINTING, 60_000)])));
  collect(runPrintSelfTest(withJobs([job(1, JOB_STATUS_BITS.SPOOLING, 60_000), job(2, JOB_STATUS_BITS.PAUSED, 60_000)])));
  collect(runPrintSelfTest(withJobs([], { spoolerJobs: async () => { throw new Error('EnumJobs failed'); } })));

  for (const steps of await Promise.all(runs)) for (const s of steps) seen.add(s.label);
}


/** Text the status tool renders through t() — directly or via a label table. */
function statusToolKeys(): string[] {
  const keys = new Set<string>(seen);
  for (const f of UI_FILES) for (const k of translationLiterals(readFileSync(resolve(here, f), 'utf8'))) keys.add(k);
  for (const table of [SOURCE_LABEL, SEVERITY_LABEL, FAMILY_LABEL, TOOL_LABEL, HEALTH_LABEL]) {
    for (const v of Object.values(table)) keys.add(v);
  }
  for (const v of Object.keys(INK_COLORS)) keys.add(v);
  for (const v of Object.values(ST2_STATUS_IDS)) keys.add(v);
  for (const v of Object.values(ST2_ERROR_IDS)) keys.add(v);
  // Every virtual printer's picker label, and every coarse status word the
  // picker strip and the chip's list translate through printerStatusLabelKey().
  for (const v of VIRTUAL_PRINTERS) keys.add(v.label);
  keys.add(VIRTUAL_PRINTER_2_LABEL);
  for (const coarse of ['idle', 'printing', 'offline', 'paper-out', 'paper-jam', 'error', 'paused', 'unknown', 'not-a-word']) keys.add(printerStatusLabelKey(coarse));
  for (const s of PRINTER_SIM_SCENARIOS) keys.add(s.label);
  // Flag names reach t() only through describeSpoolerBits() / describeJobBits().
  for (const [, , name] of SPOOLER_BIT_NAMES) keys.add(name);
  for (const [, name] of JOB_FLAG_NAMES) keys.add(name);
  keys.add(VIRTUAL_PRINTER_LABEL);
  keys.add('Off');
  return [...keys];
}

describe('printer status tool i18n', () => {
  it('collects a substantial key set (the scanners see the files and the branches)', async () => {
    resetVirtualPrinter();
    await drivePrintDebug();
    const keys = statusToolKeys();
    expect(keys.length).toBeGreaterThan(250);
    // Spot-check that every scanner contributed.
    for (const probe of ['Runtime', 'Raw channel (@EJL ID probe)', 'Health', 'Use Printer Offline', '{n} jobs waiting for over {m} min.', 'Reply ({n} B): {hex}', 'Black', 'Idle (ready)', 'Light Magenta', 'Maintenance box near end']) {
      expect(keys, probe).toContain(probe);
    }
  });

  it('every string the status tool renders through t() has a Chinese translation', async () => {
    resetVirtualPrinter();
    await drivePrintDebug();
    const missing = statusToolKeys().filter(k => !(k in zhDict));
    expect(missing, `untranslated (${missing.length}):\n${missing.join('\n')}`).toEqual([]);
  });
});
