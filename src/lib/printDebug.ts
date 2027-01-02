/**
 * Print debugging — the "Print debug" tab of the Printer status tool.
 *
 * Three things an operator needs when a sheet comes out wrong, blank or not
 * at all, in the order they reach for them:
 *
 *  - `describePrintEnvironment` — which shell, which print transport the
 *    app picked (printer.ts's `pickPrintTransport`), the window and DPR,
 *    the default queue. The facts that decide where a print goes.
 *  - `runPrintSelfTest` — the plotter diagnostics' step list, for printing:
 *    runtime → transport → queue list → queue flags → bidirectional support
 *    → raw channel round-trip (@EJL ID probe with latency) → status query
 *    (ST2) → queue sanity. Silence is reported as info, never as a failure —
 *    many printers simply do not answer probes; only link-level errors fail.
 *  - Test pages — nozzle check, head alignment, colour bars, true-size
 *    ruler, registration marks — built as `PrintPayload`s in millimetres
 *    and sent through the SAME pipeline the Print dialog uses
 *    (`printHtmlDocument`), so what comes out of the printer is what the
 *    app would print, not a synthetic file. Nothing here ever prints on its
 *    own: the UI calls `printTestPage` from a button.
 *
 * Pure functions + injected dependencies, so everything is unit-testable
 * without a printer.
 *
 * Text the operator reads (step labels, flag names, hints) are i18n keys the
 * UI passes through `t()`; values composed at run time — step details and
 * environment values — are translated here (`t` / `tf`), the printer.ts
 * precedent, because a template like "{n} jobs in error" cannot be a key by
 * the time it reaches the component.
 */

import { pickPrintTransport, printHtmlDocument, type PrintPayload, type PrintTransport } from './printer';
import { t, tf } from './i18n';
import { getOSLabel } from './runtime';
import { appVersionLabel } from './buildInfo';
import { buildD4Command, buildEjlIdRequest, parseEjlIdReply, parseSt2Status, toHex, type EpsonTransport } from './epsonMaint';
import { isVirtualPrinter } from './printerSimulator';
import { JOB_STATUS_BITS, PRINTER_ATTRIBUTE_BITS, PRINTER_STATUS_BITS, STUCK_JOB_MS } from './printerErrors';
import type { ShellKind, SpoolerJob, SpoolerPrinterStatus, StatusPrinterList } from './printerStatus';
import { ERROR_BIT_LABEL, type PrinterMibStatus } from './printerMib';
import type { TrayList } from './printerTrays';

/* ------------------------------------------------------------------ *
 * Windows flag names — one row per bit, for the "Windows view" card.
 */

export type SpoolerBitName = [number, 'status' | 'attributes' | 'job', string];

/** Named WinSpool bits in display order (label keys). */
export const SPOOLER_BIT_NAMES: ReadonlyArray<SpoolerBitName> = [
  [PRINTER_STATUS_BITS.PAUSED, 'status', 'Paused'],
  [PRINTER_STATUS_BITS.ERROR, 'status', 'Error'],
  [PRINTER_STATUS_BITS.PENDING_DELETION, 'status', 'Being deleted'],
  [PRINTER_STATUS_BITS.PAPER_JAM, 'status', 'Paper jam'],
  [PRINTER_STATUS_BITS.PAPER_OUT, 'status', 'Paper out'],
  [PRINTER_STATUS_BITS.MANUAL_FEED, 'status', 'Manual feed'],
  [PRINTER_STATUS_BITS.PAPER_PROBLEM, 'status', 'Paper problem'],
  [PRINTER_STATUS_BITS.OFFLINE, 'status', 'Offline'],
  [PRINTER_STATUS_BITS.IO_ACTIVE, 'status', 'Transferring data'],
  [PRINTER_STATUS_BITS.BUSY, 'status', 'Busy'],
  [PRINTER_STATUS_BITS.PRINTING, 'status', 'Printing'],
  [PRINTER_STATUS_BITS.OUTPUT_BIN_FULL, 'status', 'Output bin full'],
  [PRINTER_STATUS_BITS.NOT_AVAILABLE, 'status', 'Not available'],
  [PRINTER_STATUS_BITS.WAITING, 'status', 'Waiting'],
  [PRINTER_STATUS_BITS.PROCESSING, 'status', 'Processing'],
  [PRINTER_STATUS_BITS.INITIALIZING, 'status', 'Initialising'],
  [PRINTER_STATUS_BITS.WARMING_UP, 'status', 'Warming up'],
  [PRINTER_STATUS_BITS.TONER_LOW, 'status', 'Toner low'],
  [PRINTER_STATUS_BITS.NO_TONER, 'status', 'No toner'],
  [PRINTER_STATUS_BITS.PAGE_PUNT, 'status', 'Page punt'],
  [PRINTER_STATUS_BITS.USER_INTERVENTION, 'status', 'Needs attention'],
  [PRINTER_STATUS_BITS.OUT_OF_MEMORY, 'status', 'Out of memory'],
  [PRINTER_STATUS_BITS.DOOR_OPEN, 'status', 'Cover open'],
  [PRINTER_STATUS_BITS.SERVER_UNKNOWN, 'status', 'Server unknown'],
  [PRINTER_STATUS_BITS.POWER_SAVE, 'status', 'Power save'],
  [PRINTER_STATUS_BITS.SERVER_OFFLINE, 'status', 'Print server offline'],
  [PRINTER_STATUS_BITS.DRIVER_UPDATE_NEEDED, 'status', 'Driver update needed'],
  [PRINTER_ATTRIBUTE_BITS.DEFAULT, 'attributes', 'Default printer'],
  [PRINTER_ATTRIBUTE_BITS.SHARED, 'attributes', 'Shared'],
  [PRINTER_ATTRIBUTE_BITS.NETWORK, 'attributes', 'Network connection'],
  [PRINTER_ATTRIBUTE_BITS.LOCAL, 'attributes', 'Local'],
  [PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE, 'attributes', 'Use Printer Offline'],
  [PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI, 'attributes', 'Bidirectional support'],
  [PRINTER_ATTRIBUTE_BITS.RAW_ONLY, 'attributes', 'RAW only'],
];

export const JOB_FLAG_NAMES: ReadonlyArray<[number, string]> = [
  [JOB_STATUS_BITS.PAUSED, 'Paused'],
  [JOB_STATUS_BITS.ERROR, 'Error'],
  [JOB_STATUS_BITS.DELETING, 'Being deleted'],
  [JOB_STATUS_BITS.SPOOLING, 'Spooling'],
  [JOB_STATUS_BITS.PRINTING, 'Printing'],
  [JOB_STATUS_BITS.OFFLINE, 'Waiting — printer offline'],
  [JOB_STATUS_BITS.PAPEROUT, 'Waiting — out of paper'],
  [JOB_STATUS_BITS.PRINTED, 'Printed'],
  [JOB_STATUS_BITS.DELETED, 'Deleted'],
  [JOB_STATUS_BITS.BLOCKED_DEVQ, 'Blocked by the queue'],
  [JOB_STATUS_BITS.USER_INTERVENTION, 'Needs attention'],
  [JOB_STATUS_BITS.RESTART, 'Restarting'],
];

/** Names of every set spooler flag, e.g. ['Paper jam', 'Error']. */
export function describeSpoolerBits(status: number, attributes: number): string[] {
  return [
    ...SPOOLER_BIT_NAMES.filter(([bit, where]) => where === 'status' && (status & bit) !== 0).map(([, , name]) => name),
    ...SPOOLER_BIT_NAMES.filter(([bit, where]) => where === 'attributes' && (attributes & bit) !== 0).map(([, , name]) => name),
  ];
}

/** Names of every set job flag. */
export function describeJobBits(status: number): string[] {
  return JOB_FLAG_NAMES.filter(([bit]) => (status & bit) !== 0).map(([, name]) => name);
}

/** Error-class flags: the ones that stop a print. Status and attribute words
 *  are masked separately — the bits overlap (PRINTING and WORK_OFFLINE are
 *  both 0x400), so they must never be OR-ed together. */
const BLOCKING_STATUS =
  PRINTER_STATUS_BITS.PAUSED | PRINTER_STATUS_BITS.ERROR | PRINTER_STATUS_BITS.PAPER_JAM |
  PRINTER_STATUS_BITS.PAPER_OUT | PRINTER_STATUS_BITS.PAPER_PROBLEM | PRINTER_STATUS_BITS.OFFLINE |
  PRINTER_STATUS_BITS.OUTPUT_BIN_FULL | PRINTER_STATUS_BITS.NOT_AVAILABLE | PRINTER_STATUS_BITS.USER_INTERVENTION |
  PRINTER_STATUS_BITS.OUT_OF_MEMORY | PRINTER_STATUS_BITS.DOOR_OPEN | PRINTER_STATUS_BITS.SERVER_OFFLINE |
  PRINTER_STATUS_BITS.NO_TONER;
const BLOCKING_ATTRIBUTES = PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE;

export function isBlockingSpoolerBits(status: number, attributes: number): boolean {
  return (status & BLOCKING_STATUS) !== 0 || (attributes & BLOCKING_ATTRIBUTES) !== 0;
}

/* ------------------------------------------------------------------ *
 * Environment
 */

export interface PrintEnvRow {
  id: string;
  /** i18n key of the row label. */
  label: string;
  value: string;
}

export function shellLabel(shell: ShellKind): string {
  if (shell === 'tauri') return 'Desktop app (Tauri)';
  if (shell === 'electron') return 'Electron';
  return 'Browser (PWA)';
}

export function transportLabel(transport: PrintTransport): string {
  return transport === 'native' ? 'Native print operation (PrintOperation)' : 'Hidden frame + window.print()';
}

export function describePrintEnvironment(input: { shell: ShellKind; defaultPrinter?: string | null; queueCount?: number }): PrintEnvRow[] {
  const transport = pickPrintTransport(input.shell === 'tauri');
  const rows: PrintEnvRow[] = [
    { id: 'shell', label: 'Shell', value: t(shellLabel(input.shell)) },
    { id: 'os', label: 'Operating system', value: getOSLabel() },
    { id: 'transport', label: 'Print transport', value: t(transportLabel(transport)) },
    { id: 'version', label: 'App version', value: appVersionLabel() },
  ];
  if (typeof window !== 'undefined') {
    rows.push({
      id: 'window', label: 'Window',
      value: `${window.innerWidth}×${window.innerHeight} px · ${window.devicePixelRatio}× DPR`,
    });
    rows.push({ id: 'print-api', label: 'window.print()', value: t(typeof window.print === 'function' ? 'Available' : 'Missing') });
  }
  if (input.queueCount !== undefined) rows.push({ id: 'queues', label: 'Installed print queues', value: String(input.queueCount) });
  if (input.defaultPrinter) rows.push({ id: 'default', label: 'Default printer', value: input.defaultPrinter });
  return rows;
}

/* ------------------------------------------------------------------ *
 * Self-test
 */

export interface PrintDiagStep {
  label: string;
  status: 'pass' | 'fail' | 'info';
  detail: string;
  ms?: number;
}

export interface PrintSelfTestDeps {
  /** Queue name or VIRTUAL_PRINTER_ID; null = nothing selected. */
  printer: string | null;
  virtual: boolean;
  transport: EpsonTransport;
  host?: string | undefined;
  shell: ShellKind;
  listPrinters(): Promise<StatusPrinterList>;
  spoolerStatus(printer: string): Promise<SpoolerPrinterStatus | null>;
  spoolerJobs(printer: string): Promise<SpoolerJob[]>;
  /** One RAW send + read (spooler job on Windows, simulator for the virtual printer). */
  rawTransact(printer: string, hex: string, readMs: number): Promise<Uint8Array>;
  isEpson?: boolean;
  /** The vendor-neutral network reading (Printer-MIB over SNMP, or IPP). */
  networkRead?(host: string): Promise<PrinterMibStatus | null>;
  /** The driver's paper trays (Windows). */
  driverTrays?(printer: string): Promise<TrayList | null>;
  now?: () => number;
}

/**
 * Run the printing pipeline checks in order. Each step produces a pass /
 * fail / info line; a throwing step never stops the run — the failure is
 * the step's detail. Printer silence is `info`: many models ignore probes,
 * and that alone is not a fault.
 */
export async function runPrintSelfTest(deps: PrintSelfTestDeps): Promise<PrintDiagStep[]> {
  const now = deps.now ?? (() => Date.now());
  const steps: PrintDiagStep[] = [];
  const transport = pickPrintTransport(deps.shell === 'tauri');

  steps.push({
    label: 'Runtime', status: 'pass',
    detail: `${t(shellLabel(deps.shell))} · ${t(transportLabel(transport))}`,
  });

  if (!deps.printer) {
    steps.push({ label: 'Printer', status: 'fail', detail: t('No printer selected.') });
    return steps;
  }
  steps.push({
    label: 'Printer', status: deps.virtual ? 'info' : 'pass',
    detail: deps.virtual ? t('Virtual printer — the rehearsal stand-in; nothing reaches a queue.') : deps.printer,
  });

  // Queue list
  let spooler: SpoolerPrinterStatus | null = null;
  try {
    const list = await deps.listPrinters();
    const queueCount = list.printers.filter(p => !isVirtualPrinter(p.name)).length;
    if (deps.shell !== 'tauri') {
      steps.push({ label: 'Queue list', status: 'info', detail: t('This shell cannot list print queues — the system dialog is the only picker.') });
    } else if (list.error) {
      steps.push({ label: 'Queue list', status: 'fail', detail: list.error });
    } else if (queueCount === 0) {
      steps.push({ label: 'Queue list', status: 'fail', detail: t('Windows lists no printers — install the driver or start the Print Spooler service.') });
    } else {
      steps.push({ label: 'Queue list', status: 'pass', detail: tf(queueCount === 1 ? '{n} queue installed.' : '{n} queues installed.', { n: queueCount }) });
    }
  } catch (e) {
    steps.push({ label: 'Queue list', status: 'fail', detail: (e as Error).message });
  }

  // Queue flags + bidirectional support
  try {
    spooler = await deps.spoolerStatus(deps.printer);
  } catch (e) {
    steps.push({ label: 'Queue flags', status: 'fail', detail: (e as Error).message });
  }
  if (spooler) {
    const names = describeSpoolerBits(spooler.status, spooler.attributes);
    const blocking = isBlockingSpoolerBits(spooler.status, spooler.attributes);
    // Filtered by their key names, then translated for display.
    const filtered = names.filter(n => n !== 'Default printer' && n !== 'Local' && n !== 'Bidirectional support' && n !== 'RAW only');
    const flagText = filtered.map(n => t(n)).join(', ');
    if (blocking) steps.push({ label: 'Queue flags', status: 'fail', detail: flagText });
    else if (filtered.length > 0) steps.push({ label: 'Queue flags', status: 'info', detail: flagText });
    else steps.push({ label: 'Queue flags', status: 'pass', detail: t('No blocking flags — Windows considers the queue ready.') });
    const bidi = (spooler.attributes & (PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI | PRINTER_ATTRIBUTE_BITS.NETWORK)) !== 0;
    steps.push({
      label: 'Bidirectional support', status: bidi ? 'pass' : 'info',
      detail: bidi
        ? t('Enabled — the printer can answer status and ink queries.')
        : t('Off — enable it in Printer properties → Ports → Enable bidirectional support, or ink and status queries stay silent.'),
    });
  }

  // Network: the address Windows knows, then the vendor-neutral reading.
  if (!deps.virtual) {
    if (deps.host) steps.push({ label: 'Network address', status: 'pass', detail: deps.host });
    else steps.push({ label: 'Network address', status: 'info', detail: t('No address known — a USB queue, or Windows has not discovered it. Enter the IP next to the transport to query the printer over the network.') });
    if (deps.host && deps.networkRead) {
      const tn = now();
      try {
        const mib = await deps.networkRead(deps.host);
        if (mib) {
          const trouble = mib.errorBits.length > 0 || mib.alerts.some(a => a.severity === 'critical');
          const bits = mib.errorBits.map(b => t(ERROR_BIT_LABEL[b as keyof typeof ERROR_BIT_LABEL] ?? b));
          steps.push({
            label: 'Network status (SNMP / IPP)', status: trouble ? 'fail' : 'pass', ms: now() - tn,
            detail: `${tf('{trays} trays · {supplies} supplies · {alerts} alerts · via {via}', { trays: mib.trays.length, supplies: mib.supplies.length, alerts: mib.alerts.length, via: mib.source.toUpperCase() })}${bits.length ? ` · ${bits.join(', ')}` : ''}`,
          });
        } else {
          steps.push({ label: 'Network status (SNMP / IPP)', status: 'info', ms: now() - tn, detail: t('No answer over SNMP or IPP — network status may be switched off on the printer, or the address is stale.') });
        }
      } catch (e) {
        steps.push({ label: 'Network status (SNMP / IPP)', status: 'info', ms: now() - tn, detail: (e as Error).message });
      }
    }
  }

  // Raw channel: @EJL ID probe — Epson commands go to Epson queues only.
  if (deps.isEpson === false) {
    steps.push({ label: 'Raw channel (@EJL ID probe)', status: 'info', detail: t('Skipped — Epson commands are not sent to another brand.') });
  } else {
  const t0 = now();
  try {
    const reply = await deps.rawTransact(deps.printer, buildEjlIdRequest(), 1200);
    const ms = now() - t0;
    const id = parseEjlIdReply(reply);
    if (reply.length === 0) {
      steps.push({ label: 'Raw channel (@EJL ID probe)', status: 'info', ms, detail: t('No reply — common; many models only answer over the 1284.4 handshake.') });
    } else if (id) {
      steps.push({ label: 'Raw channel (@EJL ID probe)', status: 'pass', ms, detail: id });
    } else {
      steps.push({ label: 'Raw channel (@EJL ID probe)', status: 'pass', ms, detail: tf('Reply ({n} B): {hex}', { n: reply.length, hex: toHex(reply.slice(0, 16)) }) });
    }
  } catch (e) {
    steps.push({ label: 'Raw channel (@EJL ID probe)', status: 'fail', ms: now() - t0, detail: (e as Error).message });
  }
  }

  // Status query: ST2
  if (deps.isEpson === false) {
    steps.push({ label: 'Status query (ST2)', status: 'info', detail: t('Skipped — Epson commands are not sent to another brand.') });
  } else {
  const t1 = now();
  try {
    const reply = await deps.rawTransact(deps.printer, buildD4Command('st', 1), 1500);
    const ms = now() - t1;
    const st = parseSt2Status(reply);
    if (st) {
      const ink = st.ink.map(i => `${t(i.cartridge)} ${i.level}%`).join(', ');
      const errors = st.errors.map(e => t(e)).join(', ');
      steps.push({
        label: 'Status query (ST2)', status: st.errors.length > 0 ? 'fail' : 'pass', ms,
        detail: `${t(st.status ?? '—')}${ink ? ` · ${ink}` : ''}${errors ? ` · ${errors}` : ''}`,
      });
    } else if (deps.transport !== 'd4' && !deps.virtual) {
      steps.push({ label: 'Status query (ST2)', status: 'info', ms, detail: t('No ST2 block — try the 1284.4 handshake transport, or SNMP for a network printer.') });
    } else {
      steps.push({ label: 'Status query (ST2)', status: 'info', ms, detail: reply.length === 0 ? t('No reply.') : tf('Reply not recognised ({n} B).', { n: reply.length }) });
    }
  } catch (e) {
    steps.push({ label: 'Status query (ST2)', status: 'fail', ms: now() - t1, detail: (e as Error).message });
  }
  }

  // Driver trays: what the Windows print dialog will offer
  if (deps.driverTrays) {
    try {
      const trays = await deps.driverTrays(deps.printer);
      if (trays === null) steps.push({ label: 'Paper trays (driver)', status: 'info', detail: t('Not readable in this shell — the Windows desktop build lists the driver’s trays.') });
      else if (trays.trays.length === 0) steps.push({ label: 'Paper trays (driver)', status: 'info', detail: t('The driver lists no paper trays.') });
      else steps.push({ label: 'Paper trays (driver)', status: 'pass', detail: tf(trays.trays.length === 1 ? '{n} tray · default {name}' : '{n} trays · default {name}', { n: trays.trays.length, name: trays.defaultName ?? '—' }) });
    } catch (e) {
      steps.push({ label: 'Paper trays (driver)', status: 'fail', detail: (e as Error).message });
    }
  }

  // Queue sanity
  try {
    const jobs = await deps.spoolerJobs(deps.printer);
    if (jobs.length === 0) {
      steps.push({ label: 'Queue', status: 'pass', detail: t('Empty — nothing waiting.') });
    } else {
      const nowMs = now();
      const active = (j: SpoolerJob) => (j.status & (JOB_STATUS_BITS.PRINTING | JOB_STATUS_BITS.SPOOLING | JOB_STATUS_BITS.DELETING)) !== 0;
      const stuck = jobs.filter(j => !active(j) && j.submittedMs > 0 && nowMs - j.submittedMs >= STUCK_JOB_MS).length;
      const errored = jobs.filter(j => (j.status & JOB_STATUS_BITS.ERROR) !== 0).length;
      // Singular / plural keys — Chinese collapses both into one sentence.
      if (errored > 0) steps.push({ label: 'Queue', status: 'fail', detail: tf(errored === 1 ? '{n} job in error — clear the queue.' : '{n} jobs in error — clear the queue.', { n: errored }) });
      else if (stuck > 0) steps.push({ label: 'Queue', status: 'fail', detail: tf(stuck === 1 ? '{n} job waiting for over {m} min.' : '{n} jobs waiting for over {m} min.', { n: stuck, m: Math.round(STUCK_JOB_MS / 60000) }) });
      // Jobs behind an offline or paused queue are not going anywhere, however recent they are.
      else if (spooler && isBlockingSpoolerBits(spooler.status, spooler.attributes)) {
        const paused = (spooler.status & PRINTER_STATUS_BITS.PAUSED) !== 0;
        steps.push({
          label: 'Queue', status: 'fail',
          detail: tf(jobs.length === 1 ? '{n} job waiting — the queue is {state}.' : '{n} jobs waiting — the queue is {state}.', { n: jobs.length, state: t(paused ? 'Paused' : 'Offline') }),
        });
      }
      else steps.push({ label: 'Queue', status: 'info', detail: tf(jobs.length === 1 ? '{n} job in the queue, all moving.' : '{n} jobs in the queue, all moving.', { n: jobs.length }) });
    }
  } catch (e) {
    steps.push({ label: 'Queue', status: 'fail', detail: (e as Error).message });
  }

  steps.push({
    label: 'Test page', status: 'info',
    detail: t('Use the test page buttons below — they go through the same print pipeline as the Print dialog.'),
  });
  return steps;
}

/* ------------------------------------------------------------------ *
 * Test pages — mm-unit SVG payloads for the app's own print pipeline.
 */

export type TestPageKind = 'nozzle' | 'alignment' | 'colorbars' | 'ruler' | 'registration';

export const TEST_PAGE_KINDS: ReadonlyArray<{ id: TestPageKind; label: string; hint: string }> = [
  { id: 'nozzle', label: 'Nozzle check', hint: 'Dot and line patterns per ink — clogged nozzles show as gaps.' },
  { id: 'alignment', label: 'Head alignment', hint: 'Line pairs at 0.1 mm steps — pick the straightest, run the alignment utility.' },
  { id: 'colorbars', label: 'Colour bars', hint: 'CMYK ramps and composites — check for banding, cast and missing channels.' },
  { id: 'ruler', label: 'True-size ruler', hint: '100 mm and 1 in rulers plus 10 / 25 / 50 mm squares — measure with a real ruler.' },
  { id: 'registration', label: 'Registration marks', hint: 'Crop marks and crosshairs — check print-to-cut alignment.' },
];

const PAGE_CSS = (w: number, h: number): string => `
@page { size: ${w}mm ${h}mm; margin: 10mm; }
html, body { margin: 0; padding: 0; background: white; color: #111; font-family: system-ui, sans-serif; }
.page { width: ${w - 20}mm; min-height: ${h - 20}mm; position: relative; }
svg { display: block; width: 100%; height: auto; }
`;

const A4: [number, number] = [210, 297];

/** Shared frame: title strip + the drawing area in mm. */
function pageSvg(title: string, inner: string, w = A4[0] - 20, h = A4[1] - 20): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">
<text x="0" y="4" font-size="3.2" font-weight="600">${title}</text>
<text x="0" y="7.4" font-size="2" fill="#555">Anchorworks test page · printed at actual size · measure in mm</text>
<g transform="translate(0 12)">${inner}</g>
</svg>`;
}

const CMYK = [
  { name: 'K', fill: '#000' }, { name: 'C', fill: '#00aeef' }, { name: 'M', fill: '#ec008c' }, { name: 'Y', fill: '#fff200' },
  { name: 'LC', fill: '#7fd6f4' }, { name: 'LM', fill: '#f9b3d9' },
];

function nozzleCheckSvg(): string {
  // Six ink columns; each has dot rows of shrinking pitch and hairlines.
  const colW = 30;
  let g = '';
  CMYK.forEach((ink, c) => {
    const x0 = c * colW;
    g += `<text x="${x0}" y="4" font-size="2.6" font-weight="600">${ink.name}</text>`;
    // dot grids: 3 bands of dots at 1.2 / 0.8 / 0.5 mm pitch
    [1.2, 0.8, 0.5].forEach((pitch, band) => {
      const y0 = 7 + band * 14;
      const r = pitch / 2 - 0.05;
      let dots = '';
      for (let y = 0; y < 10; y += pitch) {
        for (let x = 0; x < colW - 6; x += pitch) dots += `<circle cx="${(x0 + x).toFixed(2)}" cy="${(y0 + y).toFixed(2)}" r="${r.toFixed(3)}" fill="${ink.fill}"/>`;
      }
      g += dots;
    });
    // hairlines: vertical and horizontal, 0.25 / 0.35 / 0.5 mm
    const ly = 52;
    [0.25, 0.35, 0.5].forEach((lw, i) => {
      const y = ly + i * 2.2;
      g += `<rect x="${x0}" y="${(y - lw / 2).toFixed(3)}" width="${colW - 6}" height="${lw}" fill="${ink.fill}"/>`;
      g += `<rect x="${(x0 + i * 2.4).toFixed(2)}" y="${ly + 7}" width="${lw}" height="10" fill="${ink.fill}"/>`;
    });
  });
  return pageSvg('Nozzle check', g, A4[0] - 20, 80);
}

function alignmentSvg(): string {
  // Line pairs whose second line steps by 0.1 mm per block: the block that
  // looks like ONE straight line is the correct alignment value.
  let g = '';
  for (let block = 0; block < 7; block++) {
    const x0 = block * 27;
    const offset = (block - 3) * 0.1;
    g += `<text x="${x0}" y="4" font-size="2.6">${block + 1}</text>`;
    for (let i = 0; i < 7; i++) {
      const y = 8 + i * 3;
      g += `<rect x="${x0}" y="${y}" width="20" height="0.18" fill="#000"/>`;
      g += `<rect x="${(x0 + offset).toFixed(2)}" y="${(y + 0.35).toFixed(2)}" width="20" height="0.18" fill="#000"/>`;
    }
    for (let i = 0; i < 7; i++) {
      const x = x0 + i * 2.8;
      g += `<rect x="${x}" y="32" width="0.18" height="20" fill="#000"/>`;
      g += `<rect x="${(x + 0.35).toFixed(2)}" y="${(32 + offset).toFixed(2)}" width="0.18" height="20" fill="#000"/>`;
    }
  }
  g += `<text x="0" y="60" font-size="2.2" fill="#333">Pick the block whose line pairs look like one straight line (horizontal and vertical).</text>`;
  return pageSvg('Head alignment', g, A4[0] - 20, 72);
}

function colorBarsSvg(): string {
  let g = '';
  const rampW = 17;
  const inks = [
    { name: 'Cyan', c: '#00aeef' }, { name: 'Magenta', c: '#ec008c' }, { name: 'Yellow', c: '#fff200' }, { name: 'Black', c: '#000000' },
  ];
  inks.forEach((ink, r) => {
    const y = r * 14;
    g += `<text x="0" y="${y + 5}" font-size="2.4">${ink.name}</text>`;
    for (let s = 0; s <= 10; s++) {
      const pct = s * 10;
      // Tint of the ink against white: mix with white by (100-pct)%.
      const fill = mix(ink.c, '#ffffff', (100 - pct) / 100);
      g += `<rect x="${18 + s * rampW}" y="${y}" width="${rampW - 1}" height="10" fill="${fill}"/>`;
      g += `<text x="${18 + s * rampW + 1}" y="${y + 13}" font-size="1.8" fill="#555">${pct}</text>`;
    }
  });
  // Composites
  const composites = [
    ['C+M', '#00aeef', '#ec008c'], ['M+Y', '#ec008c', '#fff200'], ['C+Y', '#00aeef', '#fff200'],
    ['C+M+Y', '#00aeef', '#ec008c', '#fff200'], ['K 50%', '#808080'],
  ] as Array<[string, string, ...string[]]>;
  composites.forEach(([name, ...cols]) => {
    const idx = composites.findIndex(c => c[0] === name);
    const x = idx * 32;
    g += `<text x="${x}" y="65" font-size="2.2">${name}</text>`;
    // Overprint by layering with multiply-like translucency.
    cols.forEach((c, i) => { g += `<rect x="${x}" y="67" width="28" height="14" fill="${c}" fill-opacity="${i === 0 ? 1 : 0.85}"/>`; });
  });
  let gray = '';
  for (let s = 0; s <= 20; s++) {
    const v = Math.round(255 - s * (255 / 20));
    gray += `<rect x="${s * 9}" y="88" width="9" height="8" fill="rgb(${v},${v},${v})}"/>`;
  }
  g += gray;
  g += `<text x="0" y="102" font-size="2.2" fill="#333">Top: 0–100% tints per ink. Middle: overprints. Bottom: 21-step grey ramp (banding check).</text>`;
  return pageSvg('Colour bars', g, A4[0] - 20, 116);
}

/** Linear mix of two hex colours; t = 0 → a, t = 1 → b. */
export function mix(a: string, b: string, t: number): string {
  const pa = hexToRgb(a);
  const pb = hexToRgb(b);
  const c = pa.map((v, i) => Math.round(v + (pb[i]! - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Ruler: ticks every mm, numbers every 10 mm. */
function ruler(x: number, y: number, lengthMm: number, labelsEvery = 10): string {
  let g = `<rect x="${x}" y="${y}" width="${lengthMm}" height="0.25" fill="#000"/>`;
  for (let i = 0; i <= lengthMm; i += 1) {
    const major = i % labelsEvery === 0;
    const mid = i % 5 === 0;
    const h = major ? 5 : mid ? 3.5 : 2;
    g += `<rect x="${(x + i - 0.1).toFixed(2)}" y="${y}" width="${major ? 0.24 : 0.16}" height="${h}" fill="#000"/>`;
    if (major) g += `<text x="${x + i}" y="${y + h + 3}" font-size="2.2">${i}</text>`;
  }
  return g;
}

function rulerSvg(): string {
  let g = '';
  g += `<text x="0" y="2.5" font-size="2.4">100 mm ruler</text>` + ruler(0, 6, 100, 10);
  g += `<text x="120" y="2.5" font-size="2.4">1 inch = 25.4 mm</text>` + ruler(120, 6, 25.4, 5) + `<rect x="120" y="6" width="25.4" height="0.6" fill="#000"/>`;
  // Squares
  const sq = (x: number, y: number, size: number, label: string) =>
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="none" stroke="#000" stroke-width="0.25"/>` +
    `<text x="${x}" y="${y + size + 3}" font-size="2.2">${label}</text>`;
  g += sq(0, 28, 10, '10 mm') + sq(20, 28, 25, '25 mm') + sq(55, 28, 50, '50 mm');
  g += `<rect x="0" y="90" width="150" height="0.3" fill="#000"/><text x="0" y="95" font-size="2.2">150 mm line</text>`;
  g += `<text x="0" y="104" font-size="2.2" fill="#333">Measure the 100 mm ruler: 100.0 mm = correct scale. Off by a fixed ratio = the print dialog scale is not 100% / Actual size.</text>`;
  return pageSvg('True-size ruler', g, A4[0] - 20, 112);
}

function registrationSvg(): string {
  // Crop marks at the corners of a 150 × 100 mm box, centred crosshairs,
  // and a 10 mm grid for eyeballing the cut.
  const w = 150;
  const h = 100;
  const x0 = 10;
  const y0 = 4;
  const arm = 6;
  let g = `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" fill="none" stroke="#000" stroke-width="0.25"/>`;
  const corner = (cx: number, cy: number, dx: number, dy: number) =>
    `<rect x="${dx < 0 ? cx - arm : cx}" y="${cy - 0.15}" width="${arm}" height="0.3" fill="#000"/>` +
    `<rect x="${cx - 0.15}" y="${dy < 0 ? cy - arm : cy}" width="0.3" height="${arm}" fill="#000"/>`;
  g += corner(x0, y0, -1, -1) + corner(x0 + w, y0, 1, -1) + corner(x0, y0 + h, -1, 1) + corner(x0 + w, y0 + h, 1, 1);
  // centre crosshair with 1 mm circles
  const cx = x0 + w / 2;
  const cy = y0 + h / 2;
  g += `<rect x="${cx - 10}" y="${cy - 0.15}" width="20" height="0.3" fill="#000"/><rect x="${cx - 0.15}" y="${cy - 10}" width="0.3" height="20" fill="#000"/>`;
  [2, 4, 6].forEach(r => { g += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#000" stroke-width="0.2"/>`; });
  let grid = '';
  for (let x = 10; x < w; x += 10) grid += `<rect x="${x0 + x}" y="${y0}" width="0.1" height="${h}" fill="#bbb"/>`;
  for (let y = 10; y < h; y += 10) grid += `<rect x="${x0}" y="${y0 + y}" width="${w}" height="0.1" fill="#bbb"/>`;
  g += grid;
  g += `<text x="0" y="${y0 + h + 6}" font-size="2.2" fill="#333">150 × 100 mm box with crop marks, a centred crosshair (2 / 4 / 6 mm circles) and a 10 mm grid.</text>`;
  return pageSvg('Registration marks', g, A4[0] - 20, h + 24);
}

/** The payload of one test page (unit-tested; the UI prints it). The
 *  browser's print dialog names the job after the document title. */
export function testPagePayload(kind: TestPageKind): PrintPayload {
  const svg = { nozzle: nozzleCheckSvg, alignment: alignmentSvg, colorbars: colorBarsSvg, ruler: rulerSvg, registration: registrationSvg }[kind];
  return {
    title: `Anchorworks – ${TEST_PAGE_KINDS.find(k => k.id === kind)!.label}`, delayMs: 100, iframeRemovalMs: 8000,
    css: PAGE_CSS(A4[0], A4[1]),
    body: `<div class="page">${svg()}</div>`,
  };
}

/** Send a test page through the app's print pipeline. */
export function printTestPage(kind: TestPageKind): void {
  printHtmlDocument(testPagePayload(kind));
}

/** Default raw-channel dependency for the self-test: the spooler on Windows,
 *  the simulator for the virtual printer. */
export function defaultRawTransact(printer: string): (p: string, hex: string, readMs: number) => Promise<Uint8Array> {
  if (isVirtualPrinter(printer)) {
    return (_p, hex) => import('./epsonMaint').then(m => m.epsonVirtualTransact(hex, 20, printer));
  }
  return (p, hex, readMs) => import('./epsonMaint').then(m => m.epsonTransact(p, hex, readMs));
}

export { A4 as TEST_PAGE_A4_MM };
