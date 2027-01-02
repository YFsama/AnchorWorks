import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * printerMib — the vendor-neutral network reading. The harness scripts the
 * runtime bridge (systemPrinters.test.ts idiom) into a small SNMP agent and
 * an IPP server, so the table parsing runs on the wire shapes the Rust
 * client hands back: RFC 3805 and RFC 1759 column layouts, the v1-style
 * "noSuchName at varbind N" rejection, the IPP collection flattening.
 */

const net = vi.hoisted(() => ({
  tauri: false,
  oids: new Map<string, unknown>(),
  v1Style: false,
  noName: false,
  refuseV2c: false,
  silent: false,
  ipp: null as unknown,
  ippFails: true,
  snmpCalls: [] as string[][],
  ippCalls: 0,
  ippPorts: [] as number[],
  ippClosed: [] as number[],
}));

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => net.tauri,
    callNative: async <T>(cmd: string, args: Record<string, unknown>, webFallback: () => Promise<T> | T): Promise<T> => {
      if (!net.tauri) return await webFallback();
      if (cmd === 'snmp_get') {
        const oids = args.oids as string[];
        const version = args.version as string;
        net.snmpCalls.push(oids);
        if (net.silent) throw new Error('no SNMP answer from 192.0.2.9 (161/udp)');
        if (net.refuseV2c && version !== '1') throw new Error('SNMP error-status 5 (genErr)');
        const out: unknown[] = [];
        for (const [i, o] of oids.entries()) {
          const vb = net.oids.get(o);
          if (vb !== undefined) { out.push(vb); continue; }
          // A v1-flavoured agent (HP JetDirect) rejects the whole batch and names the varbind.
          if (net.v1Style || version === '1') throw new Error(net.noName ? 'SNMP error-status 2 (noSuchName)' : `SNMP error-status 2 (noSuchName) at varbind ${i + 1}`);
          out.push({ oid: o, type: 'noSuchInstance', value: null, text: null, hex: null });
        }
        return out as T;
      }
      if (cmd === 'ipp_get_printer_attributes') {
        net.ippCalls += 1;
        net.ippPorts.push(args.port as number);
        if (net.ippFails || net.ippClosed.includes(args.port as number)) throw new Error(`IPP: no answer on ${args.port} (connection refused)`);
        return net.ipp as T;
      }
      throw new Error(`unexpected command ${cmd}`);
    },
  };
});

import {
  IPP_ATTRIBUTES, IPP_PORTS, MAX_PDU_OIDS, MIB, detectInputLayout, decodeBits, detectSupplyLayout, findTroubleCode, isMissingVb, mediaNameToMm, parseDeviceId, parseIppOctetCollection,
  inferSupplyType, parseIppResponse, percentOf, prettyMediaName, prettyTrayName, printerWebUrl, readNetworkStatus, readPrinterMib, snmpGetAll, subUnitStatus, supplyColor, trayLabel, vendorFromSysObjectID,
  oid, type IppResponse, type SnmpVarbind,
} from '../printerMib';
import { tf } from '../i18n';

/* ---------------- fixtures ---------------- */

const num = (o: string, value: number): SnmpVarbind => ({ oid: o, type: 'Integer', value, text: String(value), hex: null });
const str = (o: string, text: string): SnmpVarbind => ({ oid: o, type: 'OctetString', value: null, text, hex: '00' });
const bits = (o: string, hex: string): SnmpVarbind => ({ oid: o, type: 'OctetString', value: null, text: null, hex });
const oidvb = (o: string, text: string): SnmpVarbind => ({ oid: o, type: 'ObjectIdentifier', value: null, text, hex: null });

/** An RFC 3805 agent (HP LaserJet shape): one toner, two trays, a jam alert, low paper. */
function agent3805(): Map<string, SnmpVarbind> {
  const s = (c: number, r: number) => oid(MIB.prtMarkerSupplies, c, 1, r);
  const i = (c: number, r: number) => oid(MIB.prtInput, c, 1, r);
  const a = (c: number, r: number) => oid(MIB.prtAlert, c, 1, r);
  return new Map<string, SnmpVarbind>([
    [MIB.sysDescr, str(MIB.sysDescr, 'HP LaserJet M232dw;MFG:HP;MDL:HP LaserJet M232dw;CMD:PCL;SN:CNB1A2B3C;')],
    [MIB.sysObjectID, oidvb(MIB.sysObjectID, '1.3.6.1.4.1.11.1.2.3.1.9')],
    [MIB.sysName, str(MIB.sysName, 'NPI123456')],
    [MIB.hrDeviceDescr, str(MIB.hrDeviceDescr, 'HP LaserJet M232dw')],
    [MIB.hrDeviceStatus, num(MIB.hrDeviceStatus, 2)],
    [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 3)],
    [MIB.hrPrinterDetectedErrorState, bits(MIB.hrPrinterDetectedErrorState, '8080')], // bit 0 lowPaper, bit 8 inputTrayMissing
    [MIB.prtGeneralSerialNumber, str(MIB.prtGeneralSerialNumber, 'CNB1A2B3C')],
    [MIB.prtInputDefaultIndex, num(MIB.prtInputDefaultIndex, 1)],
    [MIB.prtMarkerLifeCount, num(MIB.prtMarkerLifeCount, 184223)],
    // supplies (3805: 3 colorant, 4 class, 5 type, 6 description, 7 unit, 8 max, 9 level)
    [s(4, 1), num(s(4, 1), 2)], [s(5, 1), num(s(5, 1), 3)], [s(6, 1), str(s(6, 1), 'Black Cartridge HP W1370A')], [s(7, 1), num(s(7, 1), 19)], [s(8, 1), num(s(8, 1), 100)], [s(9, 1), num(s(9, 1), 45)],
    [s(4, 2), num(s(4, 2), 3)], [s(5, 2), num(s(5, 2), 4)], [s(6, 2), str(s(6, 2), 'Toner Collection Unit')], [s(7, 2), num(s(7, 2), 19)], [s(8, 2), num(s(8, 2), 100)], [s(9, 2), num(s(9, 2), 91)],
    // inputs (3805: 2 type, 3 dimUnit, 4 feedDim, 6 chosen feed, 7 chosen xfeed, 8 capacityUnit, 9 max, 10 level, 11 status, 12 mediaName, 13 name)
    [i(2, 1), num(i(2, 1), 3)], [i(3, 1), num(i(3, 1), 4)], [i(4, 1), num(i(4, 1), 210000)], [i(6, 1), num(i(6, 1), 210000)], [i(7, 1), num(i(7, 1), 297000)], [i(8, 1), num(i(8, 1), 8)], [i(9, 1), num(i(9, 1), 150)], [i(10, 1), num(i(10, 1), 60)], [i(11, 1), num(i(11, 1), 0)], [i(12, 1), str(i(12, 1), 'A4')], [i(13, 1), str(i(13, 1), 'Tray 1')],
    [i(2, 2), num(i(2, 2), 5)], [i(3, 2), num(i(3, 2), 4)], [i(4, 2), num(i(4, 2), -3)], [i(6, 2), num(i(6, 2), -3)], [i(7, 2), num(i(7, 2), -3)], [i(8, 2), num(i(8, 2), 8)], [i(9, 2), num(i(9, 2), 100)], [i(10, 2), num(i(10, 2), -3)], [i(11, 2), num(i(11, 2), 0x28)], [i(13, 2), str(i(13, 2), 'Manual Feed')],
    // alerts: a paper jam in the feed path, with the printer's words
    [a(2, 1), num(a(2, 1), 3)], [a(4, 1), num(a(4, 1), 8)], [a(5, 1), num(a(5, 1), 1)], [a(7, 1), num(a(7, 1), 8)], [a(8, 1), str(a(8, 1), 'Paper jam in tray 1')],
    [oid(MIB.prtConsoleDisplayBufferText, 1, 1), str(oid(MIB.prtConsoleDisplayBufferText, 1, 1), 'Jam in Tray 1')],
    [oid(MIB.prtConsoleDisplayBufferText, 1, 2), str(oid(MIB.prtConsoleDisplayBufferText, 1, 2), 'Open and clear')],
  ]);
}

beforeEach(() => {
  net.tauri = true;
  net.oids = new Map();
  net.v1Style = false;
  net.noName = false;
  net.refuseV2c = false;
  net.silent = false;
  net.ipp = null;
  net.ippFails = true;
  net.snmpCalls = [];
  net.ippCalls = 0;
  net.ippPorts = [];
  net.ippClosed = [];
});

/* ---------------- pure helpers ---------------- */

describe('Printer-MIB helpers', () => {
  it('detects the column layout from the probe columns', () => {
    expect(detectInputLayout(3)).toBe('rfc1759');
    expect(detectInputLayout(4)).toBe('rfc1759');
    expect(detectInputLayout(21000)).toBe('rfc3805');
    expect(detectInputLayout(-3)).toBe('rfc3805');
    expect(detectInputLayout(null)).toBe('rfc3805');
    expect(detectSupplyLayout(2)).toBe('rfc3805');
    expect(detectSupplyLayout(6)).toBe('rfc1759');
    expect(detectSupplyLayout(null)).toBe('rfc3805');
  });

  it('decodes BITS with bit 0 as the high bit, and the sub-unit status word', () => {
    expect(decodeBits('8000', 16)).toEqual([0]);
    expect(decodeBits('0300', 16)).toEqual([6, 7]);
    expect(decodeBits('0040', 16)).toEqual([9]);
    expect(decodeBits(null, 16)).toEqual([]);
    // PrtSubUnitStatusTC: bits 0-2 availability, 3 non-critical, 4 critical, 5 offline, 6 transitioning.
    expect(subUnitStatus(0)).toMatchObject({ available: true, nonCritical: false, critical: false, offline: false });
    expect(subUnitStatus(0x08)).toMatchObject({ available: true, nonCritical: true });
    expect(subUnitStatus(0x18)).toMatchObject({ nonCritical: true, critical: true });
    expect(subUnitStatus(0x28)).toMatchObject({ nonCritical: true, critical: false, offline: true });
    expect(subUnitStatus(0x40)).toMatchObject({ transitioning: true });
    expect(subUnitStatus(1)).toMatchObject({ available: false });
    expect(subUnitStatus(null)).toMatchObject({ available: true, raw: null });
  });

  it('reads media sizes, tray names and supply colours', () => {
    expect(mediaNameToMm('iso_a4_210x297mm')).toEqual([210, 297]);
    expect(mediaNameToMm('na_letter_8.5x11in')).toEqual([215.9, 279.4]);
    expect(mediaNameToMm('A4')).toBeNull();
    expect(prettyMediaName('iso_a4_210x297mm')).toBe('A4');
    expect(prettyMediaName('na_letter_8.5x11in')).toBe('Letter');
    expect(prettyMediaName('iso_c5_162x229mm')).toBe('Envelope C5');
    expect(prettyMediaName('pwg_custom_200x300mm')).toBe('200×300 mm');
    expect(prettyMediaName(null)).toBeNull();
    expect(prettyTrayName('tray-1')).toBe('Tray 1');
    expect(prettyTrayName('by-pass-tray')).toBe('Bypass tray');
    expect(prettyTrayName('manual')).toBe('Manual feed');
    expect(prettyTrayName('cassette2')).toBe('Cassette 2');
    expect(prettyTrayName(null)).toBeNull();
    // "Tray N" composes through the dictionary key; a printer's own name is a key of its own.
    expect(trayLabel('Tray 3', tf)).toBe('Tray 3');
    expect(trayLabel('Bypass tray', tf)).toBe('Bypass tray');
    expect(percentOf(45, 100, 19)).toBe(45);
    expect(percentOf(60, 150, 8)).toBe(40);
    expect(percentOf(-3, 100, 8)).toBeNull();
    expect(percentOf(10, 0, 8)).toBeNull();
    expect(supplyColor('Black Cartridge HP W1370A', 'toner')).toBe('K');
    expect(supplyColor('Toner Cartridge Cyan TN-322C', 'toner')).toBe('C');
    expect(supplyColor('TN-322M', 'toner')).toBe('M');
    expect(supplyColor('Imaging Drum', 'opc')).toBe('other');
    expect(supplyColor('Waste Toner Box', 'wasteToner')).toBe('other');
  });

  it('reads identity out of a device ID, a sysObjectID and trouble text', () => {
    expect(parseDeviceId('MFG:HP;MDL:HP LaserJet M232dw;SN:CNB1A2B3C;DES:HP LaserJet M232dw')).toEqual({ serial: 'CNB1A2B3C', model: 'HP LaserJet M232dw', description: 'HP LaserJet M232dw' });
    expect(parseDeviceId(null)).toEqual({ serial: null, model: null, description: null });
    expect(vendorFromSysObjectID('1.3.6.1.4.1.11.1.2.3')).toBe('hp');
    expect(vendorFromSysObjectID('1.3.6.1.4.1.18334.1.1.2.1')).toBe('konica-minolta');
    expect(vendorFromSysObjectID('1.3.6.1.4.1.1248.1.2')).toBe('epson');
    expect(vendorFromSysObjectID('1.3.6.1.4.1.99999.1')).toBeNull();
    expect(vendorFromSysObjectID(null)).toBeNull();
    expect(findTroubleCode('TROUBLE C-0202')).toBe('C-0202');
    expect(findTroubleCode('C0202')).toBe('C-0202');
    expect(findTroubleCode('Trouble CA051 (standard controller)')).toBe('C-A051');
    expect(findTroubleCode('Ready to print')).toBeNull();
    expect(isMissingVb({ oid: '1', type: 'noSuchInstance', value: null, text: null, hex: null })).toBe(true);
    expect(isMissingVb(undefined)).toBe(true);
    expect(isMissingVb(num('1', 1))).toBe(false);
  });
});

/* ---------------- snmpGetAll ---------------- */

describe('snmpGetAll', () => {
  it('drops the varbind a v1-flavoured agent names and asks for the rest again', async () => {
    net.v1Style = true;
    net.oids = new Map([[MIB.sysName, str(MIB.sysName, 'NPI')], [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 3)]]);
    const table = await snmpGetAll('192.0.2.1', [MIB.sysName, MIB.sysDescr, MIB.hrPrinterStatus]);
    expect(net.snmpCalls).toEqual([[MIB.sysName, MIB.sysDescr, MIB.hrPrinterStatus], [MIB.sysName, MIB.hrPrinterStatus]]);
    expect(table.text(MIB.sysName)).toBe('NPI');
    expect(table.num(MIB.hrPrinterStatus)).toBe(3);
    expect([...table.missing]).toEqual([MIB.sysDescr]);
    expect(table.get(MIB.sysDescr)).toBeUndefined();
  });

  it('takes a missing OID as a per-varbind answer from a v2c agent', async () => {
    net.oids = new Map([[MIB.sysName, str(MIB.sysName, 'NPI')]]);
    const table = await snmpGetAll('192.0.2.1', [MIB.sysName, MIB.sysDescr]);
    expect(net.snmpCalls).toHaveLength(1);
    expect(table.text(MIB.sysName)).toBe('NPI');
    expect([...table.missing]).toEqual([MIB.sysDescr]);
  });

  it('goes again as v1 when the agent refuses v2c outright', async () => {
    net.refuseV2c = true;
    net.oids = new Map([[MIB.sysName, str(MIB.sysName, 'OLD')]]);
    const table = await snmpGetAll('192.0.2.1', [MIB.sysName, MIB.sysDescr]);
    // v2c refused, then v1 — which rejects the missing OID by name, so that one goes once more without it.
    expect(net.snmpCalls).toEqual([[MIB.sysName, MIB.sysDescr], [MIB.sysName, MIB.sysDescr], [MIB.sysName]]);
    expect(table.text(MIB.sysName)).toBe('OLD');
    expect([...table.missing]).toEqual([MIB.sysDescr]);
  });

  it('splits a batch the agent rejects without naming a varbind', async () => {
    net.v1Style = true;
    net.noName = true;
    net.oids = new Map([[MIB.sysName, str(MIB.sysName, 'NPI')]]);
    const table = await snmpGetAll('192.0.2.1', [MIB.sysName, MIB.sysDescr, MIB.hrDeviceStatus, MIB.hrPrinterStatus]);
    expect(net.snmpCalls.length).toBeGreaterThan(2);
    expect([...table.missing].sort()).toEqual([MIB.sysDescr, MIB.hrDeviceStatus, MIB.hrPrinterStatus].sort());
    expect(table.text(MIB.sysName)).toBe('NPI');
  });

  it('throws the timeout when nobody answers, and needs the desktop app', async () => {
    net.silent = true;
    await expect(snmpGetAll('192.0.2.1', [MIB.sysName])).rejects.toThrow(/no SNMP answer/);
    net.tauri = false;
    await expect(snmpGetAll('192.0.2.1', [MIB.sysName])).rejects.toThrow(/Windows desktop app/);
  });
});

/* ---------------- readPrinterMib ---------------- */

describe('readPrinterMib', () => {
  it('reads identity, supplies, trays, display and alerts from an RFC 3805 agent', async () => {
    net.oids = agent3805();
    net.v1Style = true;
    const mib = await readPrinterMib('192.0.2.1');
    expect(mib).not.toBeNull();
    const m = mib!;
    expect(m.source).toBe('snmp');
    expect(m.vendor).toBe('hp');
    expect(m.model).toBe('HP LaserJet M232dw');
    expect(m.serial).toBe('CNB1A2B3C');
    expect(m.sysObjectID).toBe('1.3.6.1.4.1.11.1.2.3.1.9');
    expect(m.state).toBe('idle');
    expect(m.pages).toBe(184223);
    expect(m.layout).toBe('rfc3805');
    // Bit 0 of byte 0 is lowPaper; bit 8 of the second byte is inputTrayMissing.
    expect(m.errorBits).toEqual(['lowPaper', 'inputTrayMissing']);
    expect(m.supplies).toEqual([
      { index: 1, name: 'Black Cartridge HP W1370A', type: 'toner', color: 'K', percent: 45, level: 45, max: 100, receptacle: false },
      { index: 2, name: 'Toner Collection Unit', type: 'wasteToner', color: 'other', percent: 91, level: 91, max: 100, receptacle: true },
    ]);
    expect(m.trays.map(t => [t.index, t.name, t.media, t.dimsMm, t.percent, t.capacity, t.level, t.capacityUnit, t.type, t.status.offline])).toEqual([
      [1, 'Tray 1', 'A4', [210, 297], 40, 150, 60, 'sheets', 'Removable tray', false],
      [2, 'Manual Feed', null, null, null, 100, -3, 'sheets', 'Manual feed', true],
    ]);
    expect(m.defaultTray).toBe(1);
    expect(m.display).toBe('Jam in Tray 1 · Open and clear');
    expect(m.alerts).toEqual([{ index: 1, severity: 'critical', group: 'Paper feed', groupIndex: 1, code: 'Paper jam', description: 'Paper jam in tray 1' }]);
    // The batches went out in the layout's columns; the 1759-only rows never did.
    const asked = net.snmpCalls.flat();
    expect(asked).toContain(oid(MIB.prtInput, 18, 1, 1));
    expect(asked).not.toContain(oid(MIB.prtInput, 19, 1, 1));
  });

  it('reads an RFC 1759 agent by its shifted columns', async () => {
    const s = (c: number, r: number) => oid(MIB.prtMarkerSupplies, c, 1, r);
    const i = (c: number, r: number) => oid(MIB.prtInput, c, 1, r);
    net.oids = new Map<string, SnmpVarbind>([
      [MIB.sysDescr, str(MIB.sysDescr, 'Lexmark T630;MDL:Lexmark T630;S:N/A;')],
      [MIB.sysObjectID, oidvb(MIB.sysObjectID, '1.3.6.1.4.1.641.1.1')],
      [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 4)],
      // 1759 supplies: 4 type, 5 description, 6 unit, 7 max, 8 level, 9 colorant — the first a toner (3), which a probe-only test would misread.
      [s(4, 1), num(s(4, 1), 3)], [s(5, 1), str(s(5, 1), 'Black Toner Cartridge')], [s(6, 1), num(s(6, 1), 19)], [s(7, 1), num(s(7, 1), 100)], [s(8, 1), num(s(8, 1), 7)],
      [s(4, 2), num(s(4, 2), 4)], [s(5, 2), str(s(5, 2), 'Waste Toner Bottle')], [s(6, 2), num(s(6, 2), 19)], [s(7, 2), num(s(7, 2), 100)], [s(8, 2), num(s(8, 2), 40)],
      // 1759 inputs: 4 feedDimUnit (unit enum 3), 7 chosen feed, 8 chosen xfeed, 9 capacityUnit, 10 max, 11 level, 12 status, 13 mediaName, 14 name
      [i(3, 1), num(i(3, 1), 4)], [i(4, 1), num(i(4, 1), 3)], [i(7, 1), num(i(7, 1), 215900)], [i(8, 1), num(i(8, 1), 279400)], [i(9, 1), num(i(9, 1), 8)], [i(10, 1), num(i(10, 1), 250)], [i(11, 1), num(i(11, 1), 25)], [i(12, 1), num(i(12, 1), 0)], [i(13, 1), str(i(13, 1), 'Letter')], [i(14, 1), str(i(14, 1), 'Tray 1')],
    ]);
    const mib = (await readPrinterMib('192.0.2.2'))!;
    expect(mib.layout).toBe('rfc1759');
    expect(mib.vendor).toBe('lexmark');
    expect(mib.state).toBe('printing');
    expect(mib.supplies.map(x => [x.name, x.type, x.percent, x.receptacle, x.color])).toEqual([
      ['Black Toner Cartridge', 'toner', 7, false, 'K'], ['Waste Toner Bottle', 'wasteToner', 40, true, 'other'],
    ]);
    expect(mib.trays.map(x => [x.name, x.media, x.dimsMm, x.percent, x.level, x.capacityUnit])).toEqual([['Tray 1', 'Letter', [215.9, 279.4], 10, 25, 'sheets']]);
  });

  it('finds a Konica Minolta trouble code where the printer puts it', async () => {
    const a = (c: number, r: number) => oid(MIB.prtAlert, c, 1, r);
    net.oids = new Map<string, SnmpVarbind>([
      [MIB.sysDescr, str(MIB.sysDescr, 'KONICA MINOLTA C360iSeriesPCL')],
      [MIB.sysObjectID, oidvb(MIB.sysObjectID, '1.3.6.1.4.1.18334.1.1.2.1.1')],
      [MIB.sysName, str(MIB.sysName, 'C360i')],
      [MIB.hrDeviceDescr, str(MIB.hrDeviceDescr, 'KONICA MINOLTA C360iSeriesPCL')],
      [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 3)],
      [MIB.hrDeviceStatus, num(MIB.hrDeviceStatus, 5)],
      [oid(MIB.prtConsoleDisplayBufferText, 1, 1), str(oid(MIB.prtConsoleDisplayBufferText, 1, 1), 'TROUBLE C-0202')],
      [a(2, 1), num(a(2, 1), 3)], [a(4, 1), num(a(4, 1), 8)], [a(8, 1), str(a(8, 1), 'C-0202 Tray 1 feeder up/down abnormality')],
    ]);
    const mib = (await readPrinterMib('192.0.2.3'))!;
    expect(mib.vendor).toBe('konica-minolta');
    expect(mib.state).toBe('offline');
    expect(findTroubleCode(mib.display)).toBe('C-0202');
    expect(findTroubleCode(mib.alerts[0]!.description)).toBe('C-0202');
  });

  it('is null for a device that answers but has no Printer-MIB', async () => {
    net.oids = new Map([[MIB.sysDescr, str(MIB.sysDescr, 'OpenWrt router')], [MIB.sysName, str(MIB.sysName, 'gw')]]);
    expect(await readPrinterMib('192.0.2.254')).toBeNull();
  });

  it('throws the timeout when the printer is silent', async () => {
    net.silent = true;
    await expect(readPrinterMib('192.0.2.9')).rejects.toThrow(/no SNMP answer/);
  });
});

/* ---------------- IPP ---------------- */

const hpIppReply = (): IppResponse => ({
  uri: '/ipp/print', status: 0,
  attributes: [
    { name: 'printer-make-and-model', values: [{ type: 'textWithoutLanguage', value: null, text: 'HP LaserJet M232dw' }] },
    { name: 'printer-state', values: [{ type: 'enum', value: 3, text: null }] },
    { name: 'printer-state-reasons', values: [{ type: 'keyword', value: null, text: 'none' }] },
    { name: 'printer-device-id', values: [{ type: 'textWithoutLanguage', value: null, text: 'MFG:HP;MDL:HP LaserJet M232dw;SN:CNB1A2B3C;' }] },
    { name: 'marker-names', values: [{ type: 'nameWithoutLanguage', value: null, text: 'Black Cartridge HP W1370A' }, { type: 'nameWithoutLanguage', value: null, text: 'Toner Collection Unit' }] },
    { name: 'marker-types', values: [{ type: 'keyword', value: null, text: 'toner' }, { type: 'keyword', value: null, text: 'waste-toner' }] },
    { name: 'marker-levels', values: [{ type: 'integer', value: 45, text: null }, { type: 'integer', value: 91, text: null }] },
    { name: 'marker-high-levels', values: [{ type: 'integer', value: 100, text: null }, { type: 'integer', value: 100, text: null }] },
    { name: 'media-ready', values: [{ type: 'keyword', value: null, text: 'iso_a4_210x297mm' }, { type: 'keyword', value: null, text: 'na_letter_8.5x11in' }] },
    { name: 'media-col-ready.media-source', values: [{ type: 'keyword', value: null, text: 'tray-1' }, { type: 'keyword', value: null, text: 'tray-2' }] },
    { name: 'media-col-ready.media-size.x-dimension', values: [{ type: 'integer', value: 21000, text: null }, { type: 'integer', value: 21590, text: null }] },
    { name: 'media-col-ready.media-size.y-dimension', values: [{ type: 'integer', value: 29700, text: null }, { type: 'integer', value: 27940, text: null }] },
    { name: 'media-col-ready.media-top-margin', values: [{ type: 'integer', value: 423, text: null }, { type: 'integer', value: 423, text: null }] },
    { name: 'media-col-ready.media-bottom-margin', values: [{ type: 'integer', value: 423, text: null }, { type: 'integer', value: 423, text: null }] },
    { name: 'media-col-ready.media-left-margin', values: [{ type: 'integer', value: 423, text: null }, { type: 'integer', value: 423, text: null }] },
    { name: 'media-col-ready.media-right-margin', values: [{ type: 'integer', value: 423, text: null }, { type: 'integer', value: 423, text: null }] },
    { name: 'printer-input-tray', values: [
      { type: 'octetString', value: null, text: 'type=sheetFeedAutoNonRemovableTray;maxcapacity=150;level=-2;status=0;name=auto;' },
      { type: 'octetString', value: null, text: 'type=sheetFeedAutoNonRemovableTray;maxcapacity=150;level=60;status=0;name=tray-1;' },
      { type: 'octetString', value: null, text: 'type=sheetFeedAutoNonRemovableTray;maxcapacity=150;level=-3;status=0;name=tray-2;' },
    ] },
    { name: 'printer-alert-description', values: [{ type: 'textWithoutLanguage', value: null, text: 'Ready to print' }] },
    { name: 'printer-alert', values: [{ type: 'octetString', value: null, text: 'code=printerReadyToPrint;' }] },
    { name: 'printer-console-description', values: [{ type: 'textWithoutLanguage', value: null, text: 'Ready' }] },
  ],
});

describe('IPP', () => {
  it('parses a Get-Printer-Attributes reply into the shared shape', () => {
    const m = parseIppResponse(hpIppReply());
    expect(m.source).toBe('ipp');
    expect(m.model).toBe('HP LaserJet M232dw');
    expect(m.serial).toBe('CNB1A2B3C');
    expect(m.state).toBe('idle');
    expect(m.reasons).toEqual([]);
    expect(m.supplies.map(s => [s.name, s.type, s.percent, s.receptacle])).toEqual([['Black Cartridge HP W1370A', 'toner', 45, false], ['Toner Collection Unit', 'wasteToner', 91, true]]);
    // The "auto" pseudo-tray is dropped; each real tray gets the media of its source.
    expect(m.trays.map(t => [t.name, t.media, t.dimsMm, t.percent, t.capacity, t.level])).toEqual([
      ['Tray 1', 'A4', [210, 297], 40, 150, 60],
      ['Tray 2', 'Letter', [215.9, 279.4], null, 150, -3],
    ]);
    expect(m.marginsMm).toEqual({ top: 4.23, bottom: 4.23, left: 4.23, right: 4.23 });
    // "Ready to print" is not an alert.
    expect(m.alerts).toEqual([]);
    expect(m.display).toBe('Ready');
  });

  it('maps state reasons to error bits and finds a trouble code in an alert text', () => {
    const r = hpIppReply();
    r.attributes.splice(2, 1, { name: 'printer-state-reasons', values: [{ type: 'keyword', value: null, text: 'media-jam-report' }, { type: 'keyword', value: null, text: 'toner-low' }, { type: 'keyword', value: null, text: 'paused' }] });
    r.attributes.splice(1, 1, { name: 'printer-state', values: [{ type: 'enum', value: 5, text: null }] });
    r.attributes.find(a => a.name === 'printer-alert-description')!.values = [{ type: 'textWithoutLanguage', value: null, text: 'TROUBLE C-0202 Tray 1 feeder up/down abnormality' }];
    const m = parseIppResponse(r);
    expect(m.state).toBe('unknown');
    expect(m.reasons).toEqual(['media-jam-report', 'toner-low']);
    expect(m.errorBits).toEqual(['jammed', 'lowToner']);
    expect(m.alerts[0]).toMatchObject({ severity: 'warning', code: 'Trouble code', description: 'TROUBLE C-0202 Tray 1 feeder up/down abnormality' });
  });

  it('reads supplies given only as octet collections', () => {
    const m = parseIppResponse({
      uri: '/ipp/print', status: 0,
      attributes: [
        { name: 'printer-make-and-model', values: [{ type: 'textWithoutLanguage', value: null, text: 'KONICA MINOLTA C360iSeriesPCL' }] },
        { name: 'printer-supply', values: [{ type: 'octetString', value: null, text: 'type=toner;maxcapacity=100;level=-2;colorantname=cyan;' }, { type: 'octetString', value: null, text: 'type=waste-toner;maxcapacity=100;level=95;' }] },
        { name: 'printer-supply-description', values: [{ type: 'textWithoutLanguage', value: null, text: 'Toner Cartridge Cyan TN-322C' }, { type: 'textWithoutLanguage', value: null, text: 'Waste Toner Box T-12' }] },
      ],
    });
    expect(parseIppOctetCollection('type=toner;maxcapacity=100;level=-2;colorantname=cyan;')).toEqual({ type: 'toner', maxcapacity: '100', level: '-2', colorantname: 'cyan' });
    expect(m.supplies.map(s => [s.name, s.type, s.color, s.percent, s.receptacle])).toEqual([['Toner Cartridge Cyan TN-322C', 'toner', 'C', null, false], ['Waste Toner Box T-12', 'wasteToner', 'other', 95, true]]);
    expect(m.vendor).toBeNull();
  });

  it('asks for the standard attribute set through the desktop bridge', async () => {
    net.silent = true;
    net.ipp = hpIppReply();
    net.ippFails = false;
    const r = await readNetworkStatus('192.0.2.1');
    expect(net.snmpCalls.length).toBeGreaterThan(0);
    expect(net.ippCalls).toBe(1);
    expect(r!.status.source).toBe('ipp');
    expect(r!.error).toMatch(/no SNMP answer/);
    expect(IPP_ATTRIBUTES).toContain('printer-input-tray');
  });

  it('prefers SNMP and only falls back to IPP when SNMP has nothing', async () => {
    net.oids = agent3805();
    net.ipp = hpIppReply();
    net.ippFails = false;
    const r = (await readNetworkStatus('192.0.2.1'))!;
    expect(r.status.source).toBe('snmp');
    expect(r.error).toBeNull();
    expect(net.ippCalls).toBe(0);
  });

  it('throws both errors when nobody answers, and null needs no error', async () => {
    net.silent = true;
    net.ippFails = true;
    await expect(readNetworkStatus('192.0.2.1')).rejects.toThrow(/no SNMP answer.*IPP: no answer/);
    net.silent = false;
    net.oids = new Map([[MIB.sysDescr, str(MIB.sysDescr, 'router')]]);
    net.ipp = { uri: '/ipp/print', status: 0, attributes: [] };
    net.ippFails = false;
    await expect(readNetworkStatus('192.0.2.1')).resolves.toBeNull();
    net.tauri = false;
    await expect(readNetworkStatus('192.0.2.1')).rejects.toThrow(/Windows desktop app/);
  });
});

describe('what a bizhub reads like (Konica Minolta)', () => {
  /** A bizhub supply table as the community monitors poll it (the Zabbix
   *  template for the 364 / 368): the type column says "other" and only the
   *  descriptions tell a drum from a developer from the fuser. */
  function agentBizhub(): Map<string, SnmpVarbind> {
    const s = (c: number, r: number) => oid(MIB.prtMarkerSupplies, c, 1, r);
    const i = (c: number, r: number) => oid(MIB.prtInput, c, 1, r);
    const names = [
      'Toner Cartridge Cyan', 'Toner Cartridge Magenta', 'Toner Cartridge Yellow', 'Toner Cartridge Black',
      'Drum Unit Cyan', 'Developer Cyan', 'Drum Unit Magenta', 'Developer Magenta', 'Drum Unit Yellow', 'Developer Yellow', 'Drum Unit Black', 'Developer Black',
      'Fusing Unit', 'Image Transfer Belt Unit', 'Transfer Roller Unit', 'Ozone Filter',
    ];
    const m = new Map<string, SnmpVarbind>([
      [MIB.sysDescr, str(MIB.sysDescr, 'KONICA MINOLTA C360iSeriesPCL')],
      [MIB.sysObjectID, oidvb(MIB.sysObjectID, '1.3.6.1.4.1.18334.1.1.1.2.1.210.2.1')],
      [MIB.hrDeviceDescr, str(MIB.hrDeviceDescr, 'KONICA MINOLTA C360iSeriesPCL')],
      [MIB.hrDeviceStatus, num(MIB.hrDeviceStatus, 2)], [MIB.hrPrinterStatus, num(MIB.hrPrinterStatus, 3)],
      [MIB.prtGeneralSerialNumber, str(MIB.prtGeneralSerialNumber, 'A1B2C3D4E5F6')],
      [MIB.prtInputDefaultIndex, num(MIB.prtInputDefaultIndex, 2)],
      [MIB.prtMarkerLifeCount, num(MIB.prtMarkerLifeCount, 184_223)],
    ]);
    names.forEach((name, k) => {
      const r = k + 1;
      m.set(s(4, r), num(s(4, r), 2));
      m.set(s(5, r), num(s(5, r), 7));
      m.set(s(6, r), str(s(6, r), name));
      m.set(s(7, r), num(s(7, r), 19));
      m.set(s(8, r), num(s(8, r), 100));
      m.set(s(9, r), num(s(9, r), k === 12 ? 4 : 40 + k));
    });
    for (const r of [1, 2, 3, 4]) {
      m.set(i(2, r), num(i(2, r), 4));
      m.set(i(8, r), num(i(8, r), 8));
      m.set(i(9, r), num(i(9, r), 500));
      m.set(i(10, r), num(i(10, r), 250));
      m.set(i(11, r), num(i(11, r), 0));
      m.set(i(12, r), str(i(12, r), 'A4'));
      m.set(i(13, r), str(i(13, r), `Tray ${r}`));
    }
    return m;
  }

  it('reads every supply row past the twelfth, typed by their names where the type column says other', async () => {
    net.oids = agentBizhub();
    const m = (await readPrinterMib('192.0.2.60'))!;
    expect(m.supplies).toHaveLength(16);
    expect(m.supplies.slice(0, 4).map(s => [s.type, s.color])).toEqual([['toner', 'C'], ['toner', 'M'], ['toner', 'Y'], ['toner', 'K']]);
    expect(m.supplies.slice(4).map(s => s.type)).toEqual(['opc', 'developer', 'opc', 'developer', 'opc', 'developer', 'opc', 'developer', 'fuser', 'transferUnit', 'transferUnit', 'other']);
    expect(m.supplies[12]).toMatchObject({ name: 'Fusing Unit', percent: 4, receptacle: false });
    expect(m.trays.map(t => t.name)).toEqual(['Tray 1', 'Tray 2', 'Tray 3', 'Tray 4']);
    expect(m.vendor).toBe('konica-minolta');
    expect(m.serial).toBe('A1B2C3D4E5F6');
    expect(m.defaultTray).toBe(2);
  });

  it('keeps every request under the datagram an embedded agent takes apart', async () => {
    net.oids = agentBizhub();
    await readPrinterMib('192.0.2.60');
    expect(net.snmpCalls.length).toBeGreaterThan(5);
    expect(net.snmpCalls.every(c => c.length <= MAX_PDU_OIDS)).toBe(true);
  });

  it('asks the serial and the default tray at the RFC 3805 columns, with the 1759 one in reserve', async () => {
    expect(MIB.prtGeneralSerialNumber).toBe('1.3.6.1.2.1.43.5.1.1.17.1');
    expect(MIB.prtGeneralSerialNumberLegacy).toBe('1.3.6.1.2.1.43.5.1.1.4.1');
    expect(MIB.prtInputDefaultIndex).toBe('1.3.6.1.2.1.43.5.1.1.6.1');
    net.oids = agentBizhub();
    net.oids.delete(MIB.prtGeneralSerialNumber);
    net.oids.set(MIB.prtGeneralSerialNumberLegacy, str(MIB.prtGeneralSerialNumberLegacy, 'LEGACY01'));
    expect((await readPrinterMib('192.0.2.60'))!.serial).toBe('LEGACY01');
  });

  it('reads IPP from the embedded web server on port 80 when 631 is closed, and asks only a pinned port', async () => {
    net.silent = true;
    net.ipp = hpIppReply();
    net.ippFails = false;
    net.ippClosed = [631];
    const r = (await readNetworkStatus('192.0.2.60'))!;
    expect(r.status.source).toBe('ipp');
    expect(net.ippPorts).toEqual([631, 80]);
    expect(IPP_PORTS).toEqual([631, 80]);
    net.ippPorts = [];
    net.ippFails = true;
    await expect(readNetworkStatus('192.0.2.60', { port: 9100 })).rejects.toThrow(/IPP: no answer/);
    expect(net.ippPorts).toEqual([9100]);
  });

  it('builds the web page address from a bare address only', () => {
    expect(printerWebUrl('192.168.1.60')).toBe('http://192.168.1.60/');
    expect(printerWebUrl('bizhub.local')).toBe('http://bizhub.local/');
    expect(printerWebUrl('192.168.1.60:8080')).toBe('http://192.168.1.60:8080/');
    expect(printerWebUrl('[fe80::1]:631')).toBe('http://[fe80::1]:631/');
    expect(printerWebUrl('http://192.168.1.60/')).toBeNull();
    expect(printerWebUrl('BRN30055C6F1D4C_P1@SMB')).toBeNull(); // a WSD / queue style port name
    expect(printerWebUrl('192.168.1.60/ipp')).toBeNull();
    expect(printerWebUrl('')).toBeNull();
    expect(printerWebUrl(null)).toBeNull();
  });

  it('names a supply by its words when the type column says other — waste before toner', () => {
    expect(inferSupplyType('Waste Toner Box WX-107', 'other')).toBe('wasteToner');
    expect(inferSupplyType('Waste Toner Box', 'toner')).toBe('wasteToner');
    expect(inferSupplyType('Waste Ink Tank', 'other')).toBe('wasteInk');
    expect(inferSupplyType('Drum Unit Black', 'other')).toBe('opc');
    expect(inferSupplyType('Imaging Unit C', 'other')).toBe('opc');
    expect(inferSupplyType('Developer Cyan', 'other')).toBe('developer');
    expect(inferSupplyType('Fusing Unit', 'other')).toBe('fuser');
    expect(inferSupplyType('Transfer Belt Unit', 'other')).toBe('transferUnit');
    expect(inferSupplyType('Toner Cartridge K', 'other')).toBe('toner');
    expect(inferSupplyType('Ink Cartridge Black', 'other')).toBe('ink');
    expect(inferSupplyType('Ozone Filter', 'other')).toBe('other');
    expect(inferSupplyType('Black Toner', 'toner')).toBe('toner');
    expect(inferSupplyType('Weird Thing', 'fuser')).toBe('fuser'); // a typed column wins
  });
});
