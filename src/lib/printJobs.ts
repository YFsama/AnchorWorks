/**
 * Print job log — every print the Print dialog sends, and what each
 * printed sheet still owes its cutter.
 *
 * One persisted collection in localStorage (`vector.printer.jobs`, newest
 * first, capped at PRINT_JOB_LIMIT). A record carries what a shop needs to
 * answer "what did I print yesterday, and did it get cut?" — the printer,
 * the page, the prep — plus what the print-then-cut handoff needs to cut
 * THAT sheet: the placement the printer drew (viewBox, page, prep) and the
 * cut paths as the document had them at print time.
 *
 * A job's `status` is what the app could observe: the payload reached the
 * print pipeline ('submitted') or threw before that ('failed'). Whether
 * the sheet came out of the printer is the operator's to see — no web
 * API reports it. `cut` tracks the handoff: 'pending' until the sheet's
 * paths are sent to the plotter (or the operator skips it).
 *
 * Fail-soft like plotterRecords: corrupt rows are dropped on load, quota
 * failures never throw.
 */

import { sanitizePrintOptions, sanitizePrintPrep } from './printerProfiles';
import type { MmRect } from './printLayout';
import type { PrintOptions } from './printPage';
import type { PrintPrep } from './printPrep';
import type { RegMarkStyle } from './regMarkGeometry';
import type { CutPath } from '../store/editor';

const JOBS_KEY = 'vector.printer.jobs';
export const PRINT_JOB_LIMIT = 40;
/** Cut snapshots larger than this (in points) are not stored — the log has
 *  to stay well inside localStorage's budget. Such a job keeps its
 *  placement and cut count, so the cutter can still take the paths from
 *  the open document; only the snapshot is missing. */
export const MAX_SNAPSHOT_POINTS = 60_000;

const REG_MARK_STYLES: readonly RegMarkStyle[] = ['generic', 'graphtec-arms', 'silhouette', 'roland'];
const CUT_KINDS: readonly string[] = ['outline', 'trace', 'regmark', 'manual', 'kiss', 'perf'];

/** The registration marks a sheet was printed with. */
export interface PrintJobMarks {
  style: RegMarkStyle;
  armMm: number;
  strokeMm: number;
  /** Registration rectangle — the trim box — in sheet space, mm. */
  rect: MmRect;
}

export interface PrintJob {
  id: string;
  ts: number;
  /** Document name, or the label the job was recorded under. */
  label: string;
  profileId: string;
  profileName: string;
  /** OS queue the sheet was meant for ('' = picked in the system dialog). */
  printerName: string;
  opts: PrintOptions;
  prep: PrintPrep;
  /** Sheet as printed, mm. */
  sheet: { w: number; h: number };
  /** Canvas viewBox (px) the placement was computed for. */
  viewBox: MmRect;
  /** Sheet mm per document px at print time (shown in the log). */
  scale: number;
  /** Present only when the sheet printed registration marks. */
  marks?: PrintJobMarks;
  /** Data-Link link info printed in the barcode band ('' when none). */
  linkInfo: string;
  /** Short CODE39-safe code identifying the job — the Data-Link job name
   *  default when no band was printed. Never starts with 'G'. */
  jobCode: string;
  status: 'submitted' | 'failed';
  /** Cut paths as the document had them at print time, regmarks removed.
   *  Absent when too large to store (see MAX_SNAPSHOT_POINTS). */
  cutSnapshot?: CutPath[];
  /** Cut paths at print time; 0 = a print-only job. */
  cutCount: number;
  cut: 'pending' | 'sent' | 'skipped';
  cutSentAt?: number;
}

export type PrintJobInput = Omit<PrintJob, 'id' | 'ts' | 'jobCode' | 'cut' | 'cutSentAt'>;

let idSeq = 1;
function newId(): string {
  return `print-${Date.now().toString(36)}-${(idSeq++).toString(36)}`;
}

/** A 9-character CODE39 job code ('A' + 8 base-36 digits of the time):
 *  valid Data-Link link info by construction — no leading 'G', printable
 *  ASCII only, within the 9-character limit. */
export function makeJobCode(ts: number): string {
  return ('A' + Math.floor(ts).toString(36).toUpperCase().slice(-8)).slice(0, 9);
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
  } catch { /* quota / private mode — the log just won't persist */ }
}

/** A clamped in-band number, or null when the value is not a finite number. */
function finite(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null;
}

/** A strictly positive in-band number, or null. Sizes and scales are
 *  either usable as they are or not — a zero viewBox is not a tiny one. */
function positive(v: unknown, max: number): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : null;
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function sanitizeRect(raw: unknown, positiveSize: boolean): MmRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const x = finite(r.x, -100000, 100000);
  const y = finite(r.y, -100000, 100000);
  const w = positiveSize ? positive(r.w, 100000) : finite(r.w, 0, 100000);
  const h = positiveSize ? positive(r.h, 100000) : finite(r.h, 0, 100000);
  return x === null || y === null || w === null || h === null ? null : { x, y, w, h };
}

function sanitizeSnapshot(raw: unknown): CutPath[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  let points = 0;
  const out: CutPath[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return undefined;
    const c = item as Record<string, unknown>;
    if (!Array.isArray(c.points) || typeof c.id !== 'string') return undefined;
    if (c.kind !== undefined && !CUT_KINDS.includes(c.kind as string)) return undefined;
    points += c.points.length;
    out.push({
      id: c.id,
      points: c.points as CutPath['points'],
      closed: c.closed === true,
      kind: (c.kind as CutPath['kind'] | undefined) ?? 'manual',
      ...(typeof c.passes === 'number' ? { passes: c.passes } : {}),
      ...(typeof c.color === 'string' ? { color: c.color } : {}),
    });
  }
  return points > MAX_SNAPSHOT_POINTS ? undefined : out;
}

function sanitizeMarks(raw: unknown): PrintJobMarks | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const rect = sanitizeRect(r.rect, true);
  const armMm = finite(r.armMm, 0, 100);
  const strokeMm = finite(r.strokeMm, 0, 5);
  if (!rect || armMm === null || strokeMm === null) return undefined;
  return {
    style: REG_MARK_STYLES.includes(r.style as RegMarkStyle) ? r.style as RegMarkStyle : 'generic',
    armMm,
    strokeMm,
    rect,
  };
}

function sanitizeJob(raw: unknown): PrintJob | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  const viewBox = sanitizeRect(r.viewBox, true);
  const sheetW = positive((r.sheet as { w?: unknown } | undefined)?.w, 100000);
  const sheetH = positive((r.sheet as { h?: unknown } | undefined)?.h, 100000);
  const scale = positive(r.scale, 10000);
  if (!viewBox || sheetW === null || sheetH === null || scale === null) return null;
  if (r.status !== 'submitted' && r.status !== 'failed') return null;
  const marks = sanitizeMarks(r.marks);
  const cutSnapshot = sanitizeSnapshot(r.cutSnapshot);
  const cutCount = finite(r.cutCount, 0, 1e6);
  return {
    id: r.id,
    ts: finite(r.ts, 0, 8.64e15) ?? Date.now(),
    label: str(r.label, 120),
    profileId: str(r.profileId, 120),
    profileName: str(r.profileName, 60),
    printerName: str(r.printerName, 200),
    opts: sanitizePrintOptions(r.opts),
    prep: sanitizePrintPrep(r.prep),
    sheet: { w: sheetW, h: sheetH },
    viewBox,
    scale,
    ...(marks ? { marks } : {}),
    linkInfo: str(r.linkInfo, 9),
    jobCode: str(r.jobCode, 9),
    status: r.status,
    ...(cutSnapshot ? { cutSnapshot } : {}),
    cutCount: cutCount ?? cutSnapshot?.length ?? 0,
    cut: r.cut === 'sent' || r.cut === 'skipped' ? r.cut : 'pending',
    ...(finite(r.cutSentAt, 0, 8.64e15) !== null ? { cutSentAt: r.cutSentAt as number } : {}),
  };
}

/** Newest first, capped at PRINT_JOB_LIMIT. */
export function listPrintJobs(): PrintJob[] {
  if (typeof window === 'undefined') return [];
  const arr = readJson<unknown[]>(JOBS_KEY);
  if (!Array.isArray(arr)) return [];
  const out: PrintJob[] = [];
  for (const raw of arr) {
    const job = sanitizeJob(raw);
    if (job && !out.some((j) => j.id === job.id)) out.push(job);
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, PRINT_JOB_LIMIT);
}

export function getPrintJob(id: string | null | undefined): PrintJob | null {
  if (!id) return null;
  return listPrintJobs().find((j) => j.id === id) ?? null;
}

/** Log a print. The cut snapshot is dropped (not the job) when too large. */
export function recordPrintJob(input: PrintJobInput): PrintJob {
  const prev = listPrintJobs();
  // Newest first even when the clock steps back between two prints.
  const ts = Math.max(Date.now(), (prev[0]?.ts ?? 0) + 1);
  const fits = !!input.cutSnapshot && cutPoints(input.cutSnapshot) <= MAX_SNAPSHOT_POINTS;
  const cutSnapshot = fits ? input.cutSnapshot : undefined;
  const cutCount = input.cutCount ?? cutSnapshot?.length ?? 0;
  const job: PrintJob = {
    ...input,
    id: newId(),
    ts,
    jobCode: makeJobCode(ts),
    cutSnapshot,
    cutCount,
    cut: cutCount > 0 && !!input.marks ? 'pending' : 'skipped',
  };
  writeJson(JOBS_KEY, [job, ...prev].slice(0, PRINT_JOB_LIMIT));
  return job;
}

/** Number of points across a path set. */
export function cutPoints(cuts: CutPath[]): number {
  let n = 0;
  for (const c of cuts) n += c.points.length;
  return n;
}

/** Update the cut state of a job (the plotter handoff does this). */
export function updatePrintJob(id: string, patch: Partial<Pick<PrintJob, 'cut' | 'cutSentAt' | 'status'>>): PrintJob | null {
  const jobs = listPrintJobs();
  const idx = jobs.findIndex((j) => j.id === id);
  if (idx < 0) return null;
  const next = { ...jobs[idx], ...patch };
  writeJson(JOBS_KEY, jobs.map((j, i) => (i === idx ? next : j)));
  return next;
}

export function removePrintJob(id: string): void {
  writeJson(JOBS_KEY, listPrintJobs().filter((j) => j.id !== id));
}

export function clearPrintJobs(): void {
  writeJson(JOBS_KEY, []);
}

/** Printed sheets that still owe a cut, newest first. */
export function pendingCutJobs(): PrintJob[] {
  return listPrintJobs().filter((j) => j.cut === 'pending' && j.cutCount > 0 && !!j.marks);
}

export function latestPrintJob(): PrintJob | null {
  return listPrintJobs()[0] ?? null;
}
