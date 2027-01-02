import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ModelsModule from '../epsonModels';
import {
  cleaningPayload, convertEwrDatabase, crossCheckEwr, ewrNameKey, expandEwrName, humanizeReportKey, slimEwrDatabase, validateEwrDatabase,
  EWR_DATABASE_URL, type EwrBody, type EwrDatabase,
} from '../epsonEwr';
import {
  decodeEpsonDate, eepromReadFrame, eepromWriteFrame, epsonBackupAddresses, epsonFactoryClean, epsonReadStats, epsonReadWaste,
  epsonResetWastePermanent, epsonRestoreBackup, parseEepromReads,
} from '../epsonMaint';
import { EPSON_MODELS } from '../epsonModels';
import { VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_MODEL, getVirtualPrinter, resetVirtualPrinter } from '../printerSimulator';

const MODEL = EPSON_MODELS[VIRTUAL_PRINTER_MODEL]!;
const V = { transport: 'virtual' as const };

const DB: EwrDatabase = {
  schema_version: 4,
  models: {
    'ET-9900': { spec: 'ET-9900-family', aliases: ['Epson ET-9900/9905'] },
    'Old R2': { rkey: 0x0213, rlen: 1, wlen: 1, mem_high: 255, pad_groups: [{ addresses: [6, 7, 12, 13], reset: [0, 0, 1, 244], counters: [{ desc: 'Main Pad Counter', bytes: [12, 13], max: 7800 }] }] },
    'Mystery 9': { rkey: 77, serial: [10, 11], wkey: 'Ojijxbuv' },
  },
  specs: {
    'ET-9900-family': {
      rkey: 13131, wkey1: 'Nihiwatu', serial: [216, 217], first_use: [755, 754], close: [{ addr: 256, and: 254 }],
      fatal: [{ kind: 'printer', slot: 1, addresses: [630, 631] }],
      identity: { head_id: [103, 104], net_id: [234, 235, 236, 237, 238, 239] },
      cleaning: { clean: { gentle: [1], normal: [2] }, charge: { normal: [255] } },
      pad_groups: [{ addresses: [64, 67], reset: [0, 94] }],
    },
  },
};

describe('EWR converter', () => {
  it('expands names and humanises report keys', () => {
    expect(expandEwrName('Epson L18050/L18058')).toEqual(['L18050', 'L18058']);
    expect(expandEwrName('ET-2812/2814/2816/2818')).toEqual(['ET-2812', 'ET-2814', 'ET-2816', 'ET-2818']);
    expect(expandEwrName('L11050/L11058')).toEqual(['L11050', 'L11058']);
    expect(ewrNameKey('Epson ET-2800 Series')).toBe('ET2800');
    expect(humanizeReportKey('total_print_cd_r_counter')).toBe('Total print CD-R counter');
    expect(humanizeReportKey('ink_replacement_counter_black_1s')).toBe('Ink replacement counter - Black 1s');
  });

  it('resolves family specs, shares a body between aliases and carries the info fields', () => {
    const { entries, stats } = convertEwrDatabase(DB);
    const e = entries['ET-9900']!;
    expect(entries['ET-9905']).toBe(e);
    expect(e.readKey).toEqual([75, 51]);
    expect(e.writeKey).toBe('Nihiwatu');
    expect(e.rawReset).toEqual({ 64: 0, 67: 94 });
    expect(e.resetCommit).toEqual({ 256: 254 });
    expect(e.firstUse).toEqual([754, 755]);
    expect(e.fatal).toEqual([{ kind: 'printer', slot: 1, oids: [630, 631] }]);
    expect(e.identity).toEqual({ headId: [103, 104], netId: [234, 235, 236, 237, 238, 239] });
    expect(e.cleaning?.clean).toEqual({ gentle: [1], normal: [2] });
    expect(cleaningPayload(e, 'clean', 'all', 'normal')).toBe(2);
    // 0xFF is listed where nobody knows what it does: nothing is sent.
    expect(cleaningPayload(e, 'charge')).toBeNull();
    expect(cleaningPayload(e, 'clean', 'all', 'strong')).toBeNull();
    expect(e.source).toBe('ewr');
    // Old R2 has pads but no write key, Mystery 9 neither: both read-only.
    expect(stats).toMatchObject({ models: 3, names: 4, bodies: 3, readOnly: 2, oneByteAddress: 1, malformed: [] });
  });

  it('keeps one-byte-address models readable and writable with narrow frames', () => {
    const old = convertEwrDatabase(DB).entries['Old R2']!;
    expect(old.addrBytes).toEqual({ read: 1, write: 1 });
    expect(old.mainWaste).toEqual({ oids: [12, 13], divider: 78 });
    expect(old.memHigh).toBe(255);
  });

  it('makes a model without reset addresses read-only, and reads a shifted key back to plain', () => {
    const { entries } = convertEwrDatabase(DB);
    const m = entries['Mystery 9']!;
    expect(m.writeKey).toBe('Nihiwatu');
    expect(m.rawReset).toEqual({});
    expect(m.mainWaste.oids).toEqual([]);
  });

  it('lets the base table win on shared names and skips what makes no sense', () => {
    const { entries, stats } = convertEwrDatabase({ models: { 'ET-2800': { rkey: 13898, wkey1: 'Maribaya', pad_groups: [{ addresses: [28], reset: [0] }] }, Junk: { pad_groups: [] } } }, { taken: ['ET2800'] });
    expect(entries['ET-2800']).toBeUndefined();
    expect(stats.noKey).toBe(1);
    const bad = convertEwrDatabase({ models: { X1: { rkey: 1, pad_groups: [{ addresses: [5, 5], reset: [0, 94] }] }, Y2: { rkey: 'nope' as unknown as number } } });
    expect(bad.stats.malformed.sort()).toEqual(['X1', 'Y2']);
    expect(bad.entries).toEqual({});
  });

  it('validates a downloaded file before anything is converted', () => {
    expect(() => validateEwrDatabase({ models: {} })).toThrow(/only 0 models/);
    expect(() => validateEwrDatabase([])).toThrow(/not a JSON object/);
    expect(() => validateEwrDatabase({ schema_version: 9, models: { a: { rkey: 1 } } })).toThrow(/newer/);
    const many = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`M${i}`, { pad_groups: [] }]));
    expect(() => validateEwrDatabase({ models: many })).toThrow(/read key/);
    expect(validateEwrDatabase({ models: { ...many, a: { rkey: 1 } } }).models.a).toEqual({ rkey: 1 });
  });

  it('cross-checks the two sources on the models both know', () => {
    const base = { 'ET-2800': { ...MODEL } };
    const same = { 'Epson ET-2800 Series': { ...MODEL }, L18050: { ...MODEL, readKey: [75, 51] as [number, number] } };
    expect(crossCheckEwr(same, base)).toEqual({ shared: 1, agree: 1 });
    expect(crossCheckEwr({ 'ET-2800': { ...MODEL, readKey: [1, 2] } }, base)).toEqual({ shared: 1, agree: 0 });
    expect(crossCheckEwr({ 'ET-2800': { ...MODEL, writeKey: '' } }, base)).toEqual({ shared: 1, agree: 1 });
  });

  it('slims a database to what the converter reads', () => {
    const slim = slimEwrDatabase({ schema_version: 4, keyless_models: { a: {} }, models: { X: { ...DB.models['Mystery 9'], access: 'raw', ink_groups: [], wkey: 'Ojijxbuv', brand: 'x' } }, specs: DB.specs });
    expect(slim.keyless_models).toBeUndefined();
    expect(slim.models.X).toEqual({ rkey: 77, serial: [10, 11], wkey: 'Ojijxbuv' });
    expect(JSON.stringify(slim).length).toBeLessThan(JSON.stringify(DB).length);
  });
});

describe('EWR database download', () => {
  let models: typeof ModelsModule;
  const STORE = 'vector.epson.models.ewr';

  /** A database large enough to be EWR's: 40 base-table names (keys right or
   *  wrong) plus 560 new ones, one of them through an alias. */
  const bigDatabase = (agree: boolean): EwrDatabase => {
    const out: Record<string, EwrBody> = {};
    Object.keys(EPSON_MODELS).slice(0, 40).forEach((n, i) => {
      const e = EPSON_MODELS[n]!;
      out[n] = { rkey: e.readKey[0] + e.readKey[1] * 256, wkey1: agree ? e.writeKey : 'XXXXXXXX', pad_groups: [{ addresses: [28], reset: [0] }], ...(i === 0 ? { aliases: ['ZZ-ALIAS-9'] } : {}) };
    });
    for (let i = 0; i < 560; i++) out[`ZZ-${String(i).padStart(4, '0')}`] = { rkey: 1000 + i, wkey1: 'Nihiwatu', pad_groups: [{ addresses: [28], reset: [0] }] };
    return { schema_version: 4, models: out };
  };
  const serve = (body: string, status = 200) => {
    // A fresh Response per call: a body can be read once.
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(body, { status })));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    models = await import('../epsonModels');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('loads the bundled snapshot first, then installs a download that passes the checks', async () => {
    expect(await models.ensureEpsonModelDatabase()).toBe(true);
    expect(models.epsonDatabaseInfo()).toMatchObject({ origin: 'bundled', schemaVersion: 4 });
    expect(models.lookupEpsonModel('L18050')?.source).toBe('ewr');
    expect(localStorage.getItem(STORE)).toBeNull();

    const fetchMock = serve(JSON.stringify(bigDatabase(true)));
    const r = await models.refreshEpsonModelDatabase();
    expect(fetchMock).toHaveBeenCalledWith(EWR_DATABASE_URL, expect.objectContaining({ cache: 'no-store' }));
    expect(r).toMatchObject({ status: 'updated', names: 561, readOnly: 0 });
    expect(r.status === 'updated' ? r.info : {}).toMatchObject({ origin: 'downloaded', models: 600 });
    expect(models.epsonDatabaseInfo()?.origin).toBe('downloaded');
    expect(models.lookupEpsonModel('ZZ-0559')?.readKey).toEqual([(1000 + 559) & 0xff, (1000 + 559) >> 8]);
    expect(models.lookupEpsonModel('ZZ-ALIAS-9')).not.toBeNull();
    // The base table still wins where both know a printer.
    expect(models.lookupEpsonModel('ET-2400')).toBe(models.EPSON_MODELS['ET-2400']);
    expect(JSON.parse(localStorage.getItem(STORE)!)).toMatchObject({ schemaVersion: 4, fetchedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });

    // The same file again is the same table.
    const again = await models.refreshEpsonModelDatabase();
    expect(again.status).toBe('unchanged');
  });

  it('keeps the table it has when the download disagrees with the base table or is not a database', async () => {
    await models.ensureEpsonModelDatabase();
    serve(JSON.stringify(bigDatabase(false)));
    expect(await models.refreshEpsonModelDatabase()).toMatchObject({ status: 'failed', reason: expect.stringMatching(/disagrees with the base table on 40 of 40/) });
    serve('<html>maintenance</html>');
    expect(await models.refreshEpsonModelDatabase()).toMatchObject({ status: 'failed', reason: /not JSON/ });
    serve('{}', 503);
    expect(await models.refreshEpsonModelDatabase()).toMatchObject({ status: 'failed', reason: /HTTP 503/ });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await models.refreshEpsonModelDatabase()).toMatchObject({ status: 'failed', reason: 'Failed to fetch' });
    expect(models.epsonDatabaseInfo()?.origin).toBe('bundled');
    expect(models.lookupEpsonModel('L18050')).not.toBeNull();
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it('prefers a stored copy that is not older than the snapshot, and drops a corrupt one', async () => {
    serve(JSON.stringify(bigDatabase(true)));
    await models.ensureEpsonModelDatabase();
    await models.refreshEpsonModelDatabase();
    vi.resetModules();
    models = await import('../epsonModels');
    await models.ensureEpsonModelDatabase();
    expect(models.epsonDatabaseInfo()?.origin).toBe('downloaded');
    expect(models.lookupEpsonModel('ZZ-0001')).not.toBeNull();

    localStorage.setItem(STORE, JSON.stringify({ fetchedAt: '2999-01-01T00:00:00.000Z', sha256: '00', schemaVersion: 4, data: { models: { broken: true } } }));
    vi.resetModules();
    models = await import('../epsonModels');
    await models.ensureEpsonModelDatabase();
    expect(models.epsonDatabaseInfo()?.origin).toBe('bundled');
    expect(localStorage.getItem(STORE)).toBeNull();
  });
});

describe('protocol: narrow frames, identity-safe restore, info rows, factory cleaning', () => {
  beforeEach(() => resetVirtualPrinter());

  it('builds and parses one-byte-address frames', () => {
    expect(eepromReadFrame([19, 0], 0x2a, 1)).toEqual([0x7c, 0x7c, 6, 0, 19, 0, 0x41, 0xbe, 0xa0, 0x2a]);
    expect(eepromReadFrame([19, 0], 0x12a, 2)).toEqual([0x7c, 0x7c, 7, 0, 19, 0, 0x41, 0xbe, 0xa0, 0x2a, 1]);
    const w = eepromWriteFrame([19, 0], 'Nihiwatu', 0x2a, 5, 1);
    expect(w.slice(0, 8)).toEqual([0x7c, 0x7c, 15, 0, 19, 0, 0x42, 0xbd]);
    expect(w).toHaveLength(19);
    expect(parseEepromReads(new TextEncoder().encode('@BDC PS\r\nEE:0a35; EE:00b312;\r\n'))).toEqual([{ addr: 10, value: 0x35 }, { addr: 0xb3, value: 0x12 }]);
  });

  it('reads and resets a one-byte-address model through the simulator', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    const old = { ...MODEL, addrBytes: { read: 1 as const, write: 1 as const }, mainWaste: { oids: [12, 13], divider: 78 }, borderlessWaste: undefined, thirdWaste: undefined, rawReset: { 12: 1, 13: 244 } };
    sim.eeprom.set(12, 0xc4);
    sim.eeprom.set(13, 0x17);
    const r = await epsonReadWaste(VIRTUAL_PRINTER_ID, old, V);
    expect(r.readings).toEqual([{ label: 'Main waste pad', percent: 78, oids: [12, 13] }]);
    const reset = await epsonResetWastePermanent(VIRTUAL_PRINTER_ID, old, V);
    expect(reset.ok).toBe(true);
    expect([sim.eeprom.get(12), sim.eeprom.get(13)]).toEqual([1, 244]);
    expect(epsonBackupAddresses(old).every(a => a <= 0xff)).toBe(true);
    expect(epsonBackupAddresses(old)).toHaveLength(256);
  });

  it('never writes the unit identity back, and refuses a read-only model', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    const withHead = { ...MODEL, identity: { headId: [103, 104] } };
    sim.eeprom.set(103, 0x77);
    const r = await epsonRestoreBackup(VIRTUAL_PRINTER_ID, withHead, { app: 'AnchorWorks', kind: 'epson-eeprom', model: 'ET-2800', savedAt: '2027-01-02T00:00:00.000Z', values: { '48': 1, '103': 0, '1604': 65 } }, V);
    expect(r.skipped).toEqual([{ addr: 103, reason: 'identity' }, { addr: 1604, reason: 'identity' }]);
    expect(r.ok).toBe(true);
    expect(sim.eeprom.get(48)).toBe(1);
    expect(sim.eeprom.get(103)).toBe(0x77);
    await expect(epsonRestoreBackup(VIRTUAL_PRINTER_ID, { ...MODEL, writeKey: '' }, { app: 'AnchorWorks', kind: 'epson-eeprom', model: 'ET-2800', savedAt: '', values: { '48': 1 } }, V)).rejects.toThrow(/read-only/);
    expect(epsonBackupAddresses(withHead)).toEqual(expect.arrayContaining([103, 104, 1604, 1613]));
  });

  it('reads the first-use date, the fatal-error slots and the identity as text rows', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    sim.eeprom.set(755, 0x32);
    sim.eeprom.set(754, 0x6e);
    sim.eeprom.set(630, 0x0a);
    sim.eeprom.set(631, 0x00);
    sim.eeprom.set(103, 1);
    sim.eeprom.set(104, 0x22);
    [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff].forEach((b, i) => sim.eeprom.set(234 + i, b));
    sim.eeprom.set(453, 0x1b);
    const m = {
      ...MODEL, stats: { 'Total print page counter': [776, 775, 774, 773] }, firstUse: [755, 754], fatal: [{ kind: 'printer', slot: 1, oids: [630, 631] }],
      fatalLog: [453, 452], identity: { headId: [103, 104], netId: [234, 235, 236, 237, 238, 239] },
    };
    const rows = await epsonReadStats(VIRTUAL_PRINTER_ID, m, V);
    expect(rows.find(r => r.name === 'First use date')).toEqual({ name: 'First use date', value: 0x326e, text: '2025-03-14' });
    expect(rows.find(r => r.name === 'Last fatal error')).toEqual({ name: 'Last fatal error', detail: 'printer · #1', value: 10, text: '0x000A' });
    expect(rows.find(r => r.name === 'Fatal error log')?.text?.startsWith('1B ')).toBe(true);
    expect(rows.find(r => r.name === 'Head ID')).toEqual({ name: 'Head ID', value: null, text: '01 22' });
    expect(rows.find(r => r.name === 'MAC address')).toEqual({ name: 'MAC address', value: null, text: 'AA-BB-CC-DD-EE-FF' });
    expect(decodeEpsonDate(0)).toBeNull();
    expect(decodeEpsonDate(25 * 512 + 3 * 32 + 14)).toBe('2025-03-14');
  });

  it('sends the factory cleaning command, watches the printer work, and sends nothing without a payload', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    const m = { ...MODEL, cleaning: { clean: { gentle: [1], normal: [2] }, charge: { normal: [4] } } };
    const seen: string[] = [];
    const cleaningsBefore = sim.state.cleaningCount;
    const r = await epsonFactoryClean(VIRTUAL_PRINTER_ID, m, 'clean', { ...V, level: 'normal', pollMs: 20, onProgress: s => seen.push(s) });
    expect(r).toMatchObject({ payload: 2, accepted: true, phase: 'done' });
    expect(seen).toContain('Busy');
    expect(sim.state.cleaningCount).toBe(cleaningsBefore + 1);
    expect(await epsonFactoryClean(VIRTUAL_PRINTER_ID, m, 'clean', { ...V, level: 'strong' })).toMatchObject({ payload: null, phase: 'not-sent' });
    expect(await epsonFactoryClean(VIRTUAL_PRINTER_ID, { ...MODEL, cleaning: { charge: { normal: [255] } } }, 'charge', { ...V, pollMs: 5, startMs: 0 })).toMatchObject({ payload: null, phase: 'not-sent' });
    sim.loadScenario('paper-jam');
    expect(await epsonFactoryClean(VIRTUAL_PRINTER_ID, m, 'charge', { ...V, pollMs: 5, startMs: 0 })).toMatchObject({ payload: 4, accepted: false, phase: 'refused' });
    sim.loadScenario('healthy');
    expect(await epsonFactoryClean(VIRTUAL_PRINTER_ID, m, 'charge', { ...V, pollMs: 5, startMs: 0 })).toMatchObject({ accepted: true, phase: 'done' });
  });
});
