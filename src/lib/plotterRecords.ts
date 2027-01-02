/**
 * Plotter configuration records & job history.
 *
 * Two persisted collections in localStorage:
 *
 *  - Machines (`vector.plotter.machines`): named, saved snapshots of the
 *    full cutter setup (profile, dialect, force/speed, baud, flow, port,
 *    material, notes). Sign shops run several physical cutters; "one row
 *    per machine, named" beats re-dialing every knob after switching.
 *
 *  - Job log (`vector.plotter.joblog`): the last 50 sends — what went
 *    out, at which settings, how long it took, and whether it completed.
 *    The record to check when yesterday's job cut fine and today's doesn't.
 *
 *  - Cut records (`vector.plotter.cuts`, see the bottom of this file): the
 *    last 20 sends WITH THEIR BYTES — for "Cut again" and "Resume from
 *    path" without the document that made them.
 *
 * All blobs are sanitised on load; corrupt or hand-edited entries are
 * dropped rather than wedging the dialog.
 */

import type { PlotterOptions } from './plotter';
import type { FlowControl } from './plotterLink';

const MACHINES_KEY = 'vector.plotter.machines';
const JOBLOG_KEY = 'vector.plotter.joblog';
export const JOB_LOG_LIMIT = 50;

export interface MachineRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  profileId: string;
  format: 'gcode' | 'hpgl';
  opts: PlotterOptions;
  materialId: string;
  baud: number;
  flowControl: FlowControl;
  portPath: string;
  notes: string;
}

export type MachineDraft = Omit<MachineRecord, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

let idSeq = 1;
function newId(): string {
  return `machine-${Date.now().toString(36)}-${(idSeq++).toString(36)}`;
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

function isFiniteNum(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

function sanitizeMachine(raw: unknown): MachineRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MachineRecord>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.name !== 'string' || !r.name.trim()) return null;
  if (!r.opts || typeof r.opts !== 'object') return null;
  if (r.format !== 'gcode' && r.format !== 'hpgl') return null;
  return {
    id: r.id,
    name: r.name.trim().slice(0, 60),
    createdAt: isFiniteNum(r.createdAt, 0, 8.64e15) ? r.createdAt : Date.now(),
    updatedAt: isFiniteNum(r.updatedAt, 0, 8.64e15) ? r.updatedAt : Date.now(),
    profileId: typeof r.profileId === 'string' ? r.profileId : '',
    format: r.format,
    opts: r.opts,
    materialId: typeof r.materialId === 'string' ? r.materialId : '',
    baud: isFiniteNum(r.baud, 300, 1_000_000) ? Math.round(r.baud) : 9600,
    flowControl: r.flowControl === 'hardware' || r.flowControl === 'software' ? r.flowControl : 'none',
    portPath: typeof r.portPath === 'string' ? r.portPath.slice(0, 120) : '',
    notes: typeof r.notes === 'string' ? r.notes.slice(0, 2000) : '',
  };
}

/** Saved machines, oldest first. Corrupt rows are dropped. */
export function listMachines(): MachineRecord[] {
  if (typeof window === 'undefined') return [];
  const arr = readJson<unknown[]>(MACHINES_KEY);
  if (!Array.isArray(arr)) return [];
  const out: MachineRecord[] = [];
  for (const raw of arr) {
    const m = sanitizeMachine(raw);
    if (m && !out.some(x => x.id === m.id)) out.push(m);
  }
  return out;
}

/** Create or update (when `draft.id` matches an existing row). */
export function saveMachine(draft: MachineDraft): MachineRecord {
  const machines = listMachines();
  const existing = draft.id ? machines.find(m => m.id === draft.id) : undefined;
  const now = Date.now();
  const record: MachineRecord = {
    ...(existing ?? {}),
    ...draft,
    id: existing?.id ?? newId(),
    name: draft.name.trim().slice(0, 60) || existing?.name || 'Machine',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  } as MachineRecord;
  const next = existing ? machines.map(m => (m.id === record.id ? record : m)) : [...machines, record];
  writeJson(MACHINES_KEY, next);
  return record;
}

export function deleteMachine(id: string): void {
  writeJson(MACHINES_KEY, listMachines().filter(m => m.id !== id));
}

/* ------------------------------------------------------------------ */

export interface JobLogEntry {
  ts: number;
  kind: 'job' | 'test-cut';
  /** Where it went — link description or port path. */
  target: string;
  profileId: string;
  format: 'gcode' | 'hpgl';
  baud: number;
  paths: number;
  bytes: number;
  seconds: number;
  result: 'ok' | 'aborted' | 'error';
  materialId: string;
}

function sanitizeEntry(raw: unknown): JobLogEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<JobLogEntry>;
  if (r.kind !== 'job' && r.kind !== 'test-cut') return null;
  if (r.format !== 'gcode' && r.format !== 'hpgl') return null;
  if (r.result !== 'ok' && r.result !== 'aborted' && r.result !== 'error') return null;
  return {
    ts: isFiniteNum(r.ts, 0, 8.64e15) ? r.ts : Date.now(),
    kind: r.kind,
    target: typeof r.target === 'string' ? r.target.slice(0, 120) : '',
    profileId: typeof r.profileId === 'string' ? r.profileId : '',
    format: r.format,
    baud: isFiniteNum(r.baud, 300, 1_000_000) ? Math.round(r.baud) : 0,
    paths: isFiniteNum(r.paths, 0, 1e6) ? Math.round(r.paths) : 0,
    bytes: isFiniteNum(r.bytes, 0, 1e9) ? Math.round(r.bytes) : 0,
    seconds: isFiniteNum(r.seconds, 0, 8.64e7) ? Math.round(r.seconds * 10) / 10 : 0,
    result: r.result,
    materialId: typeof r.materialId === 'string' ? r.materialId : '',
  };
}

/** Newest first, capped at JOB_LOG_LIMIT. */
export function listJobLog(): JobLogEntry[] {
  if (typeof window === 'undefined') return [];
  const arr = readJson<unknown[]>(JOBLOG_KEY);
  if (!Array.isArray(arr)) return [];
  const out: JobLogEntry[] = [];
  for (const raw of arr) {
    const e = sanitizeEntry(raw);
    if (e) out.push(e);
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, JOB_LOG_LIMIT);
}

export function addJobLog(entry: Omit<JobLogEntry, 'ts'>): void {
  if (typeof window === 'undefined') return;
  const next = [{ ...entry, ts: Date.now() }, ...listJobLog()].slice(0, JOB_LOG_LIMIT);
  writeJson(JOBLOG_KEY, next);
}

export function clearJobLog(): void {
  writeJson(JOBLOG_KEY, []);
}

/* ------------------------------------------------------------------ */

/**
 * Cut records (`vector.plotter.cuts`): the last few jobs WITH THEIR BYTES.
 *
 * The job log above says what settings a send had; a cut record is the send
 * itself — kept so that "Cut again" needs no open document and a job that
 * stopped part-way can be resumed from the path it stopped at (AIDCut's
 * 切割记录 / 指定段恢复切割). Newest first; a record too long to keep is
 * still listed, without bytes. The whole store stays under a byte budget:
 * localStorage is shared with autosave, the machines and the materials, and
 * one 5 MB job must not squeeze them out.
 */

const CUTS_KEY = 'vector.plotter.cuts';
/** How many recent sends are listed. */
export const CUT_RECORD_LIMIT = 20;
/** Characters of payload kept in all records together (≈ twice that in bytes
 *  on disk — localStorage is UTF-16). One record over it keeps no bytes. */
export const CUT_RECORD_CHARS = 800_000;

/** The language a payload is written in — the abort snippet of a re-send
 *  (and whether it can be resumed) depends on it, not on today's settings. */
export type CutLang = 'gcode' | 'hpgl' | 'dmpl';

export interface CutRecord {
  id: string;
  ts: number;
  /** The open document's name when the job went out ('' = none). */
  name: string;
  kind: 'job' | 'test-cut';
  lang: CutLang;
  copies: number;
  rows: number;
  /** One piece, document mm. */
  widthMm: number;
  heightMm: number;
  /** Pen-down paths in the payload — the whole array, copies × rows. */
  paths: number;
  bytes: number;
  /** How long the transfer took (s). */
  seconds: number;
  result: 'ok' | 'aborted' | 'error';
  /** The 1-based path the transfer had reached when the send stopped; null
   *  for one that went out whole. The machine's buffer may have carried it
   *  a little further — the operator goes by the material. */
  stoppedAt: number | null;
  /** The exact bytes that went out; '' when too long to keep. */
  payload: string;
}

/** The open document's name, from the window title App keeps in sync
 *  ("● name — Anchorworks", or just "Anchorworks" when none is open);
 *  '' for an unnamed design. */
export function currentDocumentName(): string {
  if (typeof document === 'undefined') return '';
  const name = document.title.replace(/^●\s*/, '').replace(/\s*[—–-]\s*Anchorworks\s*$/i, '').trim();
  return /^anchorworks$/i.test(name) ? '' : name;
}

let cutSeq = 1;
function newCutId(): string {
  return `cut-${Date.now().toString(36)}-${(cutSeq++).toString(36)}`;
}

function sanitizeCutRecord(raw: unknown): CutRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<CutRecord>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (r.kind !== 'job' && r.kind !== 'test-cut') return null;
  if (r.lang !== 'gcode' && r.lang !== 'hpgl' && r.lang !== 'dmpl') return null;
  if (r.result !== 'ok' && r.result !== 'aborted' && r.result !== 'error') return null;
  if (typeof r.payload !== 'string') return null;
  return {
    id: r.id,
    ts: isFiniteNum(r.ts, 0, 8.64e15) ? r.ts : Date.now(),
    name: typeof r.name === 'string' ? r.name.slice(0, 80) : '',
    kind: r.kind,
    lang: r.lang,
    copies: isFiniteNum(r.copies, 1, 1000) ? Math.round(r.copies) : 1,
    rows: isFiniteNum(r.rows, 1, 1000) ? Math.round(r.rows) : 1,
    widthMm: isFiniteNum(r.widthMm, 0, 1e6) ? r.widthMm : 0,
    heightMm: isFiniteNum(r.heightMm, 0, 1e6) ? r.heightMm : 0,
    paths: isFiniteNum(r.paths, 0, 1e6) ? Math.round(r.paths) : 0,
    bytes: isFiniteNum(r.bytes, 0, 1e9) ? Math.round(r.bytes) : 0,
    seconds: isFiniteNum(r.seconds, 0, 8.64e7) ? Math.round(r.seconds * 10) / 10 : 0,
    result: r.result,
    stoppedAt: isFiniteNum(r.stoppedAt, 1, 1e6) ? Math.round(r.stoppedAt) : null,
    payload: r.payload,
  };
}

function writeCuts(records: CutRecord[]): void {
  try {
    window.localStorage.setItem(CUTS_KEY, JSON.stringify(records));
  } catch {
    // Over the quota (autosave has grown since): the list without its bytes
    // still tells the operator what went out when.
    try {
      window.localStorage.setItem(CUTS_KEY, JSON.stringify(records.map(r => ({ ...r, payload: '' }))));
    } catch { /* private mode — records just won't persist */ }
  }
}

/** Cut records, newest first, corrupt rows dropped. */
export function listCutRecords(): CutRecord[] {
  if (typeof window === 'undefined') return [];
  const arr = readJson<unknown[]>(CUTS_KEY);
  if (!Array.isArray(arr)) return [];
  const out: CutRecord[] = [];
  for (const raw of arr) {
    const r = sanitizeCutRecord(raw);
    if (r && !out.some(x => x.id === r.id)) out.push(r);
  }
  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, CUT_RECORD_LIMIT);
}

/** Add a send as the newest record. Returns it with its id; the oldest
 *  records give up their bytes first when the budget is passed. */
export function addCutRecord(entry: Omit<CutRecord, 'id' | 'ts'>): CutRecord {
  const record: CutRecord = { ...entry, id: newCutId(), ts: Date.now() };
  if (record.payload.length > CUT_RECORD_CHARS) record.payload = '';
  const list = [record, ...listCutRecords()].slice(0, CUT_RECORD_LIMIT);
  let total = list.reduce((n, r) => n + r.payload.length, 0);
  for (let i = list.length - 1; i > 0 && total > CUT_RECORD_CHARS; i--) {
    total -= list[i].payload.length;
    list[i] = { ...list[i], payload: '' };
  }
  if (typeof window !== 'undefined') writeCuts(list);
  return record;
}

/** How a finished send turned out (the record is written when the bytes
 *  START, the verdict when they end). */
export function updateCutRecord(id: string, patch: Partial<Pick<CutRecord, 'result' | 'seconds' | 'stoppedAt'>>): void {
  writeCuts(listCutRecords().map(r => (r.id === id ? { ...r, ...patch } : r)));
}

export function deleteCutRecord(id: string): void {
  writeCuts(listCutRecords().filter(r => r.id !== id));
}

export function clearCutRecords(): void {
  writeCuts([]);
}
