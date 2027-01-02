import { beforeEach, describe, expect, it } from 'vitest';
import {
  PrinterSimulator, VIRTUAL_PRINTER_2_ID, VIRTUAL_PRINTER_2_LABEL, VIRTUAL_PRINTER_2_NAME, VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_MODEL,
  encodeSt2, extractCtrlFrames, getVirtualPrinter, isVirtualPrinter, resetVirtualPrinter, virtualPrinterId, virtualPrinterLabel, virtualPrinterRow,
  virtualPrinterRows, PRINTER_SIM_SCENARIOS, VIRTUAL_PRINTERS,
} from '../printerSimulator';
import { VIRTUAL_LASER_ID } from '../virtualLaser';
import { EPSON_MODELS } from '../epsonModels';
import {
  buildD4Command, buildRemoteCommand, buildEjlIdRequest, buildCartridgeQuery, buildVersionQuery,
  buildD4SessionSteps, parseSt2Status, parseSt2Status as parse, parseEjlIdReply, parseOldInkReply, parseFirmwareReply,
  parseDeviceIdReply, parseCartridgeReply, parseHex,
  parseEepromReads, parseEepromStatus,
  eepromReadFrame, eepromWriteFrame, sha1Bytes, rwResetFrame, parseRwReply,
  epsonReadWaste, epsonResetWasteTemporary, epsonResetWastePermanent, epsonReadStats, epsonReadCartridges,
  epsonDumpEeprom, wastePercent, epsonVirtualTransact,
} from '../epsonMaint';

const MODEL = EPSON_MODELS[VIRTUAL_PRINTER_MODEL]!;

const run = (hex: string): Uint8Array => getVirtualPrinter().write(parseHex(hex));

beforeEach(() => {
  resetVirtualPrinter();
});

describe('ST2 encoder', () => {
  it('round-trips through the real parser', () => {
    const sim = new PrinterSimulator('ink-low');
    const st = parseSt2Status(encodeSt2(sim.state))!;
    expect(st).not.toBeNull();
    expect(st.status).toBe('Idle (ready)');
    expect(st.errorIds).toEqual([]);
    expect(st.warningIds).toEqual([0x10, 0x11]);
    expect(st.ink.map(i => [i.cartridge, i.color, i.level])).toEqual([
      ['Black', 'Black', 14], ['Cyan', 'Cyan', 9], ['Magenta', 'Magenta', 52], ['Yellow', 'Yellow', 63],
    ]);
    expect(st.serial).toBe(sim.state.serial);
    expect(st.paperCount).toEqual({ normal: 1284, page: 1284, color: 1102, mono: 182, blank: 0 });
  });

  it('carries errors and the maintenance box', () => {
    const sim = new PrinterSimulator('waste-overflow');
    const st = parseSt2Status(encodeSt2(sim.state))!;
    expect(st.status).toBe('Error');
    expect(st.errorIds).toEqual([0x10]);
    expect(st.errors).toEqual(['Waste ink pad counter overflow']);
    expect(st.maintenanceBoxes).toEqual([{ level: 2, resetCount: 0 }]);
  });
});

describe('extractCtrlFrames', () => {
  it('finds a bare frame behind the D4 entry', () => {
    const frames = extractCtrlFrames(parseHex(buildD4Command('st', 1)));
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ cmd: 'st', args: [1] });
  });

  it('finds commands wrapped in REMOTE1 and ignores the wrapper text', () => {
    const frames = extractCtrlFrames(parseHex(buildRemoteCommand('CH', 0, 0)));
    expect(frames.map(f => f.cmd)).toEqual(['CH']);
  });

  it('finds every frame of a 1284.4 session, skipping packet headers', () => {
    const steps = buildD4SessionSteps([buildCartridgeQuery(1), buildVersionQuery()]);
    const frames = extractCtrlFrames(new Uint8Array(steps.flatMap(s => [...parseHex(s.hex)])));
    expect(frames.map(f => f.cmd)).toEqual(['ii', 'vi']);
    expect(frames[0]!.args).toEqual([1, 1]);
  });

  it('does not mistake print text or the @EJL prologue for commands', () => {
    const text = new TextEncoder().encode('AnchorWorks test 0123456789 REMOTE1 @EJL 1284.4\n');
    expect(extractCtrlFrames(text)).toEqual([]);
  });

  it('rejects a known name with an implausible argument count', () => {
    // "st" followed by a huge LE16 length is text, not a frame.
    expect(extractCtrlFrames(new TextEncoder().encode('status st  \x30\x30'))).toEqual([]);
  });
});

describe('PrinterSimulator protocol answers', () => {
  it('answers the ST2 status query with a block the real parser reads', () => {
    const reply = run(buildD4Command('st', 1));
    const st = parseSt2Status(reply)!;
    expect(st.status).toBe('Idle (ready)');
    expect(st.ink).toHaveLength(4);
    expect(st.serial).toBe('V5TN072411');
    expect(explain(reply)).toContain('@BDC ST2');
  });

  it('answers identity, firmware and device-ID queries', () => {
    const id = parseEjlIdReply(run(buildEjlIdRequest()));
    expect(id).toContain('MFG:EPSON');
    expect(id).toContain('MDL:ET-2800 Series');
    const fw = parseFirmwareReply(run(buildD4Command('vi', 0)))!;
    expect(fw.code).toBe('AW23K5');
    expect(fw.date).toBe('2020-05-23');
    expect(parseDeviceIdReply(run(buildD4Command('di', 1)))).toContain('MDL:ET-2800 Series');
  });

  it('answers cartridge-chip queries for the four tanks and reports the rest empty', async () => {
    const sim = getVirtualPrinter();
    const r1 = parseCartridgeReply(sim.write(Uint8Array.from(buildCartridgeQuery(1))), 1)!;
    expect(r1).toMatchObject({ kind: 'cartridge', slot: 1, color: 'Black' });
    const r4 = parseCartridgeReply(sim.write(Uint8Array.from(buildCartridgeQuery(4))), 4)!;
    expect(r4).toMatchObject({ kind: 'cartridge', slot: 4, color: 'Yellow' });
    const r5 = parseCartridgeReply(sim.write(Uint8Array.from(buildCartridgeQuery(5))), 5)!;
    expect(r5).toEqual({ kind: 'empty' });
    // The high-level scan stops at the first empty slot.
    await expect(epsonReadCartridges(VIRTUAL_PRINTER_ID, { transport: 'virtual' })).resolves.toHaveLength(4);
  });

  it('answers the classic ST ink query with IQ: percentages', () => {
    const inks = parseOldInkReply(run(buildRemoteCommand('ST', 0, 1)))!;
    expect(inks.map(i => i.level)).toEqual([78, 64, 71, 90]);
  });

  it('stays silent when offline', () => {
    getVirtualPrinter().loadScenario('offline');
    expect(run(buildD4Command('st', 1)).length).toBe(0);
  });

  it('head cleaning and nozzle checks consume ink and feed the waste counter', async () => {
    const sim = getVirtualPrinter();
    const before = sim.wasteReadings()[0]!.percent;
    run(buildRemoteCommand('CH', 0, 0));
    run(buildD4Command('VI', 0));
    expect(sim.state.cleaningCount).toBe(7);
    expect(sim.state.nozzleChecks).toBe(3);
    expect(sim.state.inks[0]!.level).toBe(76);
    expect(sim.wasteReadings()[0]!.percent).toBeCloseTo(before + 0.6, 1);
    // The next status queries report the transient states, then resting.
    expect(parse(run(buildD4Command('st', 1)))!.status).toBe('Cleaning');
    expect(parse(run(buildD4Command('st', 1)))!.status).toBe('Ink charging');
    expect(parse(run(buildD4Command('st', 1)))!.status).toBe('Nozzle check');
    expect(parse(run(buildD4Command('st', 1)))!.status).toBe('Idle (ready)');
  });

  it('counts a printed text page', () => {
    const sim = getVirtualPrinter();
    run('1b 40 41 6e 63 68 6f 72 57 6f 72 6b 73 20 74 65 73 74 20 30 31 32 33 34 35 36 37 38 39 20 0c');
    expect(sim.state.pages.page).toBe(1285);
    expect(sim.state.printedBytes).toBeGreaterThan(20);
  });
});

describe('EEPROM emulation through the real tool functions', () => {
  it('reads the waste counters of the emulated model', async () => {
    const r = await epsonReadWaste(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' });
    expect(r.readings.map(x => x.label)).toEqual(['Main waste pad', 'Borderless waste', 'Third waste counter']);
    expect(r.readings[0]!.percent).toBeCloseTo(21, 0);
    expect(r.values.get(47)).toBeDefined();
  });

  it('reads statistics (big-endian counters)', async () => {
    const stats = await epsonReadStats(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' });
    const byName = Object.fromEntries(stats.map(s => [s.name, s.value]));
    expect(byName['Total print page counter']).toBe(1284);
    expect(byName['Manual cleaning counter']).toBe(6);
    expect(byName['Maintenance required level of 1st waste ink counter']).toBe(94);
  });

  it('denies writes with a wrong key and accepts the factory key', () => {
    const sim = getVirtualPrinter();
    const bad = sim.write(Uint8Array.from(eepromWriteFrame(MODEL.readKey, 'WRONGKEY', 48, 0)));
    expect(parseEepromStatus(bad)).toEqual({ ok: 0, na: 1 });
    const good = sim.write(Uint8Array.from(eepromWriteFrame(MODEL.readKey, MODEL.writeKey, 48, 0x5a)));
    expect(parseEepromStatus(good)).toEqual({ ok: 1, na: 0 });
    const reads = parseEepromReads(sim.write(Uint8Array.from(eepromReadFrame(MODEL.readKey, 48))));
    expect(reads).toEqual([{ addr: 48, value: 0x5a }]);
  });

  it('denies reads with a wrong model key', () => {
    const sim = getVirtualPrinter();
    const reply = sim.write(Uint8Array.from(eepromReadFrame([1, 2], 48)));
    expect(parseEepromReads(reply)).toEqual([]);
    expect(parseEepromStatus(reply).na).toBe(1);
  });

  it('temporary reset clears the overflow until power cycle', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('waste-overflow');
    expect(parse(run(buildD4Command('st', 1)))!.errorIds).toEqual([0x10]);
    const digest = await sha1Bytes(sim.state.serial);
    const reply = sim.write(Uint8Array.from(rwResetFrame(digest)));
    expect(parseRwReply(reply).ok).toBe(true);
    expect(parse(run(buildD4Command('st', 1)))!.errorIds).toEqual([]);
    expect((await epsonReadWaste(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' })).readings[0]!.percent).toBe(0);
    sim.powerCycle();
    expect((await epsonReadWaste(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' })).readings[0]!.percent).toBeGreaterThan(100);
  });

  it('temporary reset through the high-level flow', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('waste-overflow');
    const r = await epsonResetWasteTemporary(VIRTUAL_PRINTER_ID, sim.state.serial, { transport: 'virtual' });
    expect(r.ok).toBe(true);
    expect(parse(run(buildD4Command('st', 1)))!.errorIds).toEqual([]);
  });

  it('factory reset writes the model map and the counters read back as zero', async () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('waste-overflow');
    const r = await epsonResetWastePermanent(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' });
    expect(r.ok).toBe(true);
    expect(r.okCount).toBe(Object.keys(MODEL.rawReset).length);
    expect(r.naCount).toBe(0);
    const after = await epsonReadWaste(VIRTUAL_PRINTER_ID, MODEL, { transport: 'virtual' });
    expect(after.readings.map(x => x.percent)).toEqual([0, 0, 0]);
  });

  it('dumps the whole counter area for the backup flow', async () => {
    const addrs = [...Array(512).keys(), ...(MODEL.serial ?? [])];
    const dump = await epsonDumpEeprom(VIRTUAL_PRINTER_ID, MODEL, addrs, { transport: 'virtual', chunk: 64 });
    expect(dump.answered).toBe(addrs.length);
    // Serial bytes read back as ASCII.
    const serial = (MODEL.serial ?? []).map(a => String.fromCharCode(dump.values.get(a)!)).join('');
    expect(serial).toBe('V5TN072411');
  });

  it('decodes waste percentages the same way the tool does', () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    const oids = MODEL.mainWaste.oids;
    expect(wastePercent(oids.map(a => sim.eeprom.get(a)), MODEL.mainWaste.divider!)).toBeCloseTo(21, 0);
  });
});

describe('scenarios', () => {
  it('covers every scenario id with a label', () => {
    const ids = PRINTER_SIM_SCENARIOS.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(() => new PrinterSimulator(id)).not.toThrow();
  });

  it('emulates the Windows queue per scenario', () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('stuck-job');
    expect(sim.listJobs()).toHaveLength(2);
    expect(sim.listJobs()[0]!.status).toBe(0);
    expect(Date.now() - sim.listJobs()[1]!.submittedMs).toBeGreaterThan(45 * 60_000);
    sim.loadScenario('paused');
    expect(sim.spoolerStatus().status & 0x1).toBe(1);
    sim.configureQueue({ paused: false });
    expect(sim.spoolerStatus().status & 0x1).toBe(0);
    sim.loadScenario('use-printer-offline');
    expect(sim.spoolerStatus().attributes & 0x400).toBe(0x400);
    sim.configureQueue({ workOffline: false });
    expect(sim.spoolerStatus().attributes & 0x400).toBe(0);
    expect(sim.clearJobs()).toEqual({ cancelled: 1, failed: 0 });
    expect(sim.listJobs()).toEqual([]);
  });

  it('derives the picker row coarse word from the emulated spooler state', () => {
    const sim = getVirtualPrinter();
    sim.loadScenario('healthy');
    expect(virtualPrinterRow().status).toBe('idle');
    for (const [scenario, coarse] of [['waste-overflow', 'error'], ['paper-jam', 'paper-jam'], ['paused', 'paused'], ['printing', 'printing'], ['offline', 'offline'], ['use-printer-offline', 'offline']] as const) {
      sim.loadScenario(scenario);
      expect(sim.coarseStatus(), scenario).toBe(coarse);
    }
  });

  it('offers a second virtual queue and a virtual laser, so the multi-printer views have something to show', () => {
    expect(VIRTUAL_PRINTERS.map(v => v.id)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
    const rows = virtualPrinterRows();
    expect(rows.map(r => [r.name, r.driver, r.status])).toEqual([
      [VIRTUAL_PRINTER_ID, 'EPSON ET-2800 Series (virtual)', 'idle'],
      [VIRTUAL_PRINTER_2_ID, 'EPSON ET-2800 Series #2 (virtual)', 'idle'],
      [VIRTUAL_LASER_ID, 'KONICA MINOLTA C360iSeriesPCL (virtual)', 'idle'],
    ]);
    // The laser is a network queue of another brand: no Epson flag, its demo address on board.
    const laser = rows.find(r => r.name === VIRTUAL_LASER_ID)!;
    expect(laser.isEpson).toBe(false);
    expect(laser.vendor).toBe('konica-minolta');
    expect(laser.isNetwork).toBe(true);
    expect(typeof laser.host).toBe('string');
    // Low on ink is protocol data: the second queue's Windows view says nothing.
    expect(getVirtualPrinter(VIRTUAL_PRINTER_2_ID).scenario).toBe('ink-low');
    expect(virtualPrinterRow(VIRTUAL_PRINTER_2_ID).port).toBe('USB004 (Virtual printer)');
    // Ids and simulated queue names both resolve; anything else does not.
    expect(virtualPrinterId(VIRTUAL_PRINTER_2_NAME)).toBe(VIRTUAL_PRINTER_2_ID);
    expect(isVirtualPrinter(VIRTUAL_PRINTER_2_ID)).toBe(true);
    expect(isVirtualPrinter(VIRTUAL_PRINTER_2_NAME)).toBe(true);
    expect(isVirtualPrinter('EPSON ET-2800 Series')).toBe(false);
    expect(virtualPrinterId('EPSON ET-2800 Series')).toBeNull();
    // An unknown name means the first one, so single-printer callers need no argument.
    expect(getVirtualPrinter('bogus')).toBe(getVirtualPrinter());
    expect(VIRTUAL_PRINTER_2_LABEL).toBe('Virtual printer 2 (demo)');
    // The picker label follows the id or the queue name; a real queue has none.
    expect(virtualPrinterLabel(VIRTUAL_PRINTER_2_NAME)).toBe(VIRTUAL_PRINTER_2_LABEL);
    expect(virtualPrinterLabel(VIRTUAL_PRINTER_ID)).toBe('Virtual printer (demo)');
    expect(virtualPrinterLabel('EPSON ET-2800 Series')).toBeNull();
  });

  it('keeps the two simulators apart: state, scenario and the queue the spooler reports', async () => {
    const a = getVirtualPrinter(VIRTUAL_PRINTER_ID);
    const b = getVirtualPrinter(VIRTUAL_PRINTER_2_ID);
    expect(a).not.toBe(b);
    b.loadScenario('paper-jam');
    expect(a.scenario).toBe('healthy');
    expect(b.scenario).toBe('paper-jam');
    expect(b.spoolerStatus().name).toBe(VIRTUAL_PRINTER_2_NAME);
    expect(a.spoolerStatus().name).toBe('EPSON ET-2800 Series (Virtual)');
    // The protocol layer reaches each one by queue name.
    expect(parse(run(buildD4Command('st', 1)))!.status).toBe('Idle (ready)');
    const reply = await epsonVirtualTransact(buildD4Command('st', 1), 1, VIRTUAL_PRINTER_2_ID);
    expect(parse(reply)!.ink.map(i => i.level)).toEqual([70, 60, 66, 80]);
    expect(parse(reply)!.errors).toContain('Paper jam');
    const waste = await epsonReadWaste(VIRTUAL_PRINTER_2_NAME, MODEL, { transport: 'virtual' });
    expect(waste.readings[0]!.percent).toBeCloseTo(b.wasteReadings()[0]!.percent, 1);
    expect((await epsonReadStats(VIRTUAL_PRINTER_2_ID, MODEL, { transport: 'virtual' })).length).toBeGreaterThan(0);
    expect(b.state.serial).toBe('V5TN072412');
  });

  it('exposes a picker row and an id predicate', () => {
    expect(isVirtualPrinter(VIRTUAL_PRINTER_ID)).toBe(true);
    expect(isVirtualPrinter('EPSON ET-2800 Series')).toBe(false);
    expect(virtualPrinterRow()).toMatchObject({ name: VIRTUAL_PRINTER_ID, isEpson: true, status: 'idle' });
  });
});

function explain(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}
