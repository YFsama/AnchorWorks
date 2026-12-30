import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPrintJobs,
  cutPoints,
  getPrintJob,
  latestPrintJob,
  listPrintJobs,
  makeJobCode,
  MAX_SNAPSHOT_POINTS,
  pendingCutJobs,
  PRINT_JOB_LIMIT,
  recordPrintJob,
  removePrintJob,
  updatePrintJob,
  type PrintJobInput,
} from '../printJobs';
import { defaultPrintPrep } from '../printPrep';
import type { CutPath } from '../../store/editor';

/**
 * printJobs — the print log and the "printed, not yet cut" queue the
 * plotter handoff reads. plotterRecords conventions: newest first, capped,
 * corrupt rows dropped, quota failures swallowed.
 */

const MARKS = { style: 'graphtec-arms' as const, armMm: 20, strokeMm: 0.7, rect: { x: 12, y: 12, w: 210, h: 297 } };

const cut = (id: string, n = 4): CutPath => ({
  id,
  points: Array.from({ length: n }, (_, i) => [i, i] as [number, number]),
  closed: true,
  kind: 'outline',
});

const input = (extra: Partial<PrintJobInput> = {}): PrintJobInput => ({
  label: 'stickers.svg',
  profileId: 'printer-a',
  profileName: 'Epson SC-F5006',
  printerName: 'EPSON_SCF5006',
  opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 },
  prep: { ...defaultPrintPrep, registrationMarks: true, regMarkStyle: 'graphtec-arms' },
  sheet: { w: 234, h: 321 },
  viewBox: { x: 0, y: 0, w: 800, h: 600 },
  scale: 0.2625,
  marks: MARKS,
  linkInfo: 'ANCHOR01',
  status: 'submitted',
  cutSnapshot: [cut('a'), cut('b')],
  cutCount: 2,
  ...extra,
});

beforeEach(() => {
  window.localStorage.clear();
});

describe('recordPrintJob', () => {
  it('logs a job with a valid Data-Link job code, newest first', () => {
    const a = recordPrintJob(input({ label: 'first' }));
    const b = recordPrintJob(input({ label: 'second' }));
    expect(listPrintJobs().map((j) => j.label)).toEqual(['second', 'first']);
    expect(a.id).toMatch(/^print-/);
    for (const job of [a, b]) {
      expect(job.jobCode).toMatch(/^A[0-9A-Z]{1,8}$/);
      expect(job.jobCode.length).toBeLessThanOrEqual(9);
    }
    expect(a.cutSnapshot).toHaveLength(2);
    expect(a.linkInfo).toBe('ANCHOR01');
  });

  it('stays newest first when the clock steps back between two prints', () => {
    const a = recordPrintJob(input({ label: 'first' }));
    const realNow = Date.now;
    Date.now = () => a.ts - 60_000;
    try {
      const b = recordPrintJob(input({ label: 'second' }));
      expect(b.ts).toBe(a.ts + 1);
      expect(listPrintJobs().map((j) => j.label)).toEqual(['second', 'first']);
    } finally {
      Date.now = realNow;
    }
  });

  it('a printed sheet with cut paths and marks owes a cut; anything else does not', () => {
    expect(recordPrintJob(input()).cut).toBe('pending');
    expect(recordPrintJob(input({ cutCount: 0, cutSnapshot: undefined })).cut).toBe('skipped');
    expect(recordPrintJob(input({ marks: undefined })).cut).toBe('skipped');
    expect(pendingCutJobs().map((j) => j.cut)).toEqual(['pending']);
  });

  it('derives cutCount from the snapshot when the caller did not count', () => {
    const job = recordPrintJob({ ...input(), cutCount: undefined as unknown as number });
    expect(job.cutCount).toBe(2);
    expect(job.cut).toBe('pending');
  });

  it('drops an oversized cut snapshot but keeps the job and its count', () => {
    const big: CutPath = { ...cut('big'), points: Array.from({ length: MAX_SNAPSHOT_POINTS + 1 }, () => [1, 1] as [number, number]) };
    const job = recordPrintJob(input({ cutSnapshot: [cut('small'), big], cutCount: 2 }));
    expect(job.cutSnapshot).toBeUndefined();
    expect(job.cutCount).toBe(2);
    expect(job.cut).toBe('pending');
    // … and it survives a reload the same way
    expect(getPrintJob(job.id)?.cutSnapshot).toBeUndefined();
    expect(getPrintJob(job.id)).toMatchObject({ cutCount: 2, cut: 'pending' });
    expect(cutPoints([big])).toBe(MAX_SNAPSHOT_POINTS + 1);
  });

  it('caps the log at PRINT_JOB_LIMIT', () => {
    for (let i = 0; i < PRINT_JOB_LIMIT + 5; i++) recordPrintJob(input({ label: `job ${i}` }));
    const jobs = listPrintJobs();
    expect(jobs).toHaveLength(PRINT_JOB_LIMIT);
    expect(jobs[0].label).toBe(`job ${PRINT_JOB_LIMIT + 4}`);
    expect(latestPrintJob()?.label).toBe(`job ${PRINT_JOB_LIMIT + 4}`);
  });
});

describe('cut state', () => {
  it('marks a sheet sent and keeps it out of the pending queue', () => {
    const job = recordPrintJob(input());
    const sent = updatePrintJob(job.id, { cut: 'sent', cutSentAt: 1234 })!;
    expect(sent.cut).toBe('sent');
    expect(pendingCutJobs()).toEqual([]);
    expect(getPrintJob(job.id)?.cutSentAt).toBe(1234);
    expect(updatePrintJob('nope', { cut: 'sent' })).toBeNull();
  });

  it('removes and clears', () => {
    const a = recordPrintJob(input());
    recordPrintJob(input({ label: 'b' }));
    removePrintJob(a.id);
    expect(listPrintJobs().map((j) => j.label)).toEqual(['b']);
    clearPrintJobs();
    expect(listPrintJobs()).toEqual([]);
    expect(getPrintJob(undefined)).toBeNull();
  });
});

describe('loading', () => {
  it('drops rows that lost the pieces the handoff needs', () => {
    const good = recordPrintJob(input({ label: 'good' }));
    const raw = [
      { ...good, id: 'no-viewbox', label: 'bad', viewBox: { x: 0, y: 0, w: 0, h: 0 } },
      { ...good, id: 'bad-status', status: 'printed' },
      { ...good, id: 'bad-sheet', sheet: { w: 'x', h: 1 } },
      { ...good, id: 'no-scale', scale: 0 },
      good,
      { ...good, id: 'dup', label: 'first dup' },
      { ...good, id: 'dup', label: 'second dup' },
      'junk',
      { ...good, id: 'ok', label: 'ok' },
    ];
    window.localStorage.setItem('vector.printer.jobs', JSON.stringify(raw));
    expect(listPrintJobs().map((j) => j.label).sort()).toEqual(['first dup', 'good', 'ok']);
  });

  it('sanitises a hand-edited snapshot and marks block', () => {
    const good = recordPrintJob(input());
    const raw = [{
      ...good,
      marks: { ...MARKS, style: 'laser', armMm: -1, rect: { x: 1, y: 1, w: 'x', h: 2 } },
      cutSnapshot: [{ id: 'p', points: [[0, 0], [1, 1]], closed: 'yes', kind: 'laser' }, { id: 'q', points: [[0, 0]], kind: 'outline', passes: 2, color: '#f00' }],
    }];
    window.localStorage.setItem('vector.printer.jobs', JSON.stringify(raw));
    const [job] = listPrintJobs();
    expect(job.marks).toBeUndefined(); // an unusable rect drops the block
    // a path with an unknown kind is refused …
    expect(job.cutSnapshot).toBeUndefined();
    const ok = [{
      ...good,
      cutSnapshot: [{ id: 'q', points: [[0, 0]], closed: true, kind: 'outline', passes: 2, color: '#f00' }],
    }];
    window.localStorage.setItem('vector.printer.jobs', JSON.stringify(ok));
    expect(listPrintJobs()[0].cutSnapshot).toEqual([{ id: 'q', points: [[0, 0]], closed: true, kind: 'outline', passes: 2, color: '#f00' }]);
  });
});

describe('makeJobCode', () => {
  it('is CODE39-safe Data-Link link info: ≤ 9 chars, never a leading G', () => {
    for (const ts of [0, 1, 1_700_000_000_000, Date.now(), 8.64e15]) {
      const code = makeJobCode(ts);
      expect(code.length).toBeLessThanOrEqual(9);
      expect(code).toMatch(/^A[0-9A-Z]*$/);
      expect(code.startsWith('G')).toBe(false);
    }
  });
});
