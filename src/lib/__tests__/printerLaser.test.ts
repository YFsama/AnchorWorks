import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The laser side of the status tool: the virtual bizhub C360i, the Konica
 * Minolta trouble-code knowledge base, and the Auto transport reading a
 * non-Epson queue over the network (the runtime bridge scripted into a
 * small SNMP agent / IPP server, as printerMib.test.ts does).
 */

const net = vi.hoisted(() => ({
  tauri: false,
  rows: [] as unknown[],
  oids: new Map<string, unknown>(),
  v1Style: false,
  silent: false,
  ipp: null as unknown,
  ippFails: true,
  calls: [] as string[],
}));

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => net.tauri,
    callNative: async <T>(cmd: string, args: Record<string, unknown>, webFallback: () => Promise<T> | T): Promise<T> => {
      if (!net.tauri) return await webFallback();
      net.calls.push(cmd);
      if (cmd === 'printers_list') return net.rows as T;
      if (cmd === 'printer_spooler_status') return { name: 'HP', port: 'WSD-x', driver: 'HP', status: 0, attributes: 0, jobCount: 0, averagePpm: 0 } as T;
      if (cmd === 'printer_spooler_jobs') return [] as T;
      if (cmd === 'snmp_get') {
        const oids = args.oids as string[];
        const version = args.version as string;
        if (net.silent) throw new Error('no SNMP answer from 192.0.2.9 (161/udp)');
        const out: unknown[] = [];
        for (const [i, o] of oids.entries()) {
          const vb = net.oids.get(o);
          if (vb !== undefined) { out.push(vb); continue; }
          if (net.v1Style || version === '1') throw new Error(`SNMP error-status 2 (noSuchName) at varbind ${i + 1}`);
          out.push({ oid: o, type: 'noSuchInstance', value: null, text: null, hex: null });
        }
        return out as T;
      }
      if (cmd === 'ipp_get_printer_attributes') {
        if (net.ippFails) throw new Error('IPP: no answer on 631 (connection refused)');
        return net.ipp as T;
      }
      throw new Error(`unexpected command ${cmd}`);
    },
  };
});

import {
  diagnose, lookupErrorCode, normalizeCode, errorCodeById,
} from '../printerErrors';
import {
  getPrinterSnapshot, loadCachedSnapshot, pollNetworkTier, pollPrinterStatus, pollSpoolerTier, setPrinterSnapshot, toCachedSnapshot,
} from '../printerStatus';
import { KM_CODES } from '../printerKmCodes';
import { MIB, oid, type SnmpVarbind } from '../printerMib';
import { LASER_SIM_SCENARIOS, VIRTUAL_LASER_HOST, VIRTUAL_LASER_ID, VIRTUAL_LASER_NAME, getLaserScenario, isVirtualLaser, laserCoarseStatus, setLaserScenario, virtualLaserMib } from '../virtualLaser';
import { virtualPrinterRow, virtualPrinterRows } from '../printerSimulator';

const num = (o: string, value: number): SnmpVarbind => ({ oid: o, type: 'Integer', value, text: String(value), hex: null });
const str = (o: string, text: string): SnmpVarbind => ({ oid: o, type: 'OctetString', value: null, text, hex: '00' });

/** A bizhub-shaped RFC 3805 agent: black toner, waste toner, two trays, a trouble code in the alert table. */
function bizhubAgent(): Map<string, unknown> {
  const s = (c: number, r: number) => oid(MIB.prtMarkerSupplies, c, 1, r);
  const i = (c: number, r: number) => oid(MIB.prtInput, c, 1, r);
  const a = (c: number, r: number) => oid(MIB.prtAlert, c, 1, r);
  return new Map<string, unknown>([
    [MIB.sysDescr, str(MIB.sysDescr, 'KONICA MINOLTA C360iSeriesPCL')],
    [MIB.sysObjectID, { oid: MIB.sysObjectID, type: 'ObjectIdentifier', value: null, text: '1.3.6.1.4.1.18334.1.1.2.1.1', hex: null }],
    [MIB.sysName, str(MIB.sysName, 'C360i')],
    [MIB.hrDeviceDescr, str(MIB.hrDeviceDescr, 'KONICA MINOLTA C360iSeriesPCL')],
    [MIB.hrDeviceStatus, num(MIB.hrDeviceStatus, 2)],
    [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 4)],
    [MIB.hrPrinterDetectedErrorState, { oid: MIB.hrPrinterDetectedErrorState, type: 'OctetString', value: null, text: null, hex: '2000' }], // bit 2 lowToner
    [MIB.prtGeneralSerialNumber, str(MIB.prtGeneralSerialNumber, 'A1B2C3D4')],
    [MIB.prtInputDefaultIndex, num(MIB.prtInputDefaultIndex, 1)],
    [MIB.prtMarkerLifeCount, num(MIB.prtMarkerLifeCount, 184223)],
    [s(4, 1), num(s(4, 1), 2)], [s(5, 1), num(s(5, 1), 3)], [s(6, 1), str(s(6, 1), 'Toner Cartridge Black TN-322K')], [s(7, 1), num(s(7, 1), 19)], [s(8, 1), num(s(8, 1), 100)], [s(9, 1), num(s(9, 1), 68)],
    [s(4, 2), num(s(4, 2), 3)], [s(5, 2), num(s(5, 2), 4)], [s(6, 2), str(s(6, 2), 'Waste Toner Box T-12')], [s(7, 2), num(s(7, 2), 19)], [s(8, 2), num(s(8, 2), 100)], [s(9, 2), num(s(9, 2), 34)],
    [i(2, 1), num(i(2, 1), 3)], [i(3, 1), num(i(3, 1), 4)], [i(4, 1), num(i(4, 1), 210000)], [i(6, 1), num(i(6, 1), 210000)], [i(7, 1), num(i(7, 1), 297000)], [i(8, 1), num(i(8, 1), 8)], [i(9, 1), num(i(9, 1), 500)], [i(10, 1), num(i(10, 1), 310)], [i(11, 1), num(i(11, 1), 0)], [i(13, 1), str(i(13, 1), 'Tray 1')],
    [i(2, 2), num(i(2, 2), 3)], [i(3, 2), num(i(3, 2), 4)], [i(4, 2), num(i(4, 2), 210000)], [i(6, 2), num(i(6, 2), 210000)], [i(7, 2), num(i(7, 2), 297000)], [i(8, 2), num(i(8, 2), 8)], [i(9, 2), num(i(9, 2), 500)], [i(10, 2), num(i(10, 2), 0)], [i(11, 2), num(i(11, 2), 0x08)], [i(13, 2), str(i(13, 2), 'Tray 2')],
    [a(2, 1), num(a(2, 1), 4)], [a(4, 1), num(a(4, 1), 8)], [a(5, 1), num(a(5, 1), 2)], [a(7, 1), num(a(7, 1), 808)], [a(8, 1), str(a(8, 1), 'Tray 2 out of paper')],
    [oid(MIB.prtConsoleDisplayBufferText, 1, 1), str(oid(MIB.prtConsoleDisplayBufferText, 1, 1), 'Add paper: Tray 2')],
  ]);
}

const ippReply = () => ({
  uri: '/ipp/print', status: 0,
  attributes: [
    { name: 'printer-make-and-model', values: [{ type: 'textWithoutLanguage', value: null, text: 'HP LaserJet M232dw' }] },
    { name: 'printer-state', values: [{ type: 'enum', value: 3, text: null }] },
    { name: 'marker-names', values: [{ type: 'nameWithoutLanguage', value: null, text: 'Black Cartridge HP W1370A' }] },
    { name: 'marker-types', values: [{ type: 'keyword', value: null, text: 'toner' }] },
    { name: 'marker-levels', values: [{ type: 'integer', value: 45, text: null }] },
    { name: 'marker-high-levels', values: [{ type: 'integer', value: 100, text: null }] },
  ],
});

const hpRow = {
  name: 'HP LaserJet M232dw', port: 'WSD-7eee1cb0', driver: 'HP LaserJet M232dw PCL', isNetwork: true, status: 'idle', isEpson: false, isDefault: false,
  host: 'fe80::1%14', hostSource: 'wsd', vendor: 'hp',
};

beforeEach(() => {
  net.tauri = false;
  net.rows = [];
  net.oids = new Map();
  net.v1Style = false;
  net.silent = false;
  net.ipp = null;
  net.ippFails = true;
  net.calls = [];
  setPrinterSnapshot(null);
  localStorage.clear();
  setLaserScenario('healthy');
});

/* ---------------- virtual laser ---------------- */

describe('the virtual laser', () => {
  it('is a third virtual queue: a Konica Minolta on the network, not an Epson', () => {
    expect(isVirtualLaser(VIRTUAL_LASER_ID)).toBe(true);
    expect(isVirtualLaser(VIRTUAL_LASER_NAME)).toBe(true);
    expect(isVirtualLaser('EPSON L3250')).toBe(false);
    const row = virtualPrinterRows().find(r => r.name === VIRTUAL_LASER_ID)!;
    expect(row.isEpson).toBe(false);
    expect(row.vendor).toBe('konica-minolta');
    expect(row.host).toBe(VIRTUAL_LASER_HOST);
    expect(row.isNetwork).toBe(true);
    expect(virtualPrinterRow(VIRTUAL_LASER_ID).driver).toContain('C360i');
    expect(LASER_SIM_SCENARIOS.map(s => s.id)).toEqual(['healthy', 'toner-low', 'tray-empty', 'paper-jam', 'trouble-code', 'waste-full', 'drum-near-end', 'toner-out', 'banner-wait', 'printing', 'offline']);
  });

  it('reports a bizhub: four toners, a waste box, a drum, two A4 cassettes and a bypass', () => {
    const mib = virtualLaserMib('healthy');
    expect(mib.source).toBe('snmp');
    expect(mib.vendor).toBe('konica-minolta');
    expect(mib.model).toContain('C360i');
    expect(mib.supplies.map(s => [s.type, s.color, s.receptacle])).toEqual([
      ['toner', 'K', false], ['toner', 'C', false], ['toner', 'M', false], ['toner', 'Y', false], ['wasteToner', 'other', true], ['opc', 'other', false],
    ]);
    expect(mib.trays.map(t => [t.name, t.media, t.capacityUnit])).toEqual([['Tray 1', 'A4', 'sheets'], ['Tray 2', 'A4', 'sheets'], ['Bypass tray', 'Letter', 'sheets']]);
    expect(mib.pages).toBe(184223);
    expect(mib.errorBits).toEqual([]);
    expect(mib.alerts).toEqual([]);
    expect(mib.state).toBe('idle');
    expect(getLaserScenario()).toBe('healthy');
  });

  it('switches scenario on demand, and the coarse word follows', () => {
    setLaserScenario('trouble-code');
    expect(getLaserScenario()).toBe('trouble-code');
    const mib = virtualLaserMib();
    expect(mib.alerts.some(a => a.description.includes('C-0202'))).toBe(true);
    expect(mib.errorBits).toContain('serviceRequested');
    expect(mib.state).toBe('offline');
    expect(laserCoarseStatus()).toBe('error');
    expect(laserCoarseStatus('printing')).toBe('printing');
    expect(laserCoarseStatus('tray-empty')).toBe('paper-out');
    setLaserScenario('toner-low');
    expect(virtualLaserMib().supplies.find(s => s.color === 'C')!.percent).toBeLessThanOrEqual(10);
    setLaserScenario('tray-empty');
    const empty = virtualLaserMib().trays.find(t => t.name === 'Tray 2')!;
    expect(empty.level).toBe(0);
    expect(empty.percent).toBe(0);
  });

  it('polls like a real queue: the reading lands in the snapshot and the diagnosis names the trouble code', async () => {
    setLaserScenario('trouble-code');
    const s = await pollPrinterStatus({ printer: VIRTUAL_LASER_ID, transport: 'virtual', shell: 'tauri', now: 5_000 });
    expect(s.virtual).toBe(true);
    expect(s.isEpson).toBe(false);
    expect(s.vendor).toBe('konica-minolta');
    expect(s.host).toBe(VIRTUAL_LASER_HOST);
    expect(s.network).toBe('snmp');
    expect(s.mib?.supplies).toHaveLength(6);
    expect(s.mib?.trays).toHaveLength(3);
    expect(s.ink).toEqual([]); // a laser has no ink table
    expect(s.queried).toBe(true);
    expect(s.gotReply).toBe(true);
    expect(s.health).toBe('error');
    expect(s.issues.map(i => i.id)).toContain('km-panel.trouble');
    const trouble = s.issues.find(i => i.id === 'km-panel.trouble')!;
    expect(trouble.detail).toBe('C-0202');
    expect(trouble.title).toBe('Konica Minolta trouble code on the panel');
    // A clean machine: no issues at all.
    setLaserScenario('healthy');
    const ok = await pollPrinterStatus({ printer: VIRTUAL_LASER_ID, transport: 'virtual', shell: 'tauri', now: 6_000 });
    expect(ok.health).toBe('ok');
    expect(ok.issues).toEqual([]);
  });

  it('reads the tray and toner scenarios into the matching issues', async () => {
    for (const [scenario, id] of [['tray-empty', 'printer-mib.inputTrayEmpty'], ['paper-jam', 'printer-mib.jammed'], ['toner-low', 'printer-mib.lowToner'], ['offline', 'printer-mib.offline']] as const) {
      setLaserScenario(scenario);
      const s = await pollPrinterStatus({ printer: VIRTUAL_LASER_ID, transport: 'virtual', shell: 'tauri', now: 7_000 });
      expect(s.issues.map(i => i.id), scenario).toContain(id);
    }
  });

  it('the panel-wording scenarios become specific issues with the bizhub’s own steps, never generic alerts', async () => {
    const expected: Array<[Parameters<typeof setLaserScenario>[0], string, string, string[]]> = [
      ['waste-full', 'printer-mib.waste-full', 'error', ['WX-107', 'Start Guidance']],
      ['drum-near-end', 'printer-mib.unit-near-end', 'warn', ['Counter → Life']],
      ['toner-out', 'printer-mib.supply-empty', 'error', ['[Continue]', 'TN-328K']],
      ['banner-wait', 'printer-mib.banner-wait', 'ok', ['[Complete]', 'Banner Printing']],
    ];
    for (const [scenario, id, health, steps] of expected) {
      setLaserScenario(scenario);
      const s = await pollPrinterStatus({ printer: VIRTUAL_LASER_ID, transport: 'virtual', shell: 'tauri', now: 7_500 });
      const hits = s.issues.filter(i => i.id === id);
      expect(hits, scenario).toHaveLength(1); // one card: the alert table and the panel line do not repeat the supplies reading
      expect(s.issues.some(i => i.id.startsWith('printer-mib.alert-')), scenario).toBe(false);
      expect(s.health, scenario).toBe(health);
      for (const step of steps) expect(hits[0]!.fixes.join(' '), `${scenario}: ${step}`).toContain(step);
    }
    setLaserScenario('healthy');
  });

  it('survives the cache: the compact copy keeps supplies and trays, and a spooler-only refresh re-diagnoses them', async () => {
    setLaserScenario('tray-empty');
    const s = await pollPrinterStatus({ printer: VIRTUAL_LASER_ID, transport: 'virtual', shell: 'tauri', now: 8_000 });
    const cached = toCachedSnapshot(s);
    expect(cached.mib?.supplies).toHaveLength(6);
    expect(cached.mib?.trays).toHaveLength(3);
    expect(cached.network).toBe('snmp');
    expect(cached.host).toBe(VIRTUAL_LASER_HOST);
    localStorage.setItem('vector.printer.status.last', JSON.stringify({ [VIRTUAL_LASER_ID]: cached }));
    expect(loadCachedSnapshot(VIRTUAL_LASER_ID)?.mib?.supplies).toHaveLength(6);
    setPrinterSnapshot(null);
    const again = await pollSpoolerTier(VIRTUAL_LASER_ID, 9_000);
    expect(again.mib?.trays).toHaveLength(3);
    expect(again.issues.map(i => i.id)).toContain('printer-mib.inputTrayEmpty');
    expect(again.vendor).toBe('konica-minolta');
  });
});

/* ---------------- Konica Minolta trouble codes ---------------- */

describe('Konica Minolta trouble codes', () => {
  it('carries the official i-Series list with causes and fixes, every entry sourced', () => {
    expect(KM_CODES.length).toBeGreaterThan(100);
    expect(KM_CODES.every(e => e.family === 'km-panel' && e.source === 'konica-minolta')).toBe(true);
    expect(KM_CODES.every(e => e.fixes.length >= 3)).toBe(true);
    const c0202 = errorCodeById('km-panel.C-0202')!;
    expect(c0202.title).toBe('Trouble C-0202: Tray 1 feeder up/down abnormality');
    expect(c0202.aliases).toContain('C0202');
    // The C-A / C-B codes are stored in the C-plus-four form like the rest.
    expect(errorCodeById('km-panel.C-A051')!.code).toBe('C-A051');
    expect(KM_CODES.some(e => e.id === 'km-panel.CA051')).toBe(false);
  });

  it('canonicalises the code however the panel shows it', () => {
    expect(normalizeCode('C-0202')).toBe('C-0202');
    expect(normalizeCode('C0202')).toBe('C-0202');
    expect(normalizeCode('c 0202')).toBe('C-0202');
    expect(normalizeCode('CA051')).toBe('C-A051');
    expect(normalizeCode('CA051')).toBe('C-A051');
    expect(normalizeCode('TROUBLE C-0202')).toBe('C-0202'); // as the panel announces it
    expect(normalizeCode('paper jam')).toBeNull();
  });

  it('looks a trouble code up, and gives a well-formed unknown one the generic procedure', () => {
    expect(lookupErrorCode('C-0202').entry?.id).toBe('km-panel.C-0202');
    expect(lookupErrorCode('c0202').entry?.id).toBe('km-panel.C-0202');
    expect(lookupErrorCode('CA051').entry?.id).toBe('km-panel.C-A051');
    const unknown = lookupErrorCode('C-9999').entry;
    expect(unknown?.id).toBe('km-panel.generic');
    expect(unknown?.code).toBe('C-9999');
    expect(lookupErrorCode('C-0202').suggestions).toEqual([]);
    expect(lookupErrorCode('tray lift').suggestions.map(e => e.id)).toContain('km-panel.C-0202');
  });

  it('diagnoses a trouble code out of the network reading, and a non-Epson queue without one', () => {
    const base = { shell: 'tauri' as const, virtual: false, now: 0, printer: { name: 'KONICA MINOLTA C360iSeriesPCL', isEpson: false, vendor: 'konica-minolta' } };
    const silent = diagnose({ ...base, st2: null, spooler: null, jobs: null, waste: null, queried: true, gotReply: false, error: null, noPrinters: false });
    expect(silent.issues.map(i => i.id)).toContain('app.non-epson');
    const mib = virtualLaserMib('trouble-code');
    const d = diagnose({ ...base, st2: null, spooler: null, jobs: null, waste: null, mib, queried: true, gotReply: true, error: null, noPrinters: false });
    expect(d.issues.map(i => i.id)).not.toContain('app.non-epson');
    const trouble = d.issues.find(i => i.id === 'km-panel.trouble')!;
    expect(trouble.severity).toBe('error');
    expect(trouble.cause).toContain('trouble code');
    expect(trouble.fixes.length).toBeGreaterThan(2);
    expect(d.health).toBe('error');
  });
});

/* ---------------- Auto transport ---------------- */

describe('the Auto transport on a real queue', () => {
  it('reads a non-Epson queue over SNMP from the address Windows knows, without touching the spooler with a job', async () => {
    net.tauri = true;
    net.rows = [hpRow];
    net.oids = bizhubAgent();
    const s = await pollPrinterStatus({ printer: 'HP LaserJet M232dw', transport: 'auto', shell: 'tauri', now: 1_000 });
    expect(s.host).toBe('fe80::1%14');
    expect(s.hostSource).toBe('wsd');
    expect(s.vendor).toBe('konica-minolta'); // the certain fingerprint from sysObjectID wins over the queue name
    expect(s.network).toBe('snmp');
    expect(s.answeredVia).toBe('snmp');
    expect(s.mib?.supplies.map(x => x.name)).toEqual(['Toner Cartridge Black TN-322K', 'Waste Toner Box T-12']);
    expect(s.mib?.trays.map(x => [x.name, x.percent])).toEqual([['Tray 1', 62], ['Tray 2', 0]]);
    expect(s.mib?.errorBits).toContain('lowToner');
    expect(s.issues.map(i => i.id)).toContain('printer-mib.inputTrayEmpty');
    expect(s.issues.map(i => i.id)).toContain('printer-mib.lowToner');
    expect(s.probeError).toBeNull();
    // No Epson RAW job went out: the spooler was only asked for its state.
    expect(net.calls).not.toContain('epson_transact');
    expect(net.calls).toContain('snmp_get');
  });

  it('falls back to IPP when SNMP stays silent, and keeps the SNMP error as a note', async () => {
    net.tauri = true;
    net.rows = [hpRow];
    net.silent = true;
    net.ipp = ippReply();
    net.ippFails = false;
    const s = await pollPrinterStatus({ printer: 'HP LaserJet M232dw', transport: 'auto', shell: 'tauri', now: 1_000 });
    expect(s.network).toBe('ipp');
    expect(s.mib?.supplies[0]!.percent).toBe(45);
    expect(s.probeError).toMatch(/no SNMP answer/);
    expect(s.issues.map(i => i.id)).not.toContain('app.non-epson');
  });

  it('says so when both paths are silent — and still reads the Windows queue state', async () => {
    net.tauri = true;
    net.rows = [hpRow];
    net.silent = true;
    net.ippFails = true;
    const s = await pollPrinterStatus({ printer: 'HP LaserJet M232dw', transport: 'auto', shell: 'tauri', now: 1_000 });
    expect(s.mib).toBeNull();
    expect(s.network).toBeNull();
    expect(s.gotReply).toBe(false);
    expect(s.probeError).toMatch(/no SNMP answer/);
    expect(s.probeError).toMatch(/IPP/);
    expect(s.coarse).toBe('idle');
    expect(s.spooler).toEqual({ status: 0, attributes: 0 });
    expect(s.issues.map(i => i.id)).toContain('app.non-epson');
  });

  it('takes a typed address over the discovered one, and a v1-flavoured agent in stride', async () => {
    net.tauri = true;
    net.rows = [{ ...hpRow, host: null, hostSource: null }];
    net.oids = bizhubAgent();
    net.v1Style = true;
    const s = await pollPrinterStatus({ printer: 'HP LaserJet M232dw', transport: 'snmp', host: '192.168.55.179', shell: 'tauri', now: 1_000 });
    expect(s.host).toBe('192.168.55.179');
    expect(s.hostSource).toBeNull();
    expect(s.network).toBe('snmp');
    expect(s.mib?.supplies).toHaveLength(2);
    expect(s.mib?.trays).toHaveLength(2);
  });

  it('re-reads the network tier alone and merges it into the last reading', async () => {
    net.tauri = true;
    net.rows = [hpRow];
    net.oids = bizhubAgent();
    const first = await pollPrinterStatus({ printer: 'HP LaserJet M232dw', transport: 'bare', shell: 'tauri', now: 1_000, queryProtocol: false });
    expect(first.mib).toBeNull();
    setPrinterSnapshot(first);
    const next = await pollNetworkTier('HP LaserJet M232dw', 'fe80::1%14', 2_000);
    expect(next).not.toBeNull();
    expect(next!.network).toBe('snmp');
    expect(next!.mib?.supplies).toHaveLength(2);
    expect(next!.answeredVia).toBe('snmp');
    expect(next!.at).toBe(2_000);
    expect(next!.issues.map(i => i.id)).toContain('printer-mib.inputTrayEmpty');
    // The caller (the chip) publishes the merged reading; a silent printer then leaves it untouched.
    setPrinterSnapshot(next!);
    net.silent = true;
    expect(await pollNetworkTier('HP LaserJet M232dw', 'fe80::1%14', 3_000)).toBeNull();
    expect(getPrinterSnapshot()?.at).toBe(2_000);
    expect(getPrinterSnapshot()?.mib?.supplies).toHaveLength(2);
  });
});

