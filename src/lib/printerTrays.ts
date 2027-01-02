/**
 * Paper trays as the Windows driver names them, and the tray a job prints
 * from — the frontend of `printer_trays_list` / `_set` / `_restore`
 * (src-tauri/src/printer_trays.rs).
 *
 * Windows picks the cassette through the DEVMODE's paper source; the
 * webview's print dialog is pre-filled from the queue's per-user printing
 * preferences. So "print from Tray 2" is: write Tray 2 into those
 * preferences, open the print dialog (it opens ON Tray 2), and put the
 * operator's own preference back once the dialog closes. `setDriverTray`
 * hands back what was in effect for exactly that; nothing is touched when
 * the dialog keeps "Printer default".
 */

import { callNative, isTauri } from './runtime';

export interface DriverTray {
  /** Value `dmDefaultSource` takes to select the tray (a DMBIN_* or driver-specific number). */
  source: number;
  name: string;
}

export interface TrayList {
  trays: DriverTray[];
  /** Paper source the queue's printing preferences currently name. */
  defaultSource: number | null;
  defaultName: string | null;
  defaultPaper: number | null;
}

/** What `setDriverTray` replaced: the previous per-user setting as hex
 *  bytes (null when the queue had none) — pass it to `restoreDriverTray`. */
export interface TraySet {
  previous: string | null;
  source: number;
  name: string | null;
}

/** The standard `DMBIN_*` sources every driver understands — a driver
 *  that lists a source without a name still reads sensibly. */
export function standardBinName(source: number): string | null {
  const names: Record<number, string> = {
    1: 'Tray 1 (upper)', 2: 'Tray 2 (lower)', 3: 'Tray 3 (middle)', 4: 'Manual feed', 5: 'Envelope', 6: 'Envelope manual', 7: 'Auto',
    8: 'Tractor feed', 9: 'Small format', 10: 'Large format', 11: 'Large capacity', 14: 'Cassette', 15: 'Form source',
  };
  return names[source] ?? null;
}

/** Human name of a driver source: the driver's own, else the standard one. */
export function trayDisplayName(tray: DriverTray): string {
  const driver = tray.name.trim();
  if (driver && !/^OnlyOne$/i.test(driver)) return driver;
  return standardBinName(tray.source) ?? `Tray ${tray.source}`;
}

function sanitize(raw: unknown): TrayList | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const trays = Array.isArray(r.trays)
    ? r.trays.flatMap((t) => {
      if (!t || typeof t !== 'object') return [];
      const { source, name } = t as Record<string, unknown>;
      return typeof source === 'number' && Number.isFinite(source) ? [{ source, name: typeof name === 'string' ? name : '' }] : [];
    })
    : [];
  return {
    trays,
    defaultSource: typeof r.defaultSource === 'number' ? r.defaultSource : null,
    defaultName: typeof r.defaultName === 'string' ? r.defaultName : null,
    defaultPaper: typeof r.defaultPaper === 'number' ? r.defaultPaper : null,
  };
}

/** The driver's tray list and the queue's current default. Null where the
 *  desktop build cannot read it (web shell, a queue without trays). Never throws. */
export async function listDriverTrays(printer: string): Promise<TrayList | null> {
  if (!isTauri()) return null;
  try {
    return sanitize(await callNative<unknown>('printer_trays_list', { printer }, async () => null));
  } catch {
    return null;
  }
}

/** Preselect a tray for the next print (the queue's per-user preference). */
export async function setDriverTray(printer: string, source: number): Promise<TraySet> {
  const r = await callNative<unknown>('printer_trays_set', { printer, source }, async () => {
    throw new Error('Paper tray selection needs the Windows desktop app.');
  });
  const set = r as { previous?: string | null; source?: number; name?: string | null } | null;
  return { previous: set?.previous ?? null, source: set?.source ?? source, name: set?.name ?? null };
}

/** Put the operator's own paper-source preference back once the print
 *  dialog has closed — the Print dialog calls it from the print
 *  payload's `onDone` hook (printer.ts). A failing restore is reported,
 *  never swallowed: the operator should know their preference stayed
 *  changed. */
export async function restoreDriverTray(printer: string, previous: string | null): Promise<void> {
  await callNative<void>('printer_trays_restore', { printer, previous }, async () => { /* nothing to restore */ });
}
