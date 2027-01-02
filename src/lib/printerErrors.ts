/**
 * Printer error-code knowledge base — what a code means and what to do
 * about it.
 *
 * Three places a printer reports trouble, one table for each:
 *
 *  - `epson-panel`  — codes on the printer's own LCD (E-01, W-11, 0x97,
 *    000031…) and, for models without a display, the light patterns
 *    (`epson-lights`). This is the path that works when the printer is in a
 *    HARD error: an Epson showing 0x97 answers no query at all, so the
 *    operator types what the panel says (`lookupErrorCode`).
 *  - `epson-st2`    — error / warning IDs inside the live ST2 status block
 *    (field table from the open-source epson_print_conf project, the same
 *    source the protocol layer in epsonMaint.ts uses).
 *  - `spooler` / `spooler-job` / `windows-print` — what Windows thinks of
 *    the queue (PRINTER_STATUS_* / PRINTER_ATTRIBUTE_* / JOB_STATUS_* bits
 *    from the WinSpool SDK) and the errors the spooler itself returns.
 *    Vendor-neutral: true for every installed printer.
 *
 * Every entry names its `source` and the UI shows it: `epson` = Epson's own
 * manual pages ("Product Status Messages" / "Product Light Status"),
 * `community` = repair / service-documentation sources, `microsoft` = the
 * Windows SDK. Codes are NOT universal across Epson models — the same hex
 * code can mean different things on different generations — so the UI always
 * reminds the operator to check the model's own manual.
 *
 * `diagnose()` merges a live snapshot (ST2 block + spooler bits + queue +
 * waste-counter readings + ink levels) into one de-duplicated, severity-
 * sorted list of `Issue`s, each carrying the built-in tools that apply.
 *
 * Texts are English source strings rendered through `t()`; the Chinese
 * dictionary (i18n-zh.ts) covers every one of them (guarded by test). Every
 * text is a plain string LITERAL here — the static i18n guard only counts
 * dictionary keys that appear verbatim in source — so no composed titles.
 */

import type { St2Status } from './epsonMaint';
import type { PrinterMibStatus } from './printerMib';
import { findTroubleCode, RECEPTACLE_HIGH_PERCENT, SUPPLY_LOW_PERCENT } from './printerMib';
import { KM_CODES } from './printerKmCodes';
import { KM_TROUBLE_ENTRY, KM_VENDOR_FIXES, MIB_CODES } from './printerMibCodes';

export type ErrorFamily =
  | 'epson-panel' | 'epson-lights' | 'epson-st2'
  | 'spooler' | 'spooler-job' | 'windows-print' | 'app'
  | 'km-panel' | 'printer-mib';

export type ErrorSeverity = 'error' | 'warning' | 'info';
export type ErrorSource = 'epson' | 'community' | 'microsoft' | 'app' | 'konica-minolta';

/** Built-in tools an entry's recommended handling can jump to. */
export type PrinterTool =
  | 'read-waste' | 'temp-reset' | 'factory-reset' | 'eeprom-backup'
  | 'head-clean' | 'nozzle-check'
  | 'resume-queue' | 'clear-queue'
  | 'refresh' | 'print-debug' | 'raw-workbench';

export interface ErrorCodeEntry {
  /** Stable id, e.g. `epson-panel.0x97`. */
  id: string;
  family: ErrorFamily;
  /** Canonical display code, e.g. `0x97`, `E-01`, `000031`. */
  code: string;
  /** Other spellings the operator may type; free text is also matched. */
  aliases?: string[];
  severity: ErrorSeverity;
  /** Short name shown in lists. */
  title: string;
  /** What it means / why it happens. */
  cause: string;
  /** Ordered recommended steps. */
  fixes: string[];
  tools?: PrinterTool[];
  source: ErrorSource;
}

/* ------------------------------------------------------------------ *
 * Windows bitmasks (winspool.h) — spelled as literals so the tables are
 * testable on every host; printer_status.rs returns the same raw values.
 */
export const PRINTER_STATUS_BITS = {
  PAUSED: 0x0000_0001, ERROR: 0x0000_0002, PENDING_DELETION: 0x0000_0004, PAPER_JAM: 0x0000_0008,
  PAPER_OUT: 0x0000_0010, MANUAL_FEED: 0x0000_0020, PAPER_PROBLEM: 0x0000_0040, OFFLINE: 0x0000_0080,
  IO_ACTIVE: 0x0000_0100, BUSY: 0x0000_0200, PRINTING: 0x0000_0400, OUTPUT_BIN_FULL: 0x0000_0800,
  NOT_AVAILABLE: 0x0000_1000, WAITING: 0x0000_2000, PROCESSING: 0x0000_4000, INITIALIZING: 0x0000_8000,
  WARMING_UP: 0x0001_0000, TONER_LOW: 0x0002_0000, NO_TONER: 0x0004_0000, PAGE_PUNT: 0x0008_0000,
  USER_INTERVENTION: 0x0010_0000, OUT_OF_MEMORY: 0x0020_0000, DOOR_OPEN: 0x0040_0000,
  SERVER_UNKNOWN: 0x0080_0000, POWER_SAVE: 0x0100_0000, SERVER_OFFLINE: 0x0200_0000,
  DRIVER_UPDATE_NEEDED: 0x0400_0000,
} as const;

export const PRINTER_ATTRIBUTE_BITS = {
  QUEUED: 0x0001, DIRECT: 0x0002, DEFAULT: 0x0004, SHARED: 0x0008, NETWORK: 0x0010,
  LOCAL: 0x0040, WORK_OFFLINE: 0x0400, ENABLE_BIDI: 0x0800, RAW_ONLY: 0x1000,
} as const;

export const JOB_STATUS_BITS = {
  PAUSED: 0x0001, ERROR: 0x0002, DELETING: 0x0004, SPOOLING: 0x0008, PRINTING: 0x0010,
  OFFLINE: 0x0020, PAPEROUT: 0x0040, PRINTED: 0x0080, DELETED: 0x0100, BLOCKED_DEVQ: 0x0200,
  USER_INTERVENTION: 0x0400, RESTART: 0x0800,
} as const;

/* ------------------------------------------------------------------ *
 * Shared fix steps
 */

/** The ink-pad family repeats these. */
const PAD_FIXES = [
  'Service the pads first: replace the maintenance box (box models) or have the internal pads replaced. Resetting without servicing can leak ink into the printer.',
  'Read the waste counters with the built-in tool to see which pad counter is over its limit.',
  'Temporary reset gets printing back until the next power cycle; run the factory reset right after servicing the pads.',
  'Epson publishes a free Ink Pad Reset Utility for many EcoTank models.',
];
const PAD_TOOLS: PrinterTool[] = ['read-waste', 'temp-reset', 'factory-reset'];
const CARRIAGE_FIXES = [
  'Turn the printer off, unplug it, open the scanner unit and remove any jammed or torn paper, tape or debris from the carriage path.',
  'Reseat the ink cartridges until they click; release the transportation lock on a new or recently moved printer.',
  'Wipe the clear encoder strip behind the carriage rail with a lint-free cloth.',
  'Turn the printer back on. If the error stays, the carriage mechanism needs service.',
];
const EPSON = 'epson' as const;
const COMMUNITY = 'community' as const;
const MICROSOFT = 'microsoft' as const;
const APP = 'app' as const;

/** One entry of the 0xE mechanical family — title passed as a literal. */
const carriageFamily = (suffix: string, title: string): ErrorCodeEntry => ({
  id: `epson-panel.0x${suffix}`, family: 'epson-panel', code: `0x${suffix}`, aliases: [suffix],
  severity: 'error', source: COMMUNITY, title,
  cause: 'Part of the 0xE family of mechanical errors: the carriage cannot move freely, an ink cartridge is not seated, or a cover or lock is not fully closed.',
  fixes: CARRIAGE_FIXES,
});

export const ERROR_CODES: ErrorCodeEntry[] = [
  /* ---------------- Epson LCD codes (EcoTank-style E/W/I codes) -------- */
  {
    id: 'epson-panel.E-01', family: 'epson-panel', code: 'E-01', aliases: ['E01'], severity: 'error', source: EPSON,
    title: 'Printer error (E-01)',
    cause: 'A general printer error — most often a jam or something blocking the paper path or the carriage, even when no paper is visible.',
    fixes: [
      'Turn the printer off and back on.',
      'Open the scanner unit and remove any jammed or torn paper, packing material or debris from the paper path and around the carriage.',
      'Check the paper feed path and the pickup roller for debris; clean the roller if it is dirty.',
      'If there is no jam and the error stays or comes back, contact Epson support.',
    ],
  },
  {
    id: 'epson-panel.E-02', family: 'epson-panel', code: 'E-02', aliases: ['E02'], severity: 'error', source: EPSON,
    title: 'Scanner error (E-02)',
    cause: 'The scanner unit failed to initialise — its lamp or carriage did not move.',
    fixes: [
      'Turn the product off, wait a moment, and turn it on again.',
      'Make sure the scanner unit (the whole top lid) is fully closed and latched.',
      'If the error returns, the scanner needs service.',
    ],
  },
  {
    id: 'epson-panel.E-10', family: 'epson-panel', code: 'E-10', aliases: ['E10', '0x10', '10'], severity: 'error', source: COMMUNITY,
    title: 'Ink pad at the end of its service life (E-10)',
    cause: 'The waste ink pad counter reached its limit. The printer stops so ink cannot overflow the pads.',
    fixes: PAD_FIXES, tools: PAD_TOOLS,
  },
  {
    id: 'epson-panel.E-11', family: 'epson-panel', code: 'E-11', aliases: ['E11', '0x11', '11'], severity: 'error', source: EPSON,
    title: 'Ink pad / maintenance box needs replacing (E-11)',
    cause: 'The ink pad (or maintenance box) is at the end of its service life and the printer refuses to print until it is serviced.',
    fixes: PAD_FIXES, tools: PAD_TOOLS,
  },
  {
    id: 'epson-panel.E-12', family: 'epson-panel', code: 'E-12', aliases: ['E12'], severity: 'error', source: EPSON,
    title: 'Borderless ink pad needs replacing (E-12)',
    cause: 'The small pad that catches surplus ink from borderless printing is full. Borderless printing stops; bordered printing still works.',
    fixes: [
      'Switch to a page setup with margins (non-borderless) to keep working.',
      'Contact Epson or a service partner to replace the borderless pad.',
      'The built-in waste counter read shows the borderless counter level.',
    ],
    tools: ['read-waste'],
  },
  {
    id: 'epson-panel.W-01', family: 'epson-panel', code: 'W-01', aliases: ['W01'], severity: 'error', source: EPSON,
    title: 'Paper jam (W-01)',
    cause: 'Paper is jammed in the feed path, the output tray or the scanner unit.',
    fixes: [
      'Pull the jammed paper out slowly — check the rear feeder, the output tray and under the scanner unit.',
      'Remove any torn pieces left behind.',
      'Press the button shown on the LCD to clear the message; restart the printer if it stays.',
      'Fan the paper and do not overfill the tray to prevent re-jams.',
    ],
  },
  {
    id: 'epson-panel.W-11', family: 'epson-panel', code: 'W-11', aliases: ['W11'], severity: 'warning', source: EPSON,
    title: 'Ink pad nearing the end of its service life (W-11)',
    cause: 'The waste ink pad counter is close to its limit. Printing still works, but a service is due soon.',
    fixes: [
      'You can keep printing by pressing the start button.',
      'Order the maintenance box or book a pad service now, before it becomes E-11.',
      'Read the waste counters to see how close they are, and plan the reset for right after the pads are serviced.',
    ],
    tools: ['read-waste'],
  },
  {
    id: 'epson-panel.W-14', family: 'epson-panel', code: 'W-14', aliases: ['W14'], severity: 'warning', source: EPSON,
    title: 'Borderless ink pad nearing the end of its life (W-14)',
    cause: 'The borderless printing ink pad is close to its limit.',
    fixes: [
      'You can keep printing — press the start button to continue.',
      'Plan a service before it becomes E-12.',
      'Borderless printing wears this pad; printing with margins does not.',
    ],
  },
  {
    id: 'epson-panel.recovery', family: 'epson-panel', code: 'Recovery mode', severity: 'error', source: EPSON,
    title: 'Recovery mode (firmware update failed)',
    cause: 'A firmware update did not complete and the printer waits in recovery mode.',
    fixes: [
      'Connect the printer with a USB cable and retry the firmware update from the Epson updater.',
      'If the printer stays in recovery mode, contact Epson support.',
    ],
  },
  {
    id: 'epson-panel.I-22', family: 'epson-panel', code: 'I-22', aliases: ['I22'], severity: 'info', source: EPSON,
    title: 'Wi-Fi setup: press the WPS button (I-22)',
    cause: 'The printer waits for the router WPS push-button connection.',
    fixes: ['Press the WPS button on the router or access point within two minutes.'],
  },
  {
    id: 'epson-panel.I-23', family: 'epson-panel', code: 'I-23', aliases: ['I23'], severity: 'info', source: EPSON,
    title: 'Wi-Fi setup: enter the PIN (I-23)',
    cause: 'The printer shows a WPS PIN that must be entered on the router or computer.',
    fixes: ['Enter the PIN shown on the LCD into the router settings within two minutes; the PIN changes after a timeout.'],
  },
  {
    id: 'epson-panel.I-31', family: 'epson-panel', code: 'I-31', aliases: ['I31'], severity: 'info', source: EPSON,
    title: 'Wi-Fi setup: run the installer (I-31)',
    cause: 'The printer waits to be configured by the Epson network installer.',
    fixes: ['Run the Epson installer on the computer and follow its steps to connect the printer to Wi-Fi.'],
  },

  /* ---------------- Epson hex codes (WorkForce-style) ------------------ */
  {
    id: 'epson-panel.0x97', family: 'epson-panel', code: '0x97', aliases: ['97'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x97 (hardware fault)',
    cause: 'Epson service documentation ties 0x97 to the print head driver circuit: the main board and the print head cannot talk. It is not a counter or consumable error.',
    fixes: [
      'Turn the printer off, unplug it and wait several minutes, then power it on.',
      'Open the scanner unit and make sure nothing blocks the carriage; reseat the ink cartridges.',
      'If the error returns, the print head or the main board needs a technician. A waste-ink reset does not help here.',
    ],
  },
  {
    id: 'epson-panel.0x69', family: 'epson-panel', code: '0x69', aliases: ['69'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x69 (carriage jam)',
    cause: 'The carriage is obstructed or the encoder strip is dirty — often after a paper jam or with a cartridge cover that is not latched.',
    fixes: [
      'Power off and unplug; open the scanner unit and clear any obstruction or jammed paper from the carriage path.',
      'Close the cartridge cover firmly.',
      'Wipe the clear encoder strip behind the carriage rail with a lint-free cloth.',
      'If the error stays, the carriage mechanism needs service.',
    ],
  },
  {
    id: 'epson-panel.0xEA', family: 'epson-panel', code: '0xEA', aliases: ['EA'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0xEA (carriage cannot move)',
    cause: 'The print head carriage cannot move: packing tape, a paper strip or a misaligned CR encoder strip blocks it.',
    fixes: CARRIAGE_FIXES,
  },
  carriageFamily('E1', 'Printer error 0xE1 (carriage / ink system mechanism)'),
  carriageFamily('E3', 'Printer error 0xE3 (carriage / ink system mechanism)'),
  carriageFamily('E5', 'Printer error 0xE5 (carriage / ink system mechanism)'),
  carriageFamily('E8', 'Printer error 0xE8 (carriage / ink system mechanism)'),
  carriageFamily('E9', 'Printer error 0xE9 (carriage / ink system mechanism)'),
  {
    id: 'epson-panel.0x40', family: 'epson-panel', code: '0x40', aliases: ['40'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x40 (print head temperature)',
    cause: 'An abnormal print head temperature or a print head failure was detected by the head thermistor.',
    fixes: [
      'Let the printer cool down for 30 minutes if it has been printing continuously.',
      'Turn it off, unplug it for a few minutes, and turn it on again.',
      'If the error returns, the print head needs service.',
    ],
  },
  {
    id: 'epson-panel.0x50', family: 'epson-panel', code: '0x50', aliases: ['50'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x50 (carriage cannot return home)',
    cause: 'The carriage cannot move back to its resting position — usually something blocking the path or the capping station.',
    fixes: CARRIAGE_FIXES,
  },
  {
    id: 'epson-panel.0x52', family: 'epson-panel', code: '0x52', aliases: ['52'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x52 (carriage lock / capping station)',
    cause: 'The carriage cannot move or lock into its home position; often the capping station or purge unit is stuck.',
    fixes: CARRIAGE_FIXES,
  },
  {
    id: 'epson-panel.0x9A', family: 'epson-panel', code: '0x9A', aliases: ['9A'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x9A (carriage position unknown)',
    cause: 'The printer cannot tell where the carriage is: a jam, a dirty encoder strip, a loose carriage ribbon cable — or a blown main-board fuse after a print head replacement.',
    fixes: [
      'Clear any obstruction from the carriage path.',
      'Clean the encoder strip and reseat the carriage ribbon cable.',
      'Turn the printer off and on again.',
      'If the error stays after a print head swap, have the main board checked.',
    ],
  },
  {
    id: 'epson-panel.0x9B', family: 'epson-panel', code: '0x9B', aliases: ['9B'], severity: 'error', source: COMMUNITY,
    title: 'Printer error 0x9B (print head driver fault)',
    cause: 'Service documentation lists 0x9B as a print head failure or an abnormal head-driver transistor on the main board.',
    fixes: [
      'Turn the printer off, unplug it for several minutes, and turn it on again.',
      'Reseat the ink cartridges and make sure the carriage moves freely.',
      'If the error returns, the print head or the main board needs service.',
    ],
  },

  /* ---------------- Epson six-digit codes (larger screens) ------------- */
  {
    id: 'epson-panel.000025', family: 'epson-panel', code: '000025', aliases: ['25'], severity: 'error', source: COMMUNITY,
    title: 'Error 000025 (print head cannot move)',
    cause: 'The print head cannot move freely — an obstruction or a carriage mechanism fault.',
    fixes: CARRIAGE_FIXES,
  },
  {
    id: 'epson-panel.000031', family: 'epson-panel', code: '000031', aliases: ['31'], severity: 'error', source: COMMUNITY,
    title: 'Error 000031 (carriage overload / false paper jam)',
    cause: 'The carriage is under too much load, often with no paper visible; a dirty encoder strip is a frequent cause.',
    fixes: CARRIAGE_FIXES,
  },
  {
    id: 'epson-panel.000041', family: 'epson-panel', code: '000041', aliases: ['41'], severity: 'error', source: COMMUNITY,
    title: 'Error 000041 (carriage or paper feed motor stopped)',
    cause: 'The carriage or the paper feed motor stopped unexpectedly — scraps, a loose cartridge or packing material are usual suspects.',
    fixes: [
      'Unplug the printer; open the scanner unit and remove scraps, loose cartridges and packing material.',
      'Reseat the cartridges, especially right after an ink change.',
      'Check the paper path and the rear feeder. Never force the print head by hand.',
      'If the error recurs, the motor or its sensor needs service.',
    ],
  },
  {
    id: 'epson-panel.034004', family: 'epson-panel', code: '034004', aliases: ['34004'], severity: 'error', source: COMMUNITY,
    title: 'Error 034004 (paper jam / carriage blocked)',
    cause: 'A paper jam is reported even with no paper visible — something blocks the print head carriage.',
    fixes: CARRIAGE_FIXES,
  },

  /* ---------------- Epson light patterns (models without a display) ---- */
  {
    id: 'epson-lights.pad', family: 'epson-lights', code: 'Paper + ink lights flashing',
    aliases: ['lights flashing together', 'lights flashing alternately', 'both lights flashing', 'paper ink light', 'alternately', '交替闪', '红灯'],
    severity: 'error', source: EPSON,
    title: 'Ink pad at or near the end of its service life (lights)',
    cause: 'On models without a display, the paper light and the ink light flashing together mean the ink pad (maintenance box) is nearing or has reached the end of its service life.',
    fixes: PAD_FIXES, tools: PAD_TOOLS,
  },
  {
    id: 'epson-lights.paper', family: 'epson-lights', code: 'Paper light flashing', aliases: ['paper light', 'paper lamp', '纸灯'], severity: 'error', source: EPSON,
    title: 'Paper jam or no paper (paper light flashing)',
    cause: 'The paper light flashes when paper is jammed or missing.',
    fixes: [
      'Remove the jammed paper and any torn pieces, or load paper.',
      'Press the black-and-white or colour copy button to clear the message.',
      'Restart the printer if the light keeps flashing.',
    ],
  },
  {
    id: 'epson-lights.ink', family: 'epson-lights', code: 'Ink light flashing', aliases: ['ink light', 'ink lamp', 'ink light on', '墨灯'], severity: 'warning', source: EPSON,
    title: 'Ink low or cartridge not seated (ink light flashing)',
    cause: 'A flashing ink light means an ink cartridge is nearly empty or not seated correctly.',
    fixes: [
      'Check the ink levels with the status tool and refill or replace the low tank / cartridge.',
      'Reinstall the cartridge firmly until it clicks.',
      'On cartridge models, prepare a new cartridge; a steady ink light means the cartridge is empty or not recognised.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'epson-lights.all', family: 'epson-lights', code: 'All lights flashing', aliases: ['all lights', 'every light flashing', '全闪'], severity: 'error', source: COMMUNITY,
    title: 'Printer error (all lights flashing)',
    cause: 'A general printer error on models without a display: a jam, an obstruction, or — when it survives a power cycle — the ink pad counter.',
    fixes: [
      'Turn the printer off, unplug it for a few minutes, and turn it on again.',
      'Clear any jam or obstruction from the paper path and the carriage.',
      'Read the waste counters with this tool; if a pad counter is at its limit, follow the ink pad steps.',
    ],
    tools: ['read-waste'],
  },

  /* ---------------- Epson ST2 status block (live query) ---------------- */
  {
    id: 'epson-st2.fatal', family: 'epson-st2', code: 'ST2 0x00', severity: 'error', source: COMMUNITY,
    title: 'Printer reports a fatal error',
    cause: 'The status block carries a fatal error without further detail — usually a hardware or mechanism fault.',
    fixes: [
      'Turn the printer off, unplug it for a few minutes, and turn it on again.',
      'Check the printer panel for a code and look it up in the search box above.',
      'If the error stays, the printer needs service.',
    ],
  },
  {
    id: 'epson-st2.cover-open', family: 'epson-st2', code: 'ST2 0x02', severity: 'error', source: COMMUNITY,
    title: 'Cover open',
    cause: 'The scanner unit or a cover is open, so printing cannot start.',
    fixes: ['Close the scanner unit and every cover firmly.'],
  },
  {
    id: 'epson-st2.paper-jam', family: 'epson-st2', code: 'ST2 0x04', severity: 'error', source: COMMUNITY,
    title: 'Paper jam',
    cause: 'Paper is jammed in the feed path or under the scanner unit.',
    fixes: [
      'Pull the jammed paper out slowly — check the rear feeder, the output tray and under the scanner unit.',
      'Remove any torn pieces left behind.',
      'Restart the printer if the error stays.',
    ],
  },
  {
    id: 'epson-st2.ink-out', family: 'epson-st2', code: 'ST2 0x05', severity: 'error', source: COMMUNITY,
    title: 'Ink out',
    cause: 'A tank or cartridge is empty — the ink table shows which one at 0%.',
    fixes: [
      'Refill or replace the tank / cartridge shown empty in the ink table.',
      'On EcoTank models, refill the tank and let the printer charge ink (it may run an ink charging cycle).',
      'Run a nozzle check afterwards to confirm the head prints cleanly.',
    ],
    tools: ['refresh', 'nozzle-check'],
  },
  {
    id: 'epson-st2.paper-out', family: 'epson-st2', code: 'ST2 0x06', severity: 'error', source: COMMUNITY,
    title: 'Out of paper',
    cause: 'The selected paper source is empty.',
    fixes: ['Load paper of the size and type selected in the print dialog, then refresh.'],
  },
  {
    id: 'epson-st2.paper-mismatch', family: 'epson-st2', code: 'ST2 0x0c', severity: 'error', source: COMMUNITY,
    title: 'Paper size, type or path mismatch',
    cause: 'The loaded paper does not match the size or type selected in the driver, or the selected path cannot take it.',
    fixes: [
      'Match the print dialog paper size and type to the paper in the tray.',
      'For borderless printing use photo paper and a supported size.',
      'Check the paper source (rear tray / front cassette / rear feed) in the print dialog.',
    ],
  },
  {
    id: 'epson-st2.waste-overflow', family: 'epson-st2', code: 'ST2 0x10', severity: 'error', source: COMMUNITY,
    title: 'Waste ink pad counter overflow',
    cause: 'The waste ink pad counter reached its limit. The printer stops so ink cannot overflow the pads.',
    fixes: PAD_FIXES, tools: PAD_TOOLS,
  },
  {
    id: 'epson-st2.cartridge-cover', family: 'epson-st2', code: 'ST2 0x1a', severity: 'error', source: COMMUNITY,
    title: 'Ink cartridge cover open',
    cause: 'The ink cartridge cover is not closed, so the cartridges cannot be read.',
    fixes: ['Press the cartridge cover down until it clicks shut.'],
  },
  {
    id: 'epson-st2.box-missing', family: 'epson-st2', code: 'ST2 0x22', severity: 'error', source: COMMUNITY,
    title: 'Maintenance box missing',
    cause: 'No maintenance box is inserted (or it is not seated), so the printer will not print.',
    fixes: ['Insert a maintenance box firmly until it clicks.'],
  },
  {
    id: 'epson-st2.maintenance-request', family: 'epson-st2', code: 'ST2 0x41', severity: 'error', source: COMMUNITY,
    title: 'Maintenance requested',
    cause: 'The printer asks for a service — a consumable counter (pads, maintenance box) reached its maintenance level.',
    fixes: [
      'Read the waste counters and the maintenance box state with the built-in tools.',
      'Service what is due (replace the maintenance box or the pads), then reset the counter.',
    ],
    tools: ['read-waste'],
  },
  {
    id: 'epson-st2.printing-disabled', family: 'epson-st2', code: 'ST2 0x47', severity: 'error', source: COMMUNITY,
    title: 'Printing disabled',
    cause: 'Printing was switched off on the printer itself (Epson utility or panel setting) or by the driver.',
    fixes: [
      'Open the Epson printer utility and re-enable printing (untick Pause Printing).',
      'Check the driver status monitor settings and refresh.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'epson-st2.box-near-end', family: 'epson-st2', code: 'ST2 0x4a', severity: 'warning', source: COMMUNITY,
    title: 'Maintenance box near its end',
    cause: 'The maintenance box is close to full; printing continues for now.',
    fixes: ['Prepare a new maintenance box and replace it before the printer stops.'],
    tools: ['read-waste'],
  },
  {
    id: 'epson-st2.driver-mismatch', family: 'epson-st2', code: 'ST2 0x4b', severity: 'error', source: COMMUNITY,
    title: 'Driver does not match the printer',
    cause: 'The installed driver does not match the printer model or region.',
    fixes: ['Reinstall the driver for the exact model from the Epson support site, then refresh.'],
  },
  {
    id: 'epson-st2.box-full', family: 'epson-st2', code: 'ST2 box full', severity: 'error', source: COMMUNITY,
    title: 'Maintenance box is full',
    cause: 'The maintenance box is full and must be replaced before printing continues.',
    fixes: [
      'Replace the maintenance box with a new one (internal-pad models need a service instead).',
      'After replacing, reset the counter with the built-in reset tools.',
    ],
    tools: ['read-waste', 'factory-reset'],
  },
  {
    id: 'epson-st2.ink-low', family: 'epson-st2', code: 'Ink low', severity: 'warning', source: COMMUNITY,
    title: 'Ink low',
    cause: 'The status block flags a tank as low; the ink table shows which one.',
    fixes: [
      'Refill the tank shown low in the ink table (EcoTank) or prepare a new cartridge.',
      'Printing can continue, but plan the refill before the tank runs dry.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'epson-st2.black-only', family: 'epson-st2', code: 'ST2 0x44', severity: 'info', source: COMMUNITY,
    title: 'Printing in black-and-white only',
    cause: 'A colour ink is empty or the driver is set to black-only printing.',
    fixes: ['Refill or replace the empty colour tank, or check the driver colour setting.'],
    tools: ['refresh'],
  },
  {
    id: 'epson-st2.cleaning-disabled', family: 'epson-st2', code: 'ST2 0x51–0x54', severity: 'info', source: COMMUNITY,
    title: 'Head cleaning is disabled for a cartridge',
    cause: 'The cartridge in this slot is empty or not recognised, so cleaning cannot run.',
    fixes: ['Replace or reseat the cartridge in the slot shown, then run a head cleaning.'],
    tools: ['head-clean'],
  },

  /* ---------------- Windows spooler flags (any printer) ---------------- */
  {
    id: 'spooler.paused', family: 'spooler', code: 'Paused', severity: 'error', source: MICROSOFT,
    title: 'Print queue is paused',
    cause: 'Printing is paused in Windows, so every job waits in the queue.',
    fixes: [
      'Resume the queue with the button below.',
      'Or open the print queue window (Printers & scanners → the printer → Open print queue) and untick Printer → Pause Printing.',
      'Check that individual jobs are not paused too.',
    ],
    tools: ['resume-queue'],
  },
  {
    id: 'spooler.error', family: 'spooler', code: 'Error', severity: 'error', source: MICROSOFT,
    title: 'Windows reports a printer error',
    cause: 'The driver reported a generic error. A jam, cover or ink error usually shows on the printer panel itself.',
    fixes: [
      'Look at the printer panel for a code and look it up in the search box above.',
      'Turn the printer off and on again, then refresh.',
      'Run the print self-test on the Print debug tab.',
    ],
    tools: ['refresh', 'print-debug'],
  },
  {
    id: 'spooler.paper-jam', family: 'spooler', code: 'Paper jam', severity: 'error', source: MICROSOFT,
    title: 'Paper jam (reported by Windows)',
    cause: 'The printer signalled a paper jam to Windows.',
    fixes: [
      'Clear the jam along the paper path and remove any torn pieces.',
      'Open and close the cover so the jam sensor resets.',
      'Cancel jobs left in error, then refresh.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'spooler.paper-out', family: 'spooler', code: 'Paper out', severity: 'error', source: MICROSOFT,
    title: 'Out of paper (reported by Windows)',
    cause: 'The printer signalled an empty tray or a paper problem.',
    fixes: [
      'Load paper and check it matches the size and type selected in the print dialog.',
      'Adjust the paper guides so the stack feeds.',
      'Refresh the status once the printer picks up the paper.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'spooler.manual-feed', family: 'spooler', code: 'Manual feed', severity: 'info', source: MICROSOFT,
    title: 'Manual feed requested',
    cause: 'The printer waits for a sheet in the manual feed slot.',
    fixes: ['Feed the sheet into the manual slot, or switch the paper source to a tray in the print dialog.'],
  },
  {
    id: 'spooler.offline', family: 'spooler', code: 'Offline', severity: 'error', source: MICROSOFT,
    title: 'Printer offline (Windows)',
    cause: 'Windows marks the queue offline: the printer may be off or asleep, the USB or network link may be down, or the queue was switched offline by hand.',
    fixes: [
      'Check that the printer is on and the USB cable or Wi-Fi link is up; print a network status sheet on network models.',
      'If “Use Printer Offline” is ticked in the queue window (Printer menu), untick it — the button below does this.',
      'Restart the Print Spooler service (services.msc → Spooler) if the option is greyed out.',
    ],
    tools: ['resume-queue', 'refresh'],
  },
  {
    id: 'spooler.work-offline', family: 'spooler', code: 'Use Printer Offline', severity: 'error', source: MICROSOFT,
    title: '“Use Printer Offline” is ticked',
    cause: 'The queue was set offline by hand in Windows, so jobs pile up without ever reaching the printer.',
    fixes: [
      'Take the queue back online with the button below.',
      'Or open the queue window and untick Printer → Use Printer Offline.',
      'If the option is greyed out, restart the Print Spooler service and try again.',
    ],
    tools: ['resume-queue'],
  },
  {
    id: 'spooler.output-bin-full', family: 'spooler', code: 'Output bin full', severity: 'error', source: MICROSOFT,
    title: 'Output tray (bin) is full',
    cause: 'The output tray is full and printing stops until it is emptied.',
    fixes: ['Remove the printed sheets from the output tray.'],
  },
  {
    id: 'spooler.not-available', family: 'spooler', code: 'Not available', severity: 'error', source: MICROSOFT,
    title: 'Printer not available',
    cause: 'Windows could not open the printer: its driver or port is broken or the connection was lost.',
    fixes: [
      'Check the port in Printer properties → Ports (correct USB, IP or host name).',
      'Remove and reinstall the printer driver.',
      'For network printers, confirm the IP address has not changed.',
    ],
  },
  {
    id: 'spooler.user-intervention', family: 'spooler', code: 'Needs attention', severity: 'error', source: MICROSOFT,
    title: 'Printer needs attention',
    cause: 'The printer needs something from the operator — a jam cleared, a cover closed, ink or toner replaced.',
    fixes: [
      'Check the printer panel for a code and look it up in the search box above.',
      'Clear the condition and refresh the status.',
    ],
    tools: ['refresh'],
  },
  {
    id: 'spooler.out-of-memory', family: 'spooler', code: 'Out of memory', severity: 'error', source: MICROSOFT,
    title: 'Printer out of memory',
    cause: 'The page was too complex for the printer memory (older laser and PCL printers).',
    fixes: [
      'Lower the print quality or print as an image / raster.',
      'Simplify the page (fewer fonts and effects) or add printer memory.',
    ],
  },
  {
    id: 'spooler.door-open', family: 'spooler', code: 'Cover open', severity: 'error', source: MICROSOFT,
    title: 'Cover or door open',
    cause: 'A cover or door on the printer is open.',
    fixes: ['Close every cover and paper tray firmly, then refresh.'],
    tools: ['refresh'],
  },
  {
    id: 'spooler.server-offline', family: 'spooler', code: 'Print server offline', severity: 'error', source: MICROSOFT,
    title: 'Print server is offline',
    cause: 'A shared printer is hosted on a computer or server that is not reachable.',
    fixes: [
      'Turn on the computer or server that shares the printer and check the network.',
      'For a USB printer shared from another PC, reconnect it locally if the server stays down.',
    ],
  },
  {
    id: 'spooler.driver-update', family: 'spooler', code: 'Driver update needed', severity: 'warning', source: MICROSOFT,
    title: 'Printer driver update needed',
    cause: 'Windows flags the driver as outdated.',
    fixes: ['Update the printer driver from the manufacturer support page or Windows Update.'],
  },
  {
    id: 'spooler.toner-low', family: 'spooler', code: 'Toner low', severity: 'warning', source: MICROSOFT,
    title: 'Toner low',
    cause: 'A toner cartridge is nearly empty (laser printers).',
    fixes: ['Prepare a new toner cartridge; shake the current one gently to squeeze out a few more pages.'],
  },
  {
    id: 'spooler.no-toner', family: 'spooler', code: 'No toner', severity: 'error', source: MICROSOFT,
    title: 'No toner',
    cause: 'A toner cartridge is empty or missing.',
    fixes: ['Replace or reseat the toner cartridge.'],
  },
  {
    id: 'spooler.page-punt', family: 'spooler', code: 'Page punt', severity: 'info', source: MICROSOFT,
    title: 'Page could not be printed (page punt)',
    cause: 'The printer could not render a page — usually a font or memory limit.',
    fixes: ['Print as an image (raster) or simplify the page.'],
  },
  {
    id: 'spooler.power-save', family: 'spooler', code: 'Power save', severity: 'info', source: MICROSOFT,
    title: 'Power save mode',
    cause: 'The printer is in power save mode and wakes on the next job.',
    fixes: ['No action needed — the first page may take a little longer.'],
  },
  {
    id: 'spooler.printing', family: 'spooler', code: 'Printing', severity: 'info', source: MICROSOFT,
    title: 'Printing',
    cause: 'Windows is sending a job to the printer.',
    fixes: ['No action needed.'],
  },
  {
    id: 'spooler.warming-up', family: 'spooler', code: 'Warming up', severity: 'info', source: MICROSOFT,
    title: 'Initialising / warming up',
    cause: 'The printer is starting up or warming up.',
    fixes: ['Wait a moment, then refresh.'],
  },
  {
    id: 'spooler.pending-deletion', family: 'spooler', code: 'Deleting', severity: 'info', source: MICROSOFT,
    title: 'Queue is being deleted',
    cause: 'Windows is removing the printer queue.',
    fixes: ['Wait for the removal to finish.'],
  },
  {
    id: 'spooler.bidi-off', family: 'spooler', code: 'Bidirectional support off', severity: 'info', source: MICROSOFT,
    title: 'Bidirectional support is off',
    cause: 'Without bidirectional support the printer cannot answer status and ink queries over USB.',
    fixes: ['Enable it in Printer properties → Ports → “Enable bidirectional support”.'],
    tools: ['print-debug'],
  },

  /* ---------------- Windows queue jobs --------------------------------- */
  {
    id: 'spooler-job.error', family: 'spooler-job', code: 'Job error', severity: 'error', source: MICROSOFT,
    title: 'A job in the queue is in error',
    cause: 'The printer or driver rejected a job; it blocks the jobs behind it.',
    fixes: ['Cancel the job in error (Clear queue below), then send the print again.'],
    tools: ['clear-queue'],
  },
  {
    id: 'spooler-job.offline', family: 'spooler-job', code: 'Job waiting: offline', severity: 'error', source: MICROSOFT,
    title: 'Jobs waiting: printer offline',
    cause: 'Jobs are queued but the printer is offline.',
    fixes: ['Bring the printer back online (see the offline entry), or clear the queue.'],
    tools: ['clear-queue', 'resume-queue'],
  },
  {
    id: 'spooler-job.paperout', family: 'spooler-job', code: 'Job waiting: no paper', severity: 'error', source: MICROSOFT,
    title: 'Jobs waiting: out of paper',
    cause: 'Jobs are queued but the printer is out of paper.',
    fixes: ['Load paper, or clear the queue if the jobs are no longer wanted.'],
    tools: ['clear-queue'],
  },
  {
    id: 'spooler-job.blocked', family: 'spooler-job', code: 'Job blocked', severity: 'error', source: MICROSOFT,
    title: 'A job is blocked by the queue',
    cause: 'The queue is paused or offline, so the job cannot proceed.',
    fixes: ['Resume the queue and take it online, or clear the queue.'],
    tools: ['clear-queue', 'resume-queue'],
  },
  {
    id: 'spooler-job.user-intervention', family: 'spooler-job', code: 'Job needs attention', severity: 'error', source: MICROSOFT,
    title: 'A job needs attention on the printer',
    cause: 'The printer stopped on this job and waits for the operator.',
    fixes: ['Check the printer panel for a code and look it up above; cancel the job if it is stuck.'],
    tools: ['clear-queue'],
  },
  {
    id: 'spooler-job.stuck', family: 'spooler-job', code: 'Stuck job', severity: 'warning', source: MICROSOFT,
    title: 'A job has been waiting for a long time',
    cause: 'A job sat in the queue without printing — typically after the printer went offline mid-job.',
    fixes: ['Cancel the stuck job, or clear the whole queue, then resend the print.'],
    tools: ['clear-queue'],
  },

  /* ---------------- Windows spooler itself ----------------------------- */
  {
    id: 'windows-print.spooler-stopped', family: 'windows-print', code: '1722', aliases: ['error 1722', 'RPC server unavailable'], severity: 'error', source: MICROSOFT,
    title: 'Print Spooler service is not running (1722)',
    cause: 'The Windows Print Spooler service is stopped, so no queue can be opened.',
    fixes: [
      'Open services.msc, find Print Spooler, and start it (set startup type to Automatic).',
      'If it stops again, clear stuck files in C:\\Windows\\System32\\spool\\PRINTERS and restart the service.',
    ],
  },
  {
    id: 'windows-print.access-denied', family: 'windows-print', code: '5', aliases: ['error 5', 'access denied'], severity: 'error', source: MICROSOFT,
    title: 'Access denied (5)',
    cause: 'Windows refused access to the queue.',
    fixes: ['Run Anchorworks as administrator, or check the printer sharing permissions.'],
  },
  {
    id: 'windows-print.invalid-name', family: 'windows-print', code: '1801', aliases: ['error 1801', 'invalid printer name'], severity: 'error', source: MICROSOFT,
    title: 'Printer name is invalid (1801)',
    cause: 'The queue was removed or renamed since it was listed.',
    fixes: ['Refresh the printer list and pick the queue again.'],
    tools: ['refresh'],
  },
  {
    id: 'windows-print.not-found', family: 'windows-print', code: '3012', aliases: ['error 3012', 'printer not found'], severity: 'error', source: MICROSOFT,
    title: 'Printer not found (3012)',
    cause: 'The queue no longer exists or its connection was dropped.',
    fixes: ['Refresh the printer list; reinstall the printer if it is gone.'],
    tools: ['refresh'],
  },
  {
    id: 'windows-print.none', family: 'windows-print', code: 'No printers', severity: 'error', source: MICROSOFT,
    title: 'Windows lists no printers',
    cause: 'No print queue is installed, or the spooler service is stopped.',
    fixes: ['Install the printer driver, or start the Print Spooler service.'],
  },

  ...KM_CODES,
  KM_TROUBLE_ENTRY,
  ...MIB_CODES,

  /* ---------------- Anchorworks-side conditions ------------------------ */
  {
    id: 'app.web-shell', family: 'app', code: 'Desktop app needed', severity: 'info', source: APP,
    title: 'Printer queries need the Windows desktop app',
    cause: 'The browser and Electron builds cannot open print queues or send raw commands to the printer. Status, error lookup and the print self-test still work; the virtual printer demonstrates the rest.',
    fixes: ['Open the file in the Anchorworks desktop (Tauri) build for live ink levels and reset tools.'],
    tools: ['print-debug'],
  },
  {
    id: 'app.no-reply', family: 'app', code: 'No reply', severity: 'warning', source: APP,
    title: 'The printer did not answer the status query',
    cause: 'Many models only answer over the 1284.4 handshake, some never expose ST2, network printers may have SNMP switched off — and a printer in a hard error state answers nothing at all.',
    fixes: [
      'Check the printer panel for an error code and look it up in the search box above.',
      'Leave the transport on Auto: it tries the network (SNMP, then IPP), the 1284.4 handshake and the simple transport in turn.',
      'For a network printer, check the address shown next to the transport and correct it if the printer moved.',
      'Run the print self-test on the Print debug tab to check the raw channel.',
    ],
    tools: ['print-debug', 'refresh'],
  },
  {
    id: 'app.non-epson', family: 'app', code: 'Epson only', severity: 'info', source: APP,
    title: 'Ink and reset tools support Epson printers',
    cause: 'The selected queue is not an Epson and did not answer on the network. Windows status and queue diagnostics work for any printer; tray, toner and alert readings need the printer on the network (SNMP or IPP); protocol-level ink levels and resets need an Epson.',
    fixes: ['For a network printer, check that it is on and that the address next to the transport is right; a USB-only printer shows its trays through the Windows driver only.', 'Pick an Epson queue, or use the Epson maintenance dialog for a driver-renamed Epson.'],
    tools: ['raw-workbench'],
  },
];

/* ------------------------------------------------------------------ *
 * Lookups
 */

const byId = new Map(ERROR_CODES.map(e => [e.id, e]));

export function errorCodeById(id: string): ErrorCodeEntry | null {
  return byId.get(id) ?? null;
}

/**
 * Canonical form of what an operator typed or what a device reported:
 *  - `0x` hex → unpadded upper-case hex with the prefix (`0x97`, `0X97`,
 *    `97`, `x 97`, `E1`)
 *  - Epson E/W/I codes → letter + dash + two digits (`E-01`, `e01`, `W11`,
 *    `E 10`). A bare letter + ONE digit (`E1`) is read as hex 0xE1, because
 *    Epson prints its EcoTank codes with the leading zero.
 *  - six-digit codes stay as typed (`000031`, `034004`)
 * Anything else returns null and the lookup falls back to free-text search.
 */
export function normalizeCode(input: string): string | null {
  let s = input.toUpperCase()
    .replace(/ERROR|ERR|CODE|EPSON|WINDOWS|TROUBLE|错误码|错误|显示|故障/g, ' ')
    .replace(/[\s:：#_-]+/g, ' ')
    .trim();
  const ewi = s.match(/^([EWI])\s*(-\s*)?(\d{2})$/);
  if (ewi) return `${ewi[1]}-${ewi[3]}`;
  s = s.replace(/\s+/g, '');
  // Konica Minolta trouble codes: C plus four characters, dash or not (C-0202, C2551, C2A11, CA051).
  const km = s.match(/^C-?([0-9A-F]{4})$/);
  if (km) return `C-${km[1]}`;
  const hex = s.match(/^(?:0?X)?([0-9A-F]{1,2})$/);
  if (hex) return `0x${hex[1]}`;
  // Windows error numbers (1722) and Epson six-digit codes (000031) stay as typed.
  if (/^\d{4,6}$/.test(s)) return s;
  return null;
}

/** Code → entry index built once from codes and aliases (first entry wins). */
const byCode: Record<string, ErrorCodeEntry> = {};
for (const entry of ERROR_CODES) {
  for (const form of [entry.code, ...(entry.aliases ?? [])]) {
    const key = normalizeCode(form);
    if (key && !(key in byCode)) byCode[key] = entry;
  }
}

/** Free-text match against titles, codes, causes and aliases (every word must hit). */
function matchesText(entry: ErrorCodeEntry, query: string): boolean {
  const q = query.toLowerCase().trim();
  if (!q) return false;
  const hay = [entry.title, entry.code, entry.cause, ...(entry.aliases ?? [])].join(' ').toLowerCase();
  return q.split(/\s+/).every(word => hay.includes(word));
}

export interface ErrorCodeLookup {
  entry: ErrorCodeEntry | null;
  /** Entries whose text matches the query — shown when there is no exact code. */
  suggestions: ErrorCodeEntry[];
}

/** Resolve a typed code or description. */
export function lookupErrorCode(input: string): ErrorCodeLookup {
  const key = normalizeCode(input);
  let exact = key ? byCode[key] ?? null : null;
  const text = input.trim();
  // A well-formed trouble code the list does not carry still gets the
  // generic procedure, shown under the code that was typed.
  if (!exact && key && /^C-[0-9A-F]{4}$/.test(key)) exact = { ...byId.get('km-panel.generic')!, code: key };
  const suggestions = exact || !text ? [] : ERROR_CODES.filter(e => matchesText(e, text)).slice(0, 8);
  return { entry: exact, suggestions };
}

/* ------------------------------------------------------------------ *
 * Live diagnosis
 */

/** ST2 error ID → entry (epson_print_conf ST2 field table). */
const ST2_ERRORS: Record<number, string> = {
  0x00: 'epson-st2.fatal', 0x02: 'epson-st2.cover-open', 0x04: 'epson-st2.paper-jam',
  0x05: 'epson-st2.ink-out', 0x06: 'epson-st2.paper-out', 0x0c: 'epson-st2.paper-mismatch',
  0x10: 'epson-st2.waste-overflow', 0x1a: 'epson-st2.cartridge-cover', 0x22: 'epson-st2.box-missing',
  0x41: 'epson-st2.maintenance-request', 0x47: 'epson-st2.printing-disabled',
  0x4a: 'epson-st2.box-near-end', 0x4b: 'epson-st2.driver-mismatch',
};

export interface SpoolerJobLike {
  id: number;
  document: string;
  status: number;
  pagesPrinted: number;
  totalPages: number;
  submittedMs: number;
}

export interface DiagnoseInput {
  st2: St2Status | null;
  spooler: { status: number; attributes: number } | null;
  jobs: SpoolerJobLike[] | null;
  /** Waste-counter readings (percent) from the EEPROM tool. */
  waste: Array<{ label: string; percent: number | null }> | null;
  /** The vendor-neutral network reading (Printer-MIB / IPP), when one answered. */
  mib?: PrinterMibStatus | null;
  printer: { name: string; isEpson: boolean; vendor?: string } | null;
  shell: 'tauri' | 'electron' | 'web';
  /** A protocol query was attempted this poll. */
  queried: boolean;
  gotReply: boolean;
  /** Error text of the last query / spooler call, if any. */
  error?: string | null;
  /** True when the list of installed printers came back empty. */
  noPrinters?: boolean;
  /** The built-in simulator: everything works in every shell, so no "desktop app" note. */
  virtual?: boolean;
  now?: number;
}

export interface Issue extends ErrorCodeEntry {
  /** Live detail appended to the code, e.g. `Cyan 8%` or `3 · 42 min`. */
  detail?: string;
}

export type PrinterHealth = 'ok' | 'warn' | 'error' | 'offline' | 'unknown';

const SEVERITY_RANK: Record<ErrorSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Spooler flag → entry, most specific condition first. */
const SPOOLER_FLAGS: Array<[number, 'status' | 'attributes', string]> = [
  [PRINTER_STATUS_BITS.PAPER_JAM, 'status', 'spooler.paper-jam'],
  [PRINTER_STATUS_BITS.PAPER_OUT | PRINTER_STATUS_BITS.PAPER_PROBLEM, 'status', 'spooler.paper-out'],
  [PRINTER_STATUS_BITS.PAUSED, 'status', 'spooler.paused'],
  [PRINTER_STATUS_BITS.OFFLINE, 'status', 'spooler.offline'],
  [PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE, 'attributes', 'spooler.work-offline'],
  [PRINTER_STATUS_BITS.NO_TONER, 'status', 'spooler.no-toner'],
  [PRINTER_STATUS_BITS.DOOR_OPEN, 'status', 'spooler.door-open'],
  [PRINTER_STATUS_BITS.USER_INTERVENTION, 'status', 'spooler.user-intervention'],
  [PRINTER_STATUS_BITS.OUTPUT_BIN_FULL, 'status', 'spooler.output-bin-full'],
  [PRINTER_STATUS_BITS.NOT_AVAILABLE, 'status', 'spooler.not-available'],
  [PRINTER_STATUS_BITS.OUT_OF_MEMORY, 'status', 'spooler.out-of-memory'],
  [PRINTER_STATUS_BITS.SERVER_OFFLINE, 'status', 'spooler.server-offline'],
  [PRINTER_STATUS_BITS.ERROR, 'status', 'spooler.error'],
  [PRINTER_STATUS_BITS.TONER_LOW, 'status', 'spooler.toner-low'],
  [PRINTER_STATUS_BITS.DRIVER_UPDATE_NEEDED, 'status', 'spooler.driver-update'],
  [PRINTER_STATUS_BITS.MANUAL_FEED, 'status', 'spooler.manual-feed'],
  [PRINTER_STATUS_BITS.PAGE_PUNT, 'status', 'spooler.page-punt'],
  [PRINTER_STATUS_BITS.POWER_SAVE, 'status', 'spooler.power-save'],
  [PRINTER_STATUS_BITS.INITIALIZING | PRINTER_STATUS_BITS.WARMING_UP, 'status', 'spooler.warming-up'],
  [PRINTER_STATUS_BITS.PENDING_DELETION, 'status', 'spooler.pending-deletion'],
];

const JOB_FLAGS: Array<[number, string]> = [
  [JOB_STATUS_BITS.ERROR, 'spooler-job.error'],
  [JOB_STATUS_BITS.USER_INTERVENTION, 'spooler-job.user-intervention'],
  [JOB_STATUS_BITS.PAPEROUT, 'spooler-job.paperout'],
  [JOB_STATUS_BITS.OFFLINE, 'spooler-job.offline'],
  [JOB_STATUS_BITS.BLOCKED_DEVQ, 'spooler-job.blocked'],
];

/** A job that has waited this long without printing counts as stuck. */
export const STUCK_JOB_MS = 10 * 60 * 1000;

/** Ink at or below this share is low; zero is out. */
export const INK_LOW_PERCENT = 15;

/** Waste pad at or above this share is due for service. */
export const WASTE_DUE_PERCENT = 85;

/** Conditions that mean "not reachable" rather than "broken" — the verdict
 *  is `offline` when no other error is present. */
const OFFLINE_IDS = new Set(['spooler.offline', 'spooler.work-offline', 'spooler.server-offline', 'spooler-job.offline', 'printer-mib.offline']);

/** Every hrPrinterDetectedErrorState bit has an entry of the same name. */
const MIB_BIT_IDS: Record<string, string> = {
  lowPaper: 'printer-mib.lowPaper', noPaper: 'printer-mib.noPaper', lowToner: 'printer-mib.lowToner', noToner: 'printer-mib.noToner',
  doorOpen: 'printer-mib.doorOpen', jammed: 'printer-mib.jammed', offline: 'printer-mib.offline', serviceRequested: 'printer-mib.serviceRequested',
  inputTrayMissing: 'printer-mib.inputTrayMissing', outputTrayMissing: 'printer-mib.outputTrayMissing', markerSupplyMissing: 'printer-mib.markerSupplyMissing',
  outputNearFull: 'printer-mib.outputNearFull', outputFull: 'printer-mib.outputFull', inputTrayEmpty: 'printer-mib.inputTrayEmpty', overduePreventMaint: 'printer-mib.overduePreventMaint',
};

/**
 * What the printer's own words in an alert or on the panel line mean — the
 * wording Konica Minolta, Ricoh, Canon and HP MFPs share for consumables,
 * paper and jams — as one of the printer-mib entries, or null when the text
 * is nothing this knows (it then stays the generic alert card). A bizhub
 * keeps its consumable messages in the alert table and on the panel line
 * rather than in its supply levels, so this is where its toner, waste box
 * and drum announcements become specific issues.
 */
export function classifyMibAlertText(text: string, severity: 'critical' | 'warning' | 'info' = 'warning'): string | null {
  const t = text.toLowerCase();
  const near = /near|almost|soon|approach|prepare|running out|running low|\blow\b/.test(t);
  const over = /end of (its |the )?(life|service)|at the end|exhaust|\bover\b|replac|exchange|stopped|empty|\bno toner\b|out of toner|toner out|depleted/.test(t);
  // Modes and routines, not conditions: a panel in toner-save mode or running a drum cleaning is fine.
  if (/toner[- ]save|eco(nom)?|clean(ing)?|calibrat|adjust/.test(t)) return null;
  if (/banner/.test(t)) return 'printer-mib.banner-wait';
  if (/waste/.test(t)) return over || severity === 'critical' ? 'printer-mib.waste-full' : 'printer-mib.waste-near-full';
  if (/drum|imaging unit|image unit|photoconductor|opc|fusing unit|fuser|transfer belt|transfer unit|developing unit|developer/.test(t)) {
    const gone = over && !(near && !/replac|exchange|exhaust/.test(t));
    return gone || severity === 'critical' ? 'printer-mib.unit-end' : 'printer-mib.unit-near-end';
  }
  if (/toner|ink/.test(t)) {
    if (/not installed|not set|insert|missing/.test(t)) return 'printer-mib.markerSupplyMissing';
    return over ? 'printer-mib.supply-empty' : 'printer-mib.supply-low';
  }
  if (/misfeed|jam/.test(t)) return 'printer-mib.jammed';
  if (/(cover|door).*(open|clos)|open.*(cover|door)|close.*(cover|door)/.test(t)) return 'printer-mib.doorOpen';
  if (/(paper|tray|cassette|bypass)/.test(t) && /empty|out of|no paper|not set|load|add|insert|set paper/.test(t)) return 'printer-mib.inputTrayEmpty';
  if (/(tray|cassette)/.test(t) && /not (attached|installed|set)|missing|lift/.test(t)) return 'printer-mib.inputTrayMissing';
  if (/call.*(service|engineer|representative)|service call|maintenance call|malfunction/.test(t)) return 'printer-mib.serviceRequested';
  return null;
}

/** The colour a piece of panel wording names, to tell two alerts of one kind apart. */
function textColour(text: string): string {
  return /\b(cyan|magenta|yellow|black|blue|red)\b/.exec(text.toLowerCase())?.[1] ?? '';
}

function issue(entryId: string, detail?: string, overrides?: Partial<Pick<ErrorCodeEntry, 'title' | 'code' | 'severity'>>): Issue {
  const base = byId.get(entryId);
  if (!base) throw new Error(`unknown error-code entry ${entryId}`);
  return { ...base, ...(overrides ?? {}), ...(detail ? { detail } : {}) };
}

/** Extract the Windows error number the Rust layer embeds in its messages. */
export function windowsErrorNumber(text: string | null | undefined): number | null {
  const m = text?.match(/Windows error (\d+)/);
  return m ? Number(m[1]) : null;
}

/** Raw ST2 error / warning IDs — `errorIds` when the parser kept them, else
 *  recovered from the label text ("error 0x1b"). */
function st2Ids(st: St2Status): { errors: number[]; warnings: number[] } {
  const fromLabels = (labels: string[], word: string): number[] => {
    if (labels.length === 0) return [];
    const out: number[] = [];
    for (const label of labels) {
      const m = label.match(new RegExp(`^${word} 0x([0-9a-f]+)$`));
      if (m) out.push(parseInt(m[1], 16));
    }
    return out.length > 0 ? out : [];
  };
  const e = (st as St2Status & { errorIds?: number[] }).errorIds;
  const w = (st as St2Status & { warningIds?: number[] }).warningIds;
  return { errors: e ?? fromLabels(st.errors, 'error'), warnings: w ?? fromLabels(st.warnings, 'warning') };
}

/**
 * Merge every live signal into one issue list. De-duplicates by entry id
 * (keeping the most severe occurrence, merging details) and sorts by
 * severity. `health` follows the worst issue; `offline` wins when the only
 * errors are "not reachable" ones, because nothing can be done until the
 * queue is back.
 */
export function diagnose(input: DiagnoseInput): { issues: Issue[]; health: PrinterHealth } {
  const issues: Issue[] = [];
  const { st2, spooler, jobs, waste, printer, shell } = input;

  // --- ST2 block -------------------------------------------------------
  if (st2) {
    const ids = st2Ids(st2);
    for (const id of ids.errors) {
      const target = ST2_ERRORS[id];
      if (target) add(issues, issue(target));
      else add(issues, issue('epson-st2.fatal', `ST2 0x${id.toString(16).padStart(2, '0')}`));
    }
    for (const id of ids.warnings) {
      if (id >= 0x10 && id <= 0x17) {
        const ink = st2.ink[id - 0x10];
        add(issues, issue('epson-st2.ink-low', ink ? `${ink.cartridge} ${ink.level}%` : `ST2 0x${id.toString(16)}`));
      } else if (id === 0x44) add(issues, issue('epson-st2.black-only'));
      else if (id >= 0x51 && id <= 0x54) add(issues, issue('epson-st2.cleaning-disabled', `ST2 0x${id.toString(16)}`));
    }
    // Ink table: an empty or low tank is actionable even without a warning flag.
    for (const ink of st2.ink) {
      if (ink.level <= 0) add(issues, issue('epson-st2.ink-out', `${ink.cartridge} 0%`));
      else if (ink.level <= INK_LOW_PERCENT) add(issues, issue('epson-st2.ink-low', `${ink.cartridge} ${ink.level}%`));
    }
    for (const [i, box] of st2.maintenanceBoxes.entries()) {
      if (box.level >= 2) add(issues, issue('epson-st2.box-full', `${i + 1}`));
      else if (box.level === 1) add(issues, issue('epson-st2.box-near-end', `${i + 1}`));
    }
  }

  // --- Waste-counter readings -------------------------------------------
  for (const w of waste ?? []) {
    if (w.percent === null) continue;
    if (w.percent >= 100) add(issues, issue('epson-panel.E-10', `${w.label} ${Math.round(w.percent)}%`));
    else if (w.percent >= WASTE_DUE_PERCENT) add(issues, issue('epson-panel.W-11', `${w.label} ${Math.round(w.percent)}%`));
  }

  // --- Vendor-neutral network reading (Printer-MIB / IPP) ----------------
  const mib = input.mib ?? null;
  if (mib) {
    for (const bit of mib.errorBits) {
      const target = MIB_BIT_IDS[bit];
      if (target) add(issues, issue(target));
    }
    for (const supply of mib.supplies) {
      const pct = supply.percent;
      if (supply.receptacle) {
        if (pct !== null && pct >= 100) add(issues, issue('printer-mib.waste-full', `${supply.name} ${Math.round(pct)}%`));
        else if (pct !== null && pct >= RECEPTACLE_HIGH_PERCENT) add(issues, issue('printer-mib.waste-near-full', `${supply.name} ${Math.round(pct)}%`));
      } else if (supply.type === 'opc' || supply.type === 'fuser' || supply.type === 'transferUnit') {
        if (pct !== null && pct <= SUPPLY_LOW_PERCENT) add(issues, issue('printer-mib.unit-near-end', `${supply.name} ${Math.round(pct)}%`));
      } else if (pct !== null) {
        if (pct <= 0) add(issues, issue('printer-mib.supply-empty', `${supply.name} 0%`));
        else if (pct <= SUPPLY_LOW_PERCENT) add(issues, issue('printer-mib.supply-low', `${supply.name} ${Math.round(pct)}%`));
      }
    }
    for (const tray of mib.trays) {
      if (tray.level === 0 || tray.percent === 0) add(issues, issue('printer-mib.inputTrayEmpty', tray.media ? `${tray.name} · ${tray.media}` : tray.name));
      else if (tray.status.critical) add(issues, issue('printer-mib.tray-fault', tray.name));
      if (tray.status.offline) add(issues, issue('printer-mib.tray-offline', tray.name));
    }
    let trouble = findTroubleCode(mib.display);
    for (const alert of mib.alerts) {
      const code = findTroubleCode(alert.description) ?? findTroubleCode(alert.code);
      if (code) { trouble ??= code; continue; }
      const text = alert.description || alert.code || alert.group;
      const specific = classifyMibAlertText(text, alert.severity);
      // The supplies and trays above may already have said it with a level;
      // the words then add nothing — unless they are about another colour.
      const colour = textColour(text);
      const said = specific ? issues.some(i => i.id === specific && (!colour || (i.detail ?? '').toLowerCase().includes(colour))) : true;
      if (specific && !said) add(issues, issue(specific, text));
      else if (!specific && alert.severity === 'critical') add(issues, issue('printer-mib.alert-critical', text));
      else if (!specific && alert.severity === 'warning') add(issues, issue('printer-mib.alert-warning', text));
    }
    if (trouble) add(issues, issue('km-panel.trouble', trouble));
    // The panel line says what the machine wants now; when the alert table
    // has nothing of its own, its words are read the same way.
    if (mib.display && !trouble) {
      const panel = classifyMibAlertText(mib.display, 'warning');
      if (panel && !issues.some(i => i.id === panel || i.id.startsWith('km-panel'))) add(issues, issue(panel, mib.display));
    }
    if (mib.state === 'printing') add(issues, issue('spooler.printing'));
    // What a bizhub does about it: the i-series panel has its own way with each of these.
    if (mib.vendor === 'konica-minolta' || input.printer?.vendor === 'konica-minolta') {
      for (const i of issues) { const extra = KM_VENDOR_FIXES[i.id]; if (extra) i.fixes = [...i.fixes, ...extra]; }
    }
  }

  // --- Spooler flags -----------------------------------------------------
  if (spooler) {
    const spoolerIssues = issues.length;
    for (const [bit, where, entryId] of SPOOLER_FLAGS) {
      if ((spooler[where] & bit) !== 0) add(issues, issue(entryId));
    }
    if ((spooler.status & (PRINTER_STATUS_BITS.PRINTING | PRINTER_STATUS_BITS.PROCESSING | PRINTER_STATUS_BITS.IO_ACTIVE | PRINTER_STATUS_BITS.BUSY)) !== 0) {
      add(issues, issue('spooler.printing'));
    }
    // Bidirectional support is the silent killer only when the queue looks
    // fine otherwise — a paused, offline or jammed queue explains silence
    // better, and the bidi hint would just bury it.
    if (spoolerIssues === issues.length && printer?.isEpson && (spooler.attributes & (PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI | PRINTER_ATTRIBUTE_BITS.NETWORK)) === 0) {
      add(issues, issue('spooler.bidi-off'));
    }
  }

  // --- Queue jobs --------------------------------------------------------
  if (jobs && jobs.length > 0) {
    const now = input.now ?? Date.now();
    const seen = new Set<string>();
    let stuck = 0;
    let oldest = 0;
    for (const job of jobs) {
      for (const [bit, entryId] of JOB_FLAGS) {
        if ((job.status & bit) !== 0 && !seen.has(entryId)) {
          seen.add(entryId);
          add(issues, issue(entryId, job.document ? `“${job.document}”` : `#${job.id}`));
        }
      }
      const active = (job.status & (JOB_STATUS_BITS.PRINTING | JOB_STATUS_BITS.SPOOLING | JOB_STATUS_BITS.PAUSED | JOB_STATUS_BITS.DELETING)) !== 0;
      const waitingMs = now - job.submittedMs;
      if (!active && job.submittedMs > 0 && waitingMs >= STUCK_JOB_MS) {
        stuck += 1;
        oldest = Math.max(oldest, waitingMs);
      }
    }
    if (stuck > 0) add(issues, issue('spooler-job.stuck', `${stuck} · ${Math.round(oldest / 60000)} min`));
  }

  // --- Anchorworks-side --------------------------------------------------
  if (shell !== 'tauri' && !input.virtual) add(issues, issue('app.web-shell'));
  if (printer && !printer.isEpson && !mib) add(issues, issue('app.non-epson'));
  const winErr = windowsErrorNumber(input.error);
  if (winErr === 1722) add(issues, issue('windows-print.spooler-stopped'));
  else if (winErr === 5) add(issues, issue('windows-print.access-denied'));
  else if (winErr === 1801) add(issues, issue('windows-print.invalid-name'));
  else if (winErr === 3012) add(issues, issue('windows-print.not-found'));
  if (input.noPrinters && shell === 'tauri') add(issues, issue('windows-print.none'));
  // Silence is only news when nothing explains it: an offline queue or an
  // unreachable server already says why the printer did not answer.
  const unreachable = issues.some(i => OFFLINE_IDS.has(i.id));
  if (input.queried && !input.gotReply && !winErr && !input.noPrinters && !unreachable) add(issues, issue('app.no-reply'));

  // --- De-duplicate: one issue per entry id, most severe wins, details merged --
  const merged = new Map<string, Issue>();
  for (const i of issues) {
    const prev = merged.get(i.id);
    if (!prev) { merged.set(i.id, i); continue; }
    const [best, other] = SEVERITY_RANK[i.severity] < SEVERITY_RANK[prev.severity] ? [i, prev] : [prev, i];
    // Details merge into one comma list; the same tank can be reported by its
    // warning flag and again by the ink table, so de-duplicate the parts.
    const parts = (d: string | undefined): string[] => (d ? d.split(', ') : []);
    const details = [...new Set([...parts(best.detail), ...parts(other.detail)])];
    merged.set(i.id, { ...best, detail: details.length > 0 ? details.join(', ') : undefined });
  }
  const list = [...merged.values()]
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.id.localeCompare(b.id));

  // --- Verdict -----------------------------------------------------------
  // Silence on its own is not a warning — it means the verdict is unknown.
  const hasError = list.some(i => i.severity === 'error' && i.id !== 'app.no-reply');
  const hasWarn = list.some(i => i.severity === 'warning' && i.id !== 'app.no-reply');
  let health: PrinterHealth = hasError ? 'error' : hasWarn ? 'warn' : 'ok';
  const onlyOffline = list.some(i => OFFLINE_IDS.has(i.id)) && !list.some(i => i.severity === 'error' && !OFFLINE_IDS.has(i.id));
  if (onlyOffline) health = 'offline';
  if (health === 'ok' && input.queried && !input.gotReply) health = 'unknown';
  return { issues: list, health };
}

function add(list: Issue[], i: Issue): void {
  list.push(i);
}

/* ------------------------------------------------------------------ *
 * Label keys for the UI (every value a literal — see the i18n guard)
 */

export const SOURCE_LABEL: Record<ErrorSource, string> = {
  epson: 'Epson manual',
  community: 'Repair community / service documentation',
  microsoft: 'Windows SDK documentation',
  app: 'Anchorworks',
  'konica-minolta': 'Konica Minolta support',
};

export const SEVERITY_LABEL: Record<ErrorSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Info',
};

export const FAMILY_LABEL: Record<ErrorFamily, string> = {
  'epson-panel': 'Epson panel code',
  'epson-lights': 'Epson lights',
  'epson-st2': 'Epson status block',
  spooler: 'Windows status',
  'spooler-job': 'Windows queue',
  'windows-print': 'Windows spooler',
  app: 'Anchorworks',
  'km-panel': 'Konica Minolta trouble code',
  'printer-mib': 'Printer status (network)',
};

export const TOOL_LABEL: Record<PrinterTool, string> = {
  'read-waste': 'Read waste counters',
  'temp-reset': 'Temporary reset',
  'factory-reset': 'Factory reset',
  'eeprom-backup': 'Back up EEPROM',
  'head-clean': 'Head cleaning',
  'nozzle-check': 'Nozzle check',
  'resume-queue': 'Resume / take online',
  'clear-queue': 'Clear queue',
  refresh: 'Refresh',
  'print-debug': 'Print self-test',
  'raw-workbench': 'Raw workbench',
};

/** Health label keys. */
export const HEALTH_LABEL: Record<PrinterHealth, string> = {
  ok: 'Ready',
  warn: 'Attention advised',
  error: 'Needs attention',
  offline: 'Offline',
  unknown: 'No data',
};

/** Ink display colours per ST2 colour / cartridge name (CSS backgrounds). */
export const INK_COLORS: Record<string, string> = {
  Black: '#1f1f1f', Cyan: '#19b5e6', Magenta: '#e6328f', Yellow: '#f5d000',
  'Light Cyan': '#8fdcf5', 'Light Magenta': '#f5a3d0', 'Light Black': '#5a5a5a',
  'Matte Black': '#2a2a2a', 'Light Light Black': '#9a9a9a', 'Light Grey': '#b5b5b5',
  Orange: '#ff8a1f', Green: '#2fbf71', Red: '#e0322e', Blue: '#2f55d6', Grey: '#8a8a8a',
  'Dark Yellow': '#c9a800', 'Gloss Optimizer': '#d9d9d9',
};

export function inkColor(color: string): string {
  return INK_COLORS[color] ?? '#8a8a8a';
}
