/**
 * The virtual laser printer — the built-in stand-in for a Konica Minolta
 * bizhub (or any network MFP), so the vendor-neutral tier of the status
 * tool (trays, toner, alerts over SNMP / IPP) can be rehearsed on a
 * machine without such a printer, in every shell.
 *
 * Where printerSimulator.ts emulates an Epson at the byte level (ST2
 * blocks over RAW jobs), this one answers at the tier the status tool
 * consumes: it hands out a `PrinterMibStatus` exactly as the Printer-MIB
 * and IPP readers would produce it from a real device. Scenario switching
 * is the same idea as the Epson simulator's: one call, the next poll
 * re-diagnoses.
 */

import type { MibAlert, PrinterMibStatus } from './printerMib';

/** Picker id — the `virtual:` prefix matches the other virtual queues. */
export const VIRTUAL_LASER_ID = 'virtual:laser';
/** i18n key of the picker label. */
export const VIRTUAL_LASER_LABEL = 'Virtual laser printer (demo)';
/** Queue name the simulated spooler reports. */
export const VIRTUAL_LASER_NAME = 'KONICA MINOLTA bizhub C360i (Virtual)';
/** The address the demo "answers" on — shown like a discovered one. */
export const VIRTUAL_LASER_HOST = '192.0.2.60';

export type LaserScenario = 'healthy' | 'toner-low' | 'tray-empty' | 'paper-jam' | 'trouble-code' | 'printing' | 'offline' | 'waste-full' | 'drum-near-end' | 'toner-out' | 'banner-wait';

/** i18n keys of the laser scenarios, in display order. */
export const LASER_SIM_SCENARIOS: ReadonlyArray<{ id: LaserScenario; label: string }> = [
  { id: 'healthy', label: 'Healthy' },
  { id: 'toner-low', label: 'Toner low' },
  { id: 'tray-empty', label: 'Tray 2 out of paper' },
  { id: 'paper-jam', label: 'Paper jam' },
  { id: 'trouble-code', label: 'Trouble code on the panel' },
  { id: 'waste-full', label: 'Waste toner box full' },
  { id: 'drum-near-end', label: 'Drum near its end' },
  { id: 'toner-out', label: 'Colour toner out' },
  { id: 'banner-wait', label: 'Waiting for banner paper' },
  { id: 'printing', label: 'Printing' },
  { id: 'offline', label: 'Printer offline' },
];

export function isVirtualLaser(printer: string | null | undefined): boolean {
  return printer === VIRTUAL_LASER_ID || printer === VIRTUAL_LASER_NAME;
}

let scenario: LaserScenario = 'healthy';

export function getLaserScenario(): LaserScenario {
  return scenario;
}

export function setLaserScenario(id: LaserScenario): void {
  scenario = id;
}

/** The demo's coarse spooler word per scenario (the picker strip / chip). */
export function laserCoarseStatus(id: LaserScenario = scenario): string {
  switch (id) {
    case 'tray-empty': return 'paper-out';
    case 'paper-jam': return 'paper-jam';
    case 'trouble-code': return 'error';
    case 'waste-full': return 'error';
    case 'toner-out': return 'error';
    case 'printing': return 'printing';
    case 'offline': return 'offline';
    default: return 'idle';
  }
}

/**
 * What the virtual laser "reports" — a bizhub C360i with two A4 cassettes
 * and a bypass, four toners, a waste-toner box and a drum unit, in the
 * state the current scenario calls for.
 */
export function virtualLaserMib(id: LaserScenario = scenario): PrinterMibStatus {
  const out: PrinterMibStatus = {
    source: 'snmp', vendor: 'konica-minolta', model: 'KONICA MINOLTA bizhub C360i', serial: 'A1B2C3D4E5F6',
    description: 'KONICA MINOLTA C360iSeriesPCL', sysObjectID: '1.3.6.1.4.1.18334.1.1.1.2.1.210.2.1',
    state: 'idle', errorBits: [], reasons: [],
    supplies: [
      { index: 1, name: 'Toner Cartridge Black TN-328K', type: 'toner', color: 'K', percent: 68, level: 68, max: 100, receptacle: false },
      { index: 2, name: 'Toner Cartridge Cyan TN-328C', type: 'toner', color: 'C', percent: 23, level: 23, max: 100, receptacle: false },
      { index: 3, name: 'Toner Cartridge Magenta TN-328M', type: 'toner', color: 'M', percent: 41, level: 41, max: 100, receptacle: false },
      { index: 4, name: 'Toner Cartridge Yellow TN-328Y', type: 'toner', color: 'Y', percent: 77, level: 77, max: 100, receptacle: false },
      { index: 5, name: 'Waste Toner Box WX-107', type: 'wasteToner', color: 'other', percent: 34, level: 34, max: 100, receptacle: true },
      { index: 6, name: 'Drum Unit Black', type: 'opc', color: 'other', percent: 81, level: 81, max: 100, receptacle: false },
    ],
    trays: [
      { index: 1, name: 'Tray 1', media: 'A4', dimsMm: [210, 297], percent: 62, capacity: 500, level: 310, capacityUnit: 'sheets', status: { available: true, nonCritical: false, critical: false, offline: false, transitioning: false, raw: 0 }, type: 'Removable tray' },
      { index: 2, name: 'Tray 2', media: 'A4', dimsMm: [210, 297], percent: 100, capacity: 500, level: 500, capacityUnit: 'sheets', status: { available: true, nonCritical: false, critical: false, offline: false, transitioning: false, raw: 0 }, type: 'Removable tray' },
      { index: 3, name: 'Bypass tray', media: 'Letter', dimsMm: [215.9, 279.4], percent: null, capacity: null, level: -3, capacityUnit: 'sheets', status: { available: true, nonCritical: false, critical: false, offline: false, transitioning: false, raw: 0 }, type: 'Manual feed' },
    ],
    defaultTray: 1, alerts: [], display: 'Ready', pages: 184_223, marginsMm: null, layout: 'rfc3805',
  };
  const alert = (severity: MibAlert['severity'], group: string, code: string, description: string): MibAlert =>
    ({ index: out.alerts.length + 1, severity, group, groupIndex: null, code, description });
  const tray = (i: number) => out.trays.find(t => t.index === i)!;
  const toner = (i: number) => out.supplies.find(s => s.index === i)!;
  switch (id) {
    case 'toner-low':
      toner(2).percent = toner(2).level = 8;
      out.errorBits = ['lowToner'];
      out.alerts.push(alert('warning', 'Supplies', 'Toner almost empty', 'Cyan toner is almost empty.'));
      break;
    case 'tray-empty':
      tray(2).percent = 0;
      tray(2).level = 0;
      tray(2).status = { available: true, nonCritical: true, critical: false, offline: false, transitioning: false, raw: 8 };
      out.errorBits = ['noPaper', 'inputTrayEmpty'];
      out.alerts.push(alert('critical', 'Paper feed', 'Paper supply empty', 'Tray 2: out of paper.'));
      out.display = 'Add paper: Tray 2';
      break;
    case 'paper-jam':
      out.errorBits = ['jammed'];
      out.alerts.push(alert('critical', 'Paper feed', 'Paper jam', 'Paper jam in Tray 1.'));
      out.display = 'Paper jam: Tray 1';
      break;
    case 'trouble-code':
      out.errorBits = ['serviceRequested'];
      out.state = 'offline'; // a machine in trouble does not take jobs
      out.alerts.push(alert('critical', 'Printer', 'Trouble code', 'Trouble C-0202: Tray 1 feeder up/down abnormality'));
      out.display = 'Trouble C-0202';
      break;
    case 'printing':
      out.state = 'printing';
      tray(1).percent = 60;
      tray(1).level = 300;
      tray(1).status = { available: true, nonCritical: false, critical: false, offline: false, transitioning: false, raw: 6 };
      break;
    // What the i-series panel says, in its own words — the bizhub keeps its
    // consumable announcements on the panel line and in the alert table.
    case 'waste-full':
      toner(5).percent = toner(5).level = 100;
      out.alerts.push(alert('critical', 'Supplies', 'Receptacle full', 'Waste Toner Box is full. Replace it with a new one.'));
      out.display = 'Replace Waste Toner Box';
      break;
    case 'drum-near-end':
      toner(6).percent = toner(6).level = 6;
      out.alerts.push(alert('warning', 'Supplies', 'Unit near its end of life', 'Drum Unit Black is near the end of its life. Prepare a new one.'));
      break;
    case 'toner-out':
      toner(2).percent = toner(2).level = 0;
      out.errorBits = ['noToner'];
      out.alerts.push(alert('critical', 'Supplies', 'Supply empty', 'Toner Cartridge Cyan is empty. Replace it.'));
      out.display = 'Replace Toner Cartridge (Cyan)';
      break;
    case 'banner-wait':
      out.alerts.push(alert('info', 'Printer', 'Other', 'Banner printing: set the paper in the Bypass Tray, then tap [Complete].'));
      out.display = 'Banner: set paper in Bypass Tray';
      break;
    case 'offline':
      out.state = 'offline';
      out.errorBits = ['offline'];
      break;
    default:
      break;
  }
  return out;
}
