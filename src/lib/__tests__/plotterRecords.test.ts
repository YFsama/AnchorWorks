import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  listMachines, saveMachine, deleteMachine,
  listJobLog, addJobLog, clearJobLog, JOB_LOG_LIMIT,
  addCutRecord, listCutRecords, updateCutRecord, deleteCutRecord, clearCutRecords, currentDocumentName,
  CUT_RECORD_LIMIT, CUT_RECORD_CHARS,
  type MachineDraft, type CutRecord,
} from '../plotterRecords';
import { defaultPlotterOptions } from '../plotter';

function draft(name: string, extra: Partial<MachineDraft> = {}): MachineDraft {
  return {
    name,
    profileId: 'china-clone',
    format: 'hpgl',
    opts: defaultPlotterOptions,
    materialId: 'sign-vinyl',
    baud: 9600,
    flowControl: 'none',
    portPath: 'COM3',
    notes: '',
    ...extra,
  };
}

describe('machine records', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('saves and lists machines, trimming names', () => {
    const rec = saveMachine(draft('  主刻字机  '));
    expect(rec.name).toBe('主刻字机');
    const all = listMachines();
    expect(all).toHaveLength(1);
    expect(all[0].baud).toBe(9600);
    expect(all[0].profileId).toBe('china-clone');
    expect(typeof rec.createdAt).toBe('number');
  });

  it('updates in place, keeping createdAt', () => {
    const rec = saveMachine(draft('Liyu'));
    const updated = saveMachine({ ...draft('Liyu SC-631', { baud: 19200 }), id: rec.id });
    expect(updated.id).toBe(rec.id);
    expect(updated.createdAt).toBe(rec.createdAt);
    expect(listMachines()).toHaveLength(1);
    expect(listMachines()[0].baud).toBe(19200);
  });

  it('deletes machines', () => {
    const rec = saveMachine(draft('temp'));
    deleteMachine(rec.id);
    expect(listMachines()).toHaveLength(0);
    // idempotent
    expect(() => deleteMachine(rec.id)).not.toThrow();
  });

  it('drops corrupt rows instead of crashing', () => {
    window.localStorage.setItem('vector.plotter.machines', JSON.stringify([
      { id: 'x', name: 'ok', format: 'hpgl', opts: defaultPlotterOptions },
      { id: 'y' }, // no name/format → dropped
      'garbage',
    ]));
    const all = listMachines();
    expect(all).toHaveLength(1);
    expect(all[0].name).toBe('ok');
  });
});

describe('job log', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('records entries newest-first', async () => {
    const base = {
      kind: 'job' as const,
      target: 'COM3 @ 9600',
      profileId: 'china-clone',
      format: 'hpgl' as const,
      baud: 9600,
      paths: 12,
      bytes: 4096,
      result: 'ok' as const,
      materialId: 'sign-vinyl',
    };
    addJobLog({ ...base, seconds: 3.2 });
    await new Promise(r => setTimeout(r, 5));
    addJobLog({ ...base, kind: 'test-cut', seconds: 0.4 });
    const log = listJobLog();
    expect(log).toHaveLength(2);
    expect(log[0].kind).toBe('test-cut');
    expect(log[0].bytes).toBe(4096);
    expect(log[1].kind).toBe('job');
    expect(log[0].ts).toBeGreaterThanOrEqual(log[1].ts);
  });

  it('caps history at the limit', () => {
    for (let i = 0; i < JOB_LOG_LIMIT + 10; i++) {
      addJobLog({
        kind: 'job', target: 'COM3', profileId: '', format: 'hpgl',
        baud: 9600, paths: 1, bytes: 10, seconds: 0.1, result: 'ok', materialId: '',
      });
    }
    expect(listJobLog()).toHaveLength(JOB_LOG_LIMIT);
  });

  it('clears and survives corrupt blobs', () => {
    addJobLog({ kind: 'job', target: 'x', profileId: '', format: 'hpgl', baud: 9600, paths: 1, bytes: 1, seconds: 0.1, result: 'ok', materialId: '' });
    clearJobLog();
    expect(listJobLog()).toHaveLength(0);
    window.localStorage.setItem('vector.plotter.joblog', '{{{');
    expect(listJobLog()).toHaveLength(0);
  });
});

describe('cut records (the last sends with their bytes)', () => {
  const entry = (payload: string, over: Partial<Omit<CutRecord, 'id' | 'ts'>> = {}) => ({
    name: 'sticker', kind: 'job' as const, lang: 'hpgl' as const, copies: 2, rows: 3, widthMm: 120, heightMm: 80,
    paths: 6, bytes: payload.length, seconds: 0, result: 'ok' as const, stoppedAt: null, payload, ...over,
  });

  beforeEach(() => {
    window.localStorage.clear();
  });

  it('adds a send newest-first, with its bytes, and gives it its verdict later', () => {
    const a = addCutRecord(entry('IN;SP1;\nPU;PA0,0;\nPD40,0;\n'));
    expect(a.id).toMatch(/^cut-/);
    expect(a.ts).toBeGreaterThan(0);
    expect(a.payload).toContain('PD40,0;');
    const b = addCutRecord(entry('IN;SP1;\nPD80,0;\n', { kind: 'test-cut', lang: 'dmpl' }));
    const list = listCutRecords();
    expect(list.map(r => r.id)).toEqual([b.id, a.id]);
    expect(list[0].lang).toBe('dmpl');

    updateCutRecord(a.id, { result: 'aborted', seconds: 1.5, stoppedAt: 3 });
    const again = listCutRecords();
    expect(again[1]).toMatchObject({ result: 'aborted', seconds: 1.5, stoppedAt: 3, paths: 6 });
    expect(again[0].result).toBe('ok');
    // Updating an id that is not there changes nothing.
    updateCutRecord('cut-nope', { result: 'error' });
    expect(listCutRecords()).toHaveLength(2);
  });

  it('deletes one, clears all', () => {
    const a = addCutRecord(entry('a'));
    const b = addCutRecord(entry('b'));
    deleteCutRecord(a.id);
    expect(listCutRecords().map(r => r.id)).toEqual([b.id]);
    clearCutRecords();
    expect(listCutRecords()).toHaveLength(0);
  });

  it('lists the newest CUT_RECORD_LIMIT, the oldest giving up their bytes first past the budget', () => {
    const big = 'x'.repeat(60_000); // 60 KB each: 20 would be 1.2 MB, over CUT_RECORD_CHARS
    const ids: string[] = [];
    for (let i = 0; i < CUT_RECORD_LIMIT + 5; i++) ids.push(addCutRecord(entry(big)).id);
    const list = listCutRecords();
    expect(list).toHaveLength(CUT_RECORD_LIMIT);
    expect(list[0].id).toBe(ids[ids.length - 1]);
    // Newest first keep their bytes; the oldest listed ones were blanked to fit.
    expect(list.slice(0, 13).every(r => r.payload === big)).toBe(true);
    expect(list.slice(13).every(r => r.payload === '')).toBe(true);
    expect(list.reduce((n, r) => n + r.payload.length, 0)).toBeLessThanOrEqual(CUT_RECORD_CHARS);
  });

  it('one send over the budget on its own is listed without its bytes', () => {
    const huge = 'y'.repeat(CUT_RECORD_CHARS + 1);
    const rec = addCutRecord(entry(huge));
    expect(rec.payload).toBe('');
    expect(listCutRecords()[0]).toMatchObject({ bytes: huge.length, paths: 6, payload: '' });
  });

  it('survives a full localStorage: the list goes on without its bytes', () => {
    const a = addCutRecord(entry('IN;'));
    const setItem = window.localStorage.setItem.bind(window.localStorage);
    let calls = 0;
    // jsdom hands out a fresh wrapper per `window.localStorage` access: the
    // prototype is the one place every call goes through.
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      calls += 1;
      if (calls === 1) throw new Error('QuotaExceededError');
      setItem(key, value);
    });
    addCutRecord(entry('IN;SP1;'));
    spy.mockRestore();
    const list = listCutRecords();
    expect(list).toHaveLength(2);
    expect(list[1].id).toBe(a.id);
    expect(list.every(r => r.payload === '')).toBe(true);
  });

  it('drops corrupt rows instead of wedging the list', () => {
    window.localStorage.setItem('vector.plotter.cuts', JSON.stringify([
      { ...entry('IN;'), id: 'ok' },
      { ...entry('IN;'), id: 'no-lang', lang: 'hpgl-2' },
      { ...entry('IN;'), id: 'bad-result', result: 'done' },
      { id: 'no-payload', kind: 'job', lang: 'hpgl', result: 'ok' },
      42,
    ]));
    expect(listCutRecords().map(r => r.id)).toEqual(['ok']);
  });

  it('the job name comes from the window title App keeps in sync', () => {
    document.title = 'sticker sheet — Anchorworks';
    expect(currentDocumentName()).toBe('sticker sheet');
    document.title = '● 车贴 — Anchorworks';
    expect(currentDocumentName()).toBe('车贴');
    document.title = 'Anchorworks';
    expect(currentDocumentName()).toBe('');
    document.title = '● Anchorworks';
    expect(currentDocumentName()).toBe('');
    document.title = '';
  });
});
