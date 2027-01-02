import { describe, expect, it } from 'vitest';
import {
  EPSON_MODELS, counterPercent, counterValue, ensureEpsonModelDatabase, epsonModelNames, epsonWasteCounters, isReadOnlyModel, lookupEpsonModel,
} from '../epsonModels';
import { epsonBackupAddresses, epsonReadWaste, epsonResetWastePermanent, guessEpsonModel } from '../epsonMaint';
import { VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_MODEL, getVirtualPrinter } from '../printerSimulator';

const MODEL = EPSON_MODELS[VIRTUAL_PRINTER_MODEL]!;

describe('model database', () => {
  // Runs first in this file: the extended table is only loaded on demand.
  it('keeps the extended table out of the lookup until it is loaded', () => {
    expect(lookupEpsonModel('L18050')).toBeNull();
    expect(epsonModelNames()).not.toContain('L18050');
  });

  it('carries the L3250 family on ET-2812 with the third counter and the completion byte', () => {
    for (const n of ['ET-2812', 'ET-2814', 'L3250', 'L3251', 'L3253', 'L3255']) {
      const e = EPSON_MODELS[n]!;
      expect(e.readKey).toEqual([74, 54]);
      expect(e.writeKey).toBe('Maribaya');
      expect(e.mainWaste).toEqual({ oids: [48, 49, 47], divider: 63.46 });
      expect(e.thirdWaste).toEqual({ oids: [252, 253, 254], divider: 13 });
      expect(e.resetCommit).toEqual({ 256: 254 });
      expect(e.source).toBe('epson_print_conf');
    }
    expect(EPSON_MODELS['L3251']).toBe(EPSON_MODELS['L3250']);
  });

  it('loads the extended table on demand — the L18050 family comes from EWR', async () => {
    expect(await ensureEpsonModelDatabase()).toBe(true);
    const e = lookupEpsonModel('L18050')!;
    expect(e.source).toBe('ewr');
    expect(e.readKey).toEqual([75, 51]);
    expect(e.writeKey).toBe('Nihiwatu');
    expect(e.rawReset).toEqual({ 64: 0, 67: 0, 68: 0, 75: 0, 77: 94, 78: 0, 112: 94, 535: 0, 536: 0 });
    // EWR knows the reset bytes but not the scale: no divider.
    expect(e.mainWaste).toEqual({ oids: [64, 67, 68, 75, 78, 535, 536] });
    expect(e.serial).toEqual([216, 217, 218, 219, 220, 221, 222, 223, 224, 225]);
    expect(e.memHigh).toBe(2047);
    for (const n of ['L18058', 'L8050', 'L8058', 'ET-8550', 'ET-8500', 'L8188', 'L8168', 'XP-3150']) expect(lookupEpsonModel(n)?.source, n).toBe('ewr');
    expect(lookupEpsonModel('L8188')).toBe(lookupEpsonModel('ET-8550'));
    expect(epsonModelNames()).toContain('L18050');
    // Loading twice is a no-op and still resolves.
    expect(await ensureEpsonModelDatabase()).toBe(true);
  });

  it('has well-formed entries everywhere, the base table winning on shared names', async () => {
    await ensureEpsonModelDatabase();
    const names = epsonModelNames();
    expect(names.length).toBeGreaterThan(1400);
    expect(names).toEqual([...names].sort());
    for (const n of names) {
      const e = lookupEpsonModel(n)!;
      expect(e.readKey).toHaveLength(2);
      for (const k of e.readKey) expect(Number.isInteger(k) && k >= 0 && k <= 255, n).toBe(true);
      // Read-only models: no reset addresses means no counter either; a
      // model without a write key may still know its pads (readable, not resettable).
      if (e.writeKey) expect(e.writeKey, n).toHaveLength(8);
      else expect(e.writeKey, n).toBe('');
      if (Object.keys(e.rawReset).length === 0) expect(e.mainWaste.oids.length, n).toBe(0);
      else expect(e.mainWaste.oids.length, n).toBeGreaterThan(0);
      if (e.source === 'epson_print_conf') {
        expect(e.writeKey, n).toHaveLength(8);
        expect(Object.keys(e.rawReset).length, n).toBeGreaterThan(0);
      }
      if (isReadOnlyModel(e)) expect(epsonModelNames().length, n).toBeGreaterThan(0);
      for (const [a, v] of Object.entries(e.rawReset)) {
        expect(Number(a), n).toBeGreaterThanOrEqual(0);
        expect(v, n).toBeGreaterThanOrEqual(0);
        expect(v, n).toBeLessThanOrEqual(255);
      }
      for (const { counter } of epsonWasteCounters(e)) {
        if (counter.divider !== undefined) expect(counter.divider, n).toBeGreaterThan(0);
        for (const p of counter.parts ?? []) expect(counter.oids, n).toContain(p.addr);
        if (counter.parts) expect(counter.oids, n).toEqual([...new Set(counter.parts.map(p => p.addr))]);
      }
      for (const mask of Object.values(e.resetCommit ?? {})) expect(mask, n).toBeGreaterThanOrEqual(0);
      for (const mask of Object.values(e.resetCommit ?? {})) expect(mask, n).toBeLessThanOrEqual(255);
      for (const addrs of Object.values(e.stats ?? {})) for (const a of addrs) expect(Number.isInteger(a) && a >= 0, n).toBe(true);
    }
    for (const [n, e] of Object.entries(EPSON_MODELS)) expect(lookupEpsonModel(n)).toBe(e);
  });

  it('backs up every address a reset can touch, not just 0..511', () => {
    const addrs = epsonBackupAddresses({
      ...MODEL, rawReset: { ...MODEL.rawReset, 535: 0 }, stats: { 'Total print page counter': [1027, 1026, 1025, 1024] }, serial: [216],
    });
    expect(addrs.slice(0, 512)).toEqual([...Array(512).keys()]);
    for (const a of [535, 1024, 1027, 216]) expect(addrs).toContain(a);
    expect(addrs).toEqual([...new Set(addrs)].sort((a, b) => a - b));
  });
});

describe('counter decoding', () => {
  it('reads a plain little-endian counter and its percentage', () => {
    const bytes: Record<number, number> = { 48: 0x35, 49: 0x05, 47: 0x00 };
    expect(counterValue(MODEL.mainWaste, a => bytes[a])).toBe(0x0535);
    expect(counterPercent(MODEL.mainWaste, 0x0535)).toBe(21.01);
    expect(counterValue(MODEL.mainWaste, a => bytes[a + 100])).toBeNull();
    expect(counterPercent(MODEL.mainWaste, null)).toBeNull();
  });

  it('applies mask and weight to bit-field counters (EWR byte model)', () => {
    const counter = {
      oids: [48, 49, 47], divider: 63.46,
      parts: [{ addr: 48, mask: 255, weight: 1 }, { addr: 49, mask: 255, weight: 256 }, { addr: 47, mask: 15, weight: 254 }],
    };
    // The high nibble of byte 47 belongs to the other pad and must not leak in.
    const bytes: Record<number, number> = { 48: 0x01, 49: 0x02, 47: 0xf3 };
    expect(counterValue(counter, a => bytes[a])).toBe(0x0201 + 3 * 254);
    expect(counterPercent(counter, 0x0201 + 3 * 254)).toBe(20.09);
    expect(counterValue({ ...counter, parts: [{ addr: 47, mask: 240, weight: 379 }, { addr: 50, mask: 255, weight: 1 }, { addr: 51, mask: 255, weight: 256 }] }, a => bytes[a] ?? 0)).toBe(15 * 379);
  });

  it('gives no percentage when the scale is unknown', () => {
    const counter = { oids: [64, 67, 68] };
    expect(counterValue(counter, a => ({ 64: 1, 67: 2, 68: 3 })[a])).toBe(1 + 2 * 256 + 3 * 65536);
    expect(counterPercent(counter, 1)).toBeNull();
    expect(epsonWasteCounters({ ...MODEL, mainWaste: counter })[0]!.label).toBe('Pad counter (scale unknown)');
  });

  it('labels the counters in display order', () => {
    expect(epsonWasteCounters(MODEL).map(c => c.label)).toEqual(['Main waste pad', 'Borderless waste', 'Third waste counter']);
    expect(epsonWasteCounters({ ...MODEL, extraWaste: [MODEL.thirdWaste!, MODEL.thirdWaste!] }).map(c => c.label))
      .toEqual(['Main waste pad', 'Borderless waste', 'Third waste counter', 'Waste counter 4', 'Waste counter 5']);
  });
});

describe('guessEpsonModel', () => {
  it('matches the Windows queue names of the L3250 family', () => {
    expect(guessEpsonModel('EPSON L3250 Series')).toBe('L3250');
    expect(guessEpsonModel('EPSON L3255 Series')).toBe('L3255');
    expect(guessEpsonModel('EPSON ET-2814 Series')).toBe('ET-2814');
  });

  it('matches whole names only', () => {
    expect(guessEpsonModel('EPSON ET-2500 Series')).toBe('ET-2500');
    // "T50" and "ET-2500" never match inside a longer model number.
    expect(guessEpsonModel('EPSON ET-25000 Series')).toBeNull();
    expect(guessEpsonModel('EPSON T50 Series')).toBe('T50');
    expect(guessEpsonModel('EPSON Stylus T50')).toBe('Stylus T50');
  });

  it('finds extended models once the table is loaded', async () => {
    await ensureEpsonModelDatabase();
    expect(guessEpsonModel('EPSON L18050 Series')).toBe('L18050');
    expect(guessEpsonModel('EPSON ET-8550 Series')).toBe('ET-8550');
    expect(guessEpsonModel('USB Printing Support', 'MFG:EPSON;MDL:L8188 Series;')).toBe('L8188');
    expect(guessEpsonModel('HP DeskJet 2130', 'MFG:HP;MDL:2130;')).toBeNull();
  });
});

describe('factory reset completion byte', () => {
  it('clears the masked bits after the counter writes and verifies them', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('waste-overflow');
    sim.eeprom.set(256, 0x5f);
    const r = await epsonResetWastePermanent(VIRTUAL_PRINTER_ID, { ...MODEL, resetCommit: { 256: 254 } }, { transport: 'virtual' });
    expect(r.ok).toBe(true);
    expect(r.commit).toEqual([{ addr: 256, before: 0x5f, after: 0x5e, verified: true }]);
    expect(sim.eeprom.get(256)).toBe(0x5e);
  });

  it('only reads when the flag is already clear, and does nothing without a commit map', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    sim.eeprom.set(256, 0x02);
    const r = await epsonResetWastePermanent(VIRTUAL_PRINTER_ID, { ...MODEL, resetCommit: { 256: 254 } }, { transport: 'virtual' });
    expect(r.commit).toEqual([{ addr: 256, before: 0x02, after: 0x02, verified: true }]);
    expect(sim.eeprom.get(256)).toBe(0x02);
    expect(r.ok).toBe(true);
    const plain = await epsonResetWastePermanent(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' });
    expect(plain.commit).toEqual([]);
    expect(plain.ok).toBe(true);
  });

  it('reads pad bytes without a percentage when the scale is unknown', async () => {
    await ensureEpsonModelDatabase();
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    sim.eeprom.set(64, 0x12);
    sim.eeprom.set(67, 0x34);
    // The simulator only answers for its own keys; the layout is what is under test.
    const l18050 = { ...lookupEpsonModel('L18050')!, readKey: MODEL.readKey, writeKey: MODEL.writeKey };
    const r = await epsonReadWaste(VIRTUAL_PRINTER_ID, l18050, { transport: 'virtual' });
    expect(r.readings).toEqual([{ label: 'Pad counter (scale unknown)', percent: null, oids: [64, 67, 68, 75, 78, 535, 536] }]);
    expect(r.values.get(64)).toBe(0x12);
    expect(r.values.get(67)).toBe(0x34);
  });
});
