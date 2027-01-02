/**
 * Printer profiles — one saved card per physical printer — plus the Print
 * dialog's own settings persistence.
 *
 * A profile is what a shop knows about a machine and re-types otherwise:
 *
 *   • which OS print queue it is (`systemPrinter` — a picker hint; the
 *     system print dialog is still the only thing that can route a job),
 *   • its hardware unprintable margins, so the preview can show where a
 *     registration mark would fall off the sheet,
 *   • the media it takes and the page sizes the picker should offer for it
 *     (roll widths and odd sheet sizes the built-ins don't have),
 *   • the settings the Print dialog starts from when this printer is picked,
 *   • and, for print-then-cut, the registration-mark style the cutter in
 *     front of it reads and which saved cutter (plotterRecords) printed
 *     sheets are handed to.
 *
 * Two persisted blobs in localStorage, both sanitised on load so a corrupt
 * or hand-edited entry can never wedge the dialog (plotterRecords
 * conventions: fail-soft reads, quota failures never throw):
 *
 *   - `vector.printer.profiles` : the cards, oldest first.
 *   - `vector.printer.prefs`    : the last Print-dialog settings.
 */

import { defaultPrintPrep, type PrintPrep } from './printPrep';
import { isBuiltInPageSize, PAGE_DIMS_MM, type PrintOptions } from './printPage';
import type { RegMarkStyle } from './regMarkGeometry';

const PROFILES_KEY = 'vector.printer.profiles';
const PREFS_KEY = 'vector.printer.prefs';

/** A page size a printer profile adds to the Print dialog's picker. */
export interface PaperSizePreset {
  /** `paper-…`; built-in ids (A4 …) are reserved. */
  id: string;
  name: string;
  /** Portrait size in mm. */
  w: number;
  h: number;
}

/** Hardware unprintable margins in mm — the band along each sheet edge no
 *  head can reach. 0 on all four sides for a borderless printer. */
export interface PrinterMargins {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PrinterProfileDefaults {
  opts: PrintOptions;
  prep: PrintPrep;
}

export interface PrinterProfile {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** OS print queue this profile drives. '' = pick it in the system dialog. */
  systemPrinter: string;
  margins: PrinterMargins;
  /** `roll` printers take a fixed width and arbitrary length. */
  media: 'sheet' | 'roll';
  /** Largest media the printer takes, mm (0 = not recorded). */
  maxWidthMm: number;
  maxLengthMm: number;
  /** Page sizes the picker offers for this printer, on top of the built-ins. */
  paperSizes: PaperSizePreset[];
  /** What the Print dialog starts from when this printer is picked. */
  defaults: PrinterProfileDefaults;
  /** Registration-mark style print-then-cut jobs print by default. */
  regMarkStyle: RegMarkStyle;
  /** Saved cutter (plotterRecords MachineRecord id) printed sheets go to. '' = none. */
  cutterMachineId: string;
  /** Print then cut on by default — a sticker printer's usual job. */
  printThenCut: boolean;
  notes: string;
}

export type PrinterProfileDraft = Omit<PrinterProfile, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

const REG_MARK_STYLES: readonly RegMarkStyle[] = ['generic', 'graphtec-arms', 'silhouette', 'roland'];

/** Starting points for the hardware-margin fields. The numbers are the
 *  usual ones for their class (HP LaserJet datasheets quote 4.2 mm = 1/6",
 *  desktop inkjets 3–5 mm, ¼" on many office lasers) — a profile is only
 *  trustworthy once someone has measured the sheet it printed. */
export const HARDWARE_MARGIN_PRESETS: ReadonlyArray<{ label: string; value: PrinterMargins }> = [
  { label: 'Borderless', value: { left: 0, top: 0, right: 0, bottom: 0 } },
  { label: 'Inkjet 3 mm', value: { left: 3, top: 3, right: 3, bottom: 3 } },
  { label: 'Laser 4.2 mm', value: { left: 4.2, top: 4.2, right: 4.2, bottom: 4.2 } },
  { label: 'Inkjet 5 mm', value: { left: 5, top: 5, right: 5, bottom: 5 } },
  { label: '¼ inch', value: { left: 6.35, top: 6.35, right: 6.35, bottom: 6.35 } },
];

/** Roll widths the large-format sign printers are sold in (mm) — offered
 *  as one-click sizes when a profile is set to roll media. */
export const COMMON_ROLL_WIDTHS_MM: readonly number[] = [24, 210, 297, 420, 610, 914, 1070, 1370, 1520];

let idSeq = 1;
function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${(idSeq++).toString(36)}`;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch { /* quota / private mode — records just won't persist */ }
}

function finite(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/* ------------------------------------------------------------------ */
/* Option / prep sanitation — shared by profiles and prefs             */
/* ------------------------------------------------------------------ */

/** Coerce a stored blob back into valid PrintOptions. A profile-defined
 *  page keeps its size only while the size travelled with it. */
export function sanitizePrintOptions(o: unknown): PrintOptions {
  const r = (!o || typeof o !== 'object' ? {} : o) as Record<string, unknown>;
  const out: PrintOptions = {
    pageSize: 'A4',
    orientation: r.orientation === 'landscape' ? 'landscape' : 'portrait',
    fit: r.fit === 'actual' || r.fit === 'fill' ? r.fit : 'fit',
    marginMm: finite(r.marginMm, 0, 100) ?? 10,
  };
  const pageMm = Array.isArray(r.pageMm)
    && r.pageMm.length === 2
    && r.pageMm.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 10 && v <= 5000)
    ? [r.pageMm[0] as number, r.pageMm[1] as number] as [number, number]
    : undefined;
  if (typeof r.pageSize === 'string' && r.pageSize) {
    if (isBuiltInPageSize(r.pageSize)) {
      out.pageSize = r.pageSize;
    } else if (pageMm) {
      out.pageSize = r.pageSize.slice(0, 80);
      out.pageMm = pageMm;
    }
  }
  return out;
}

/** Coerce a stored blob back into a valid PrintPrep. A barcode band with
 *  an unusable link info is dropped rather than printed wrong (the
 *  geometry layer throws on it). */
export function sanitizePrintPrep(p: unknown): PrintPrep {
  const r = (!p || typeof p !== 'object' ? {} : p) as Record<string, unknown>;
  const style: RegMarkStyle = REG_MARK_STYLES.includes(r.regMarkStyle as RegMarkStyle)
    ? r.regMarkStyle as RegMarkStyle
    : 'generic';
  const out: PrintPrep = {
    bleedMm: finite(r.bleedMm, 0, 100) ?? 0,
    cropMarks: r.cropMarks === true,
    registrationMarks: r.registrationMarks === true,
    pageInfo: r.pageInfo === true,
    regMarkStyle: style,
    scaleCheck: r.scaleCheck === true,
  };
  const armMm = finite(r.regMarkArmMm, 2, 40);
  const strokeMm = finite(r.regMarkStrokeMm, 0.05, 2);
  // 'generic' draws concentric targets and carries no arm/stroke overrides.
  if (style !== 'generic' && (armMm !== null || strokeMm !== null)) {
    if (armMm !== null) out.regMarkArmMm = armMm;
    if (strokeMm !== null) out.regMarkStrokeMm = strokeMm;
  }
  const band = r.barcodeBand as { linkInfo?: unknown } | undefined;
  if (band && typeof band.linkInfo === 'string' && isValidLinkInfo(band.linkInfo)) {
    out.barcodeBand = { linkInfo: band.linkInfo };
  }
  const markMarginMm = finite(r.markMarginMm, 0, 200);
  if (markMarginMm) out.markMarginMm = markMarginMm;
  return out;
}

/** Data-Link link-info rule: 1–9 CODE39 characters, no leading 'G'
 *  (Graphtec's reserved prefix). */
export function isValidLinkInfo(s: string): boolean {
  return s.length >= 1 && s.length <= 9 && !s.startsWith('G') && /^[0-9A-Z\-.\s$/%]+$/.test(s);
}

/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */

function sanitizePaperSize(raw: unknown): PaperSizePreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const w = finite(r.w, 10, 5000);
  const h = finite(r.h, 10, 5000);
  const id = str(r.id, 80);
  if (!id || isBuiltInPageSize(id) || w === null || h === null) return null;
  return { id, name: str(r.name, 40) || `${w} × ${h} mm`, w, h };
}

function sanitizeMargins(raw: unknown): PrinterMargins {
  const r = (!raw || typeof raw !== 'object' ? {} : raw) as Record<string, unknown>;
  return {
    left: finite(r.left, 0, 100) ?? 0,
    top: finite(r.top, 0, 100) ?? 0,
    right: finite(r.right, 0, 100) ?? 0,
    bottom: finite(r.bottom, 0, 100) ?? 0,
  };
}

function sanitizeProfileBody(raw: unknown): Omit<PrinterProfile, 'id' | 'createdAt' | 'updatedAt'> | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 60).trim();
  if (!name) return null;
  const defaults = (r.defaults && typeof r.defaults === 'object' ? r.defaults : {}) as Record<string, unknown>;
  const paperSizes = Array.isArray(r.paperSizes)
    ? r.paperSizes.map(sanitizePaperSize).filter((s): s is PaperSizePreset => s !== null)
    : [];
  // A page the card defines always travels with its size, so the options
  // keep printing it even if the card itself goes away later.
  const rawOpts = (defaults.opts && typeof defaults.opts === 'object' ? defaults.opts : {}) as Record<string, unknown>;
  const own = paperSizes.find((s) => s.id === rawOpts.pageSize);
  const opts = sanitizePrintOptions(own ? { ...rawOpts, pageMm: [own.w, own.h] } : rawOpts);
  return {
    name,
    systemPrinter: str(r.systemPrinter, 200),
    margins: sanitizeMargins(r.margins),
    media: r.media === 'roll' ? 'roll' : 'sheet',
    maxWidthMm: finite(r.maxWidthMm, 0, 10000) ?? 0,
    maxLengthMm: finite(r.maxLengthMm, 0, 100000) ?? 0,
    paperSizes,
    defaults: { opts, prep: sanitizePrintPrep(defaults.prep) },
    regMarkStyle: REG_MARK_STYLES.includes(r.regMarkStyle as RegMarkStyle) ? r.regMarkStyle as RegMarkStyle : 'graphtec-arms',
    cutterMachineId: str(r.cutterMachineId, 120),
    printThenCut: r.printThenCut === true,
    notes: str(r.notes, 2000),
  };
}

function sanitizeProfile(raw: unknown): PrinterProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const body = sanitizeProfileBody(raw);
  if (!body) return null;
  return {
    id: r.id,
    ...body,
    createdAt: finite(r.createdAt, 0, 8.64e15) ?? Date.now(),
    updatedAt: finite(r.updatedAt, 0, 8.64e15) ?? Date.now(),
  };
}

/** Saved printers, oldest first. Corrupt rows are dropped. */
export function listPrinterProfiles(): PrinterProfile[] {
  if (typeof window === 'undefined') return [];
  const arr = readJson<unknown[]>(PROFILES_KEY);
  if (!Array.isArray(arr)) return [];
  const out: PrinterProfile[] = [];
  for (const raw of arr) {
    const profile = sanitizeProfile(raw);
    if (profile && !out.some((p) => p.id === profile.id)) out.push(profile);
  }
  return out;
}

export function getPrinterProfile(id: string | undefined | null): PrinterProfile | null {
  if (!id) return null;
  return listPrinterProfiles().find((p) => p.id === id) ?? null;
}

/** Create, or update when `draft.id` matches a saved card. */
export function savePrinterProfile(draft: PrinterProfileDraft): PrinterProfile {
  const profiles = listPrinterProfiles();
  const existing = draft.id ? profiles.find((p) => p.id === draft.id) : undefined;
  const body = sanitizeProfileBody(draft);
  if (!body) throw new Error('A printer profile needs a name');
  const now = Date.now();
  const record: PrinterProfile = {
    ...body,
    id: existing?.id ?? newId('printer'),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  const next = existing ? profiles.map((p) => (p.id === record.id ? record : p)) : [...profiles, record];
  writeJson(PROFILES_KEY, next);
  return record;
}

export function deletePrinterProfile(id: string): void {
  writeJson(PROFILES_KEY, listPrinterProfiles().filter((p) => p.id !== id));
}

/** A saved card back in editable form (id kept, so saving updates it). */
export function printerProfileDraft(profile: PrinterProfile): PrinterProfileDraft {
  const { id, createdAt: _createdAt, updatedAt: _updatedAt, ...body } = profile;
  return { ...body, id };
}

/** A copy of a saved card — the usual way to add a second, identical machine. */
export function duplicatePrinterProfile(id: string): PrinterProfile | null {
  const source = getPrinterProfile(id);
  if (!source) return null;
  return savePrinterProfile({ ...printerProfileDraft(source), id: undefined, name: `${source.name} (2)`.slice(0, 60) });
}

/** A fresh, unsaved card. Graphtec ARMS is the default mark style: it is
 *  the one a cutter reads optically today (plotter.ts TB block). */
export function newPrinterProfileDraft(init: { name?: string; systemPrinter?: string } = {}): PrinterProfileDraft {
  return {
    name: init.name ?? '',
    systemPrinter: init.systemPrinter ?? '',
    margins: { left: 3, top: 3, right: 3, bottom: 3 },
    media: 'sheet',
    maxWidthMm: 0,
    maxLengthMm: 0,
    paperSizes: [],
    defaults: {
      opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 },
      prep: { ...defaultPrintPrep },
    },
    regMarkStyle: 'graphtec-arms',
    cutterMachineId: '',
    printThenCut: false,
    notes: '',
  };
}

export function newPaperSizePreset(name: string, w: number, h: number): PaperSizePreset {
  return { id: newId('paper'), name: name.trim().slice(0, 40) || `${w} × ${h} mm`, w, h };
}

/** The profile-defined page behind a page id, if it is one. */
export function paperSizeFor(profile: PrinterProfile | null, pageSize: string): PaperSizePreset | undefined {
  return profile?.paperSizes.find((s) => s.id === pageSize);
}

/** A profile's default options made ready for the dialog: a profile-defined
 *  page always takes its CURRENT size from the profile's paper list, so an
 *  edited paper size is what prints. */
export function profilePrintOptions(profile: PrinterProfile | null): PrintOptions {
  const opts = profile?.defaults.opts ?? { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 };
  const custom = paperSizeFor(profile, opts.pageSize);
  return custom ? { ...opts, pageMm: [custom.w, custom.h] } : { ...opts };
}

/** Largest hardware margin of a profile (0 with no profile) — the inset
 *  every printed element should stay inside of. */
export function maxHardwareMarginMm(profile: PrinterProfile | null): number {
  if (!profile) return 0;
  const m = profile.margins;
  return Math.max(m.left, m.top, m.right, m.bottom);
}

/** Built-in page rows for the picker. */
export function builtInPaperSizes(): PaperSizePreset[] {
  return (Object.keys(PAGE_DIMS_MM) as Array<keyof typeof PAGE_DIMS_MM>).map((id) => {
    const [w, h] = PAGE_DIMS_MM[id];
    return { id, name: id, w, h };
  });
}

/* ------------------------------------------------------------------ */
/* Print dialog settings                                               */
/* ------------------------------------------------------------------ */

export interface PrinterPrefs {
  /** Printer the dialog last ran with ('' = none picked). */
  profileId: string;
  opts: PrintOptions;
  prep: PrintPrep;
  /** Data-Link link info typed in the dialog. */
  barcodeLink: string;
  /** The operator hand-edited the vendor mark arm/stroke. */
  regMarkCustom: boolean;
  /** Print then cut switch. */
  printThenCut: boolean;
  /** Offer the plotter hand-off right after printing. */
  sendToPlotterAfter: boolean;
  /** Paper tray the Print dialog preselects for the picked queue (the
   *  driver's `dmDefaultSource` value); null = the printer's own default. */
  traySource: number | null;
}

export const defaultPrinterPrefs = (): PrinterPrefs => ({
  profileId: '',
  opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 },
  prep: { ...defaultPrintPrep },
  barcodeLink: '',
  regMarkCustom: false,
  printThenCut: false,
  sendToPlotterAfter: true,
  traySource: null,
});

export function loadPrinterPrefs(): PrinterPrefs {
  const d = defaultPrinterPrefs();
  if (typeof window === 'undefined') return d;
  const raw = readJson<Record<string, unknown>>(PREFS_KEY);
  if (!raw || typeof raw !== 'object') return d;
  const opts = sanitizePrintOptions(raw.opts);
  // A custom page that no longer resolves with its options falls back to
  // the built-in list, where the profile re-applies its own page on pick.
  if (!isBuiltInPageSize(opts.pageSize) && !opts.pageMm) opts.pageSize = 'A4';
  return {
    profileId: str(raw.profileId, 120),
    opts,
    prep: sanitizePrintPrep(raw.prep),
    barcodeLink: str(raw.barcodeLink, 9),
    regMarkCustom: raw.regMarkCustom === true,
    printThenCut: raw.printThenCut === true,
    sendToPlotterAfter: raw.sendToPlotterAfter !== false,
    traySource: typeof raw.traySource === 'number' && Number.isInteger(raw.traySource) ? raw.traySource : null,
  };
}

/** Persist the given fields over the stored settings. */
export function savePrinterPrefs(patch: Partial<PrinterPrefs>): void {
  if (typeof window === 'undefined') return;
  writeJson(PREFS_KEY, { ...loadPrinterPrefs(), ...patch });
}
