/**
 * Konica Minolta bizhub trouble codes — the `km-panel` family of the error
 * knowledge base (printerErrors.ts).
 *
 * The panel of a bizhub shows a trouble as `C` plus four characters
 * (digits and letters: `C-0202`, `C2551`, `C-2A11`). The codes and their
 * one-line meanings here are the ones Konica Minolta publishes for the
 * i-Series (bizhub 360i / 300i / 250i and their C siblings) on its Assist
 * site, so they apply to a C360i; the categories repeat across generations
 * with small shifts, and the service manual of the exact model is the
 * final word — the UI says so. Codes the list does not carry still
 * resolve, through the generic entry (`km-panel.generic`) with the
 * procedure every C-code shares.
 *
 * Every text is a plain string literal (the static i18n guard reads them
 * verbatim) and has a Chinese translation.
 */

import type { ErrorCodeEntry } from './printerErrors';

const KM = 'konica-minolta' as const;

/** What every C-code has in common: the Trouble Reset, then the code for service. */
const TROUBLE_RESET = [
  'Note the code exactly as shown, then turn the main power switch off (not the standby button).',
  'Turn the main switch on while holding Utility / Counter and touch Trouble Reset; the machine runs a short check and restarts.',
  'A code that returns after the reset names a real fault: open the doors and trays, clear any jammed or crumpled paper, close everything firmly and reset again.',
  'If the code still comes back, the unit named in the code needs a technician — quote the code and the model when you call.',
];

/** The hands-on checks before a tray-lift code is called a fault. */
const TRAY_CHECKS = [
  'Pull the tray out completely and take the paper stack out.',
  'Check for sheets that slipped behind or underneath the tray and for an overfilled or mis-shaped stack; reload below the tray’s maximum mark.',
  'Slide the tray in until it clicks, then run the Trouble Reset (main switch off, on while holding Utility / Counter → Trouble Reset).',
  'If the code returns, the tray lift motor, its sensor or the pickup roller needs service — quote the code.',
];

/** Reseat and reset — the fix for a unit that is not seated. */
const RESEAT = [
  'Turn the main power off. Pull the unit the code names (drum, developing unit, toner cartridge, fusing unit) out and push it back in until it locks.',
  'Turn on and run the Trouble Reset (main switch on while holding Utility / Counter → Trouble Reset).',
  'A code that returns right after a consumable was replaced means the new unit is faulty or not the model’s own — exchange it.',
  'Otherwise the motor, sensor or harness of that unit needs service.',
];

/** One entry of the official i-Series list — every text a literal. */
const km = (code: string, title: string, cause: string, fixes: string[] = TROUBLE_RESET): ErrorCodeEntry => ({
  id: `km-panel.${code}`, family: 'km-panel', code, aliases: [code.replace('-', '')], severity: 'error', source: KM,
  title, cause, fixes,
});

export const KM_CODES: ErrorCodeEntry[] = [
  {
    id: 'km-panel.generic', family: 'km-panel', code: 'C-xxxx', aliases: ['Trouble C', 'trouble code', 'C-code', 'ccode'], severity: 'error', source: KM,
    title: 'Konica Minolta trouble code',
    cause: 'A bizhub reports a fault it cannot clear itself as a trouble code on the panel: C plus four characters (digits and letters). The first group names the area — C-01xx / C-02xx paper feed and trays, C-21xx–C-2Axx image formation and toner, C-3xxx fusing, C-4xxx / C-5xxx motors, fans and controllers, C-6xxx the document feeder and scanner, C-A / C-B boards and memory.',
    fixes: TROUBLE_RESET,
    tools: ['refresh'],
  },

  /* ---------------- Paper feed and trays ---------------- */
  km('C-0002', 'Trouble C-0002: paper feed communication error',
    'The paper feed unit does not answer the main body — a connector on the tray chain or an optional paper feed unit (PC-110 / PC-210 / PC-410) is loose or faulty.',
    ['Turn the main power off. Reseat every optional paper feed unit and large-capacity cassette until the connectors click.', 'Turn on and run the Trouble Reset (main switch on while holding Utility / Counter → Trouble Reset).', 'If the code returns with one unit detached, that unit needs service.']),
  km('C-0106', 'Trouble C-0106: Tray 3 / LCC paper feed motor timing', 'The paper feed motor of Tray 3 or the large-capacity cassette (PC-110 / PC-210 / PC-410) turns at the wrong time — paper dust on the encoder, a worn motor or a jammed gear.'),
  km('C-0107', 'Trouble C-0107: Tray 3 / LCC vertical transport motor timing', 'The vertical transport motor of Tray 3 or the large-capacity cassette (PC-110 / PC-210 / PC-410) turns at the wrong time.'),
  km('C-0108', 'Trouble C-0108: Tray 4 paper feed motor timing', 'The Tray 4 paper feed motor (PC-210) turns at the wrong time — a jam in the feed path or a worn motor.'),
  km('C-0109', 'Trouble C-0109: Tray 4 vertical transport motor timing', 'The Tray 4 vertical transport motor (PC-210) turns at the wrong time.'),
  km('C-0202', 'Trouble C-0202: Tray 1 feeder up/down abnormality', 'The Tray 1 lift does not reach its positions in time. Most often paper has slipped under the tray, the stack is overfilled, or a pickup roller or the lift motor is worn.', TRAY_CHECKS),
  km('C-0204', 'Trouble C-0204: Tray 2 feeder up/down abnormality', 'The Tray 2 lift does not reach its positions in time. Most often paper has slipped under the tray, the stack is overfilled, or a pickup roller or the lift motor is worn.', TRAY_CHECKS),
  km('C-0206', 'Trouble C-0206: Tray 3 lift-up failure', 'The Tray 3 lift does not come up in time (PC-110 or PC-210). Most often paper has slipped under the tray, the stack is overfilled, or the lift motor is worn.', TRAY_CHECKS),
  km('C-0208', 'Trouble C-0208: Tray 4 lift-up failure', 'The Tray 4 lift does not come up in time (PC-210). Most often paper has slipped under the tray, the stack is overfilled, or the lift motor is worn.', TRAY_CHECKS),
  km('C-0210', 'Trouble C-0210: LCC lift failure', 'The large-capacity cassette (PC-410) does not lift in time. Most often paper has slipped under the tray, the stack is overfilled, or the lift motor is worn.', TRAY_CHECKS),
  km('C-0211', 'Trouble C-0211: manual feed up/down abnormality', 'The bypass (manual feed) tray does not reach its position in time — scrap in the feed path or a worn lift mechanism.', ['Lift the bypass tray and remove any paper or scrap from the manual feed path.', 'Close the tray and run the Trouble Reset.', 'If the code returns, the manual feed mechanism needs service.']),
  km('C-0214', 'Trouble C-0214: LCC shift failure',
    'The large-capacity cassette (PC-410) cannot shift its stack into the feed position — the shift mechanism is obstructed or the stack is mis-loaded.',
    ['Take the paper out of the large-capacity cassette and check for sheets caught in the shift mechanism.', 'Reload the stack evenly and slide the cassette in until it clicks.', 'Run the Trouble Reset; if the code returns the shift motor or its sensor needs service.']),
  km('C-0216', 'Trouble C-0216: LCT up/down abnormality', 'The large-capacity tray (LU-302) does not reach its positions in time. Most often paper has slipped under the tray, the stack is overfilled, or the lift motor is worn.', TRAY_CHECKS),

  /* ---------------- Image formation, toner, drum ---------------- */
  km('C-2152', 'Trouble C-2152: transfer belt fault at home position', 'The transfer belt does not return to its home position — the belt is twisted, the drive is obstructed or the home sensor is dirty.'),
  km('C-2153', 'Trouble C-2153: transfer belt contact fault at K pressure', 'The transfer belt does not contact / separate correctly when the black (K) pressure switches — a belt drive or pressure motor fault.'),
  km('C-2154', 'Trouble C-2154: transfer belt contact fault (all colours)', 'The transfer belt does not contact / separate correctly when all colours press — the pressure mechanism is obstructed.'),
  km('C-2155', 'Trouble C-2155: transfer belt contact fault after K pressure', 'The transfer belt lost contact after the black pressure was established — a pressure motor or sensor fault.'),
  km('C-2156', 'Trouble C-2156: transfer belt spacing fault after pressure', 'The transfer belt does not sit at the right distance from the belt after pressure — a belt drive fault.'),
  km('C-2253', 'Trouble C-2253: photoconductor motor does not turn', 'The drum (PC) motor does not turn — the drum unit is not seated, or the motor or its driver is faulty.', RESEAT),
  km('C-2254', 'Trouble C-2254: photoconductor motor timing', 'The drum (PC) motor turns at the wrong time — the drum unit is not seated or the motor encoder is faulty.', RESEAT),
  km('C-2255', 'Trouble C-2255: developing motor does not turn', 'The developing unit motor does not turn — the developing unit is not seated, or the motor is faulty.', RESEAT),
  km('C-2256', 'Trouble C-2256: developing motor timing', 'The developing unit motor turns at the wrong time.', RESEAT),
  km('C-2355', 'Trouble C-2355: transfer belt cleaner cooling fan', 'The cooling fan of the transfer belt cleaner does not turn — a cable is in the way or the fan is faulty.'),
  km('C-2411', 'Trouble C-2411: developing unit / cyan new-article release', 'A new cyan developing unit is inserted for the first time and its release sequence fails — the unit is not seated, or the previous unit was swapped before its counter reset.', RESEAT),
  km('C-2412', 'Trouble C-2412: developing unit / magenta new-article release', 'A new magenta developing unit is inserted for the first time and its release sequence fails — the unit is not seated.', RESEAT),
  km('C-2413', 'Trouble C-2413: developing unit / yellow new-article release', 'A new yellow developing unit is inserted for the first time and its release sequence fails — the unit is not seated.', RESEAT),
  km('C-2414', 'Trouble C-2414: developing unit / black new-article release', 'A new black developing unit is inserted for the first time and its release sequence fails — the unit is not seated.', RESEAT),
  km('C-2551', 'Trouble C-2551: cyan toner density too low',
    'The cyan TCR sensor reads an abnormally low toner density — the cyan toner cartridge is empty or not seated, or a new cartridge has not been distributed yet.',
    ['Check the cyan toner cartridge: it must be a genuine one for the model and seated until it clicks.', 'Take the cartridge out, shake it gently along its axis and put it back; the machine runs a toner supply cycle.', 'Run the Trouble Reset. If the code returns, the developing unit or the TCR sensor needs service.']),
  km('C-2552', 'Trouble C-2552: cyan toner density too high', 'The cyan TCR sensor reads an abnormally high toner density — the developing unit is over-supplied or the sensor is dirty.'),
  km('C-2553', 'Trouble C-2553: magenta toner density too low',
    'The magenta TCR sensor reads an abnormally low toner density — the magenta toner cartridge is empty or not seated.',
    ['Check the magenta toner cartridge: it must be a genuine one for the model and seated until it clicks.', 'Take the cartridge out, shake it gently along its axis and put it back; the machine runs a toner supply cycle.', 'Run the Trouble Reset. If the code returns, the developing unit or the TCR sensor needs service.']),
  km('C-2554', 'Trouble C-2554: magenta toner density too high', 'The magenta TCR sensor reads an abnormally high toner density — the developing unit is over-supplied or the sensor is dirty.'),
  km('C-2555', 'Trouble C-2555: yellow toner density too low',
    'The yellow TCR sensor reads an abnormally low toner density — the yellow toner cartridge is empty or not seated.',
    ['Check the yellow toner cartridge: it must be a genuine one for the model and seated until it clicks.', 'Take the cartridge out, shake it gently along its axis and put it back; the machine runs a toner supply cycle.', 'Run the Trouble Reset. If the code returns, the developing unit or the TCR sensor needs service.']),
  km('C-2556', 'Trouble C-2556: yellow toner density too high', 'The yellow TCR sensor reads an abnormally high toner density — the developing unit is over-supplied or the sensor is dirty.'),
  km('C-2557', 'Trouble C-2557: black toner density too low',
    'The black TCR sensor reads an abnormally low toner density — the black toner cartridge is empty or not seated.',
    ['Check the black toner cartridge: it must be a genuine one for the model and seated until it clicks.', 'Take the cartridge out, shake it gently along its axis and put it back; the machine runs a toner supply cycle.', 'Run the Trouble Reset. If the code returns, the developing unit or the TCR sensor needs service.']),
  km('C-2558', 'Trouble C-2558: black toner density too high', 'The black TCR sensor reads an abnormally high toner density — the developing unit is over-supplied or the sensor is dirty.'),
  km('C-2559', 'Trouble C-2559: cyan TCR sensor adjustment failure', 'The automatic calibration of the cyan toner density sensor fails — usually right after a developing unit change.', RESEAT),
  km('C-255A', 'Trouble C-255A: magenta TCR sensor adjustment failure', 'The automatic calibration of the magenta toner density sensor fails — usually right after a developing unit change.', RESEAT),
  km('C-255B', 'Trouble C-255B: yellow TCR sensor adjustment failure', 'The automatic calibration of the yellow toner density sensor fails — usually right after a developing unit change.', RESEAT),
  km('C-255C', 'Trouble C-255C: black TCR sensor adjustment failure', 'The automatic calibration of the black toner density sensor fails — usually right after a developing unit change.', RESEAT),
  km('C-2561', 'Trouble C-2561: cyan TCR sensor failure', 'The cyan toner density sensor itself is faulty — the developing unit or the sensor harness needs service.'),
  km('C-2562', 'Trouble C-2562: magenta TCR sensor failure', 'The magenta toner density sensor itself is faulty — the developing unit or the sensor harness needs service.'),
  km('C-2563', 'Trouble C-2563: yellow TCR sensor failure', 'The yellow toner density sensor itself is faulty — the developing unit or the sensor harness needs service.'),
  km('C-2564', 'Trouble C-2564: black TCR sensor failure', 'The black toner density sensor itself is faulty — the developing unit or the sensor harness needs service.'),
  km('C-2650', 'Trouble C-2650: main backup media access error', 'The machine cannot read its backup memory (the settings medium on the main board) — the settings may reset to defaults after the repair.'),
  km('C-2A11', 'Trouble C-2A11: drum unit / cyan new release failure', 'A new drum unit does not release its cyan photoconductor for first use — the unit is not seated, or the release mechanism is obstructed.', RESEAT),
  km('C-2A12', 'Trouble C-2A12: drum unit / magenta new release failure', 'A new drum unit does not release its magenta photoconductor for first use — the unit is not seated.', RESEAT),
  km('C-2A13', 'Trouble C-2A13: drum unit / yellow new release failure', 'A new drum unit does not release its yellow photoconductor for first use — the unit is not seated.', RESEAT),
  km('C-2A14', 'Trouble C-2A14: drum unit / black new release failure', 'A new drum unit does not release its black photoconductor for first use — the unit is not seated.', RESEAT),
  km('C-2A21', 'Trouble C-2A21: toner cartridge / cyan new release failure',
    'A new cyan toner cartridge is inserted and its release fails — reseat the cartridge; a cartridge that was opened before insertion can cause this.',
    ['Take the cyan toner cartridge out and check that its cap and seal are as a new cartridge ships it.', 'Put it back until it clicks; the machine runs a supply cycle.', 'Run the Trouble Reset; if the code returns, exchange the cartridge.']),
  km('C-2A22', 'Trouble C-2A22: toner cartridge / magenta new release failure', 'A new magenta toner cartridge is inserted and its release fails — reseat the cartridge; a cartridge that was opened before insertion can cause this.', RESEAT),
  km('C-2A23', 'Trouble C-2A23: toner cartridge / yellow new release failure', 'A new yellow toner cartridge is inserted and its release fails — reseat the cartridge; a cartridge that was opened before insertion can cause this.', RESEAT),
  km('C-2A24', 'Trouble C-2A24: toner cartridge / black new release failure', 'A new black toner cartridge is inserted and its release fails — reseat the cartridge; a cartridge that was opened before insertion can cause this.', RESEAT),

  /* ---------------- Fusing ---------------- */
  km('C-3101', 'Trouble C-3101: pressure roller pressure failure', 'The fusing pressure roller does not press against the heating roller — the pressure mechanism is obstructed or its motor is faulty.'),
  km('C-3103', 'Trouble C-3103: pressure roller release failure', 'The fusing pressure roller does not release — the pressure mechanism is stuck.'),
  km('C-3201', 'Trouble C-3201: fusing motor does not turn', 'The fusing unit motor does not turn — the fusing unit is not seated, or the motor is faulty.',
    ['Turn the main power off and let the fusing unit cool down (it is hot).', 'Reseat the fusing unit until it locks, turn on and run the Trouble Reset.', 'If the code returns, the fusing motor or the fusing unit needs service.']),
  km('C-3202', 'Trouble C-3202: fusing motor timing', 'The fusing unit motor turns at the wrong time.'),
  km('C-3302', 'Trouble C-3302: paper cooling fan does not turn', 'The fan that cools the paper after fusing does not turn — a label or scrap is in the fan, or the fan is faulty.'),
  km('C-3425', 'Trouble C-3425: fusing warm-up trouble', 'The fusing unit does not reach its working temperature during warm-up — the heater, the thermistor or the power supply is faulty. Let the machine cool down fully, then reset.'),
  km('C-3722', 'Trouble C-3722: fusing overheating (roller edge)', 'The edge of the heating roller overheats — a thermistor off its seat or a triac stuck on. Turn the main power off and let it cool before resetting.'),
  km('C-3725', 'Trouble C-3725: fusing overheating (main heater side)', 'The main heating side overheats — a thermistor off its seat or a triac stuck on. Turn the main power off and let it cool before resetting.'),
  km('C-3726', 'Trouble C-3726: fusing overheating (centre)', 'The centre of the heating side overheats — a thermistor off its seat or a triac stuck on. Turn the main power off and let it cool before resetting.'),
  km('C-3731', 'Trouble C-3731: fusing overheating (hardware protector)', 'The hardware protector tripped — the fusing unit got far too hot. The fusing unit needs service.'),
  km('C-3825', 'Trouble C-3825: fusing temperature too low (main)', 'The main heater does not reach its working temperature — the heater lamp, the thermistor or the power supply is faulty.'),
  km('C-3826', 'Trouble C-3826: fusing temperature too low (centre)', 'The centre heater does not reach its working temperature.'),
  km('C-3922', 'Trouble C-3922: fusing sensor open circuit (roller edge)', 'The edge thermistor of the heating roller is open — its harness is broken or unplugged.'),
  km('C-3925', 'Trouble C-3925: fusing sensor open circuit (main)', 'The main thermistor of the heating roller is open — its harness is broken or unplugged.'),
  km('C-3926', 'Trouble C-3926: fusing sensor open circuit (centre)', 'The centre thermistor of the heating roller is open — its harness is broken or unplugged.'),
  km('C-392A', 'Trouble C-392A: fusing temperature sensor contaminated', 'The main heating-roller temperature sensor is contaminated — toner or paper dust on the thermistor; the fusing unit needs cleaning.'),
  km('C-392B', 'Trouble C-392B: fusing sensor open circuit (centre, second sensor)', 'The second centre thermistor of the heating roller is open.'),

  /* ---------------- Controllers, motors, fans ---------------- */
  km('C-4091', 'Trouble C-4091: interface communication error', 'The controller and the mechanical unit do not talk — a board connector is loose or a board is faulty.'),
  km('C-40A1', 'Trouble C-40A1: mechanical controller sub-CPU communication', 'The mechanical controller’s sub-CPU does not answer.'),
  km('C-40A2', 'Trouble C-40A2: mechanical controller communication data error', 'The data between the main and the mechanical controller is corrupt — usually a connector or a board.'),
  km('C-40A3', 'Trouble C-40A3: mechanical controller transmission timeout', 'The mechanical controller stopped answering.'),
  km('C-40A4', 'Trouble C-40A4: mechanical controller communication pulse error', 'The communication pulses to the mechanical controller are malformed.'),
  km('C-4101', 'Trouble C-4101: polygon motor trouble', 'The laser unit’s polygon mirror motor does not turn — the laser unit needs service.'),
  km('C-4501', 'Trouble C-4501: laser malfunction', 'The laser unit does not answer correctly — the laser unit or the print-head harness needs service.'),
  km('C-5102', 'Trouble C-5102: transport motor does not turn', 'The paper transport motor does not turn — a jam or scrap blocks the path, or the motor is faulty.',
    ['Open every door and remove any jammed or torn paper along the transport path.', 'Turn the main power off and on and run the Trouble Reset.', 'If the code returns with the path clear, the transport motor needs service.']),
  km('C-5103', 'Trouble C-5103: transport motor timing', 'The paper transport motor turns at the wrong time.'),
  km('C-5351', 'Trouble C-5351: power supply cooling fan does not turn', 'The power supply cooling fan does not turn — a cable in the way or a faulty fan.'),
  km('C-5355', 'Trouble C-5355: toner cartridge cooling fan does not turn', 'The toner cartridge cooling fan does not turn — a cable in the way or a faulty fan.'),
  km('C-5360', 'Trouble C-5360: clean unit fan does not turn', 'The clean unit fan does not turn (CU-101).'),
  km('C-5370', 'Trouble C-5370: rear cooling fan does not turn', 'The rear cooling fan does not turn — a cable in the way or a faulty fan.'),
  km('C-5501', 'Trouble C-5501: AC signal abnormality', 'The mains frequency / synchronisation signal is abnormal — check the wall outlet and the power cord, then reset.'),
  km('C-5601', 'Trouble C-5601: engine control malfunction', 'The print engine control detected an internal fault.'),
  km('C-5603', 'Trouble C-5603: front-side communication error', 'The front-side controller link failed.'),
  km('C-5604', 'Trouble C-5604: print head configuration fault', 'The print head is not configured for this machine — after a board or print-head replacement the configuration data is missing.'),
  km('C-5605', 'Trouble C-5605: engine communication data error', 'The data between the controller and the engine is corrupt.'),
  km('C-5606', 'Trouble C-5606: engine transmission timeout', 'The engine stopped answering the controller.'),
  km('C-5610', 'Trouble C-5610: print head LD drive communication error', 'The laser diode driver of the print head does not answer.'),
  km('C-5611', 'Trouble C-5611: print head EEPROM communication error', 'The print head’s identification memory cannot be read — the print head is not seated or is not the model’s own.'),

  /* ---------------- Document feeder and scanner ---------------- */
  km('C-6001', 'Trouble C-6001: document feeder configuration error 1', 'The document feeder does not match the machine’s configuration — its connector is loose or it was swapped without the configuration update.'),
  km('C-6002', 'Trouble C-6002: document feeder configuration error 2', 'The document feeder reports a second configuration mismatch.'),
  km('C-6102', 'Trouble C-6102: feeder drive home sensor malfunction', 'The document feeder drive does not find its home position — paper dust on the sensor or a jam in the feeder path.',
    ['Lift the document feeder cover and remove any paper, dust or scraps from the feed path and the sensor window.', 'Turn the main power off and on and run the Trouble Reset.', 'If the code returns, the feeder home sensor or drive needs service.']),
  km('C-6103', 'Trouble C-6103: feeder slider overruns', 'The document feeder slider runs past its stop — the drive belt or the stopper is worn.'),
  km('C-6104', 'Trouble C-6104: back-side cleaning home sensor (initial)', 'The back-side cleaning unit of the document feeder (DF-704) does not find its home position at start-up.'),
  km('C-6105', 'Trouble C-6105: back-side cleaning home sensor (normal)', 'The back-side cleaning unit of the document feeder (DF-704) loses its home position during operation.'),
  km('C-6704', 'Trouble C-6704: image input time out', 'The scanner does not deliver an image in time — the scanner cable or board is faulty.'),
  km('C-6751', 'Trouble C-6751: CCD clamp / gain adjustment failure', 'The scanner’s CCD calibration fails — the lamp or the CCD board is faulty.'),
  km('C-6752', 'Trouble C-6752: scanner ASIC clock (front side)', 'The scanner’s front-side clock signal is missing.'),
  km('C-6753', 'Trouble C-6753: scanner ASIC clock (back side)', 'The scanner’s back-side clock signal is missing (DF-704).'),
  km('C-6754', 'Trouble C-6754: CIS clamp adjustment failure', 'The contact image sensor’s clamp calibration fails (DF-704).'),
  km('C-6755', 'Trouble C-6755: CIS gain adjustment failure', 'The contact image sensor’s gain calibration fails (DF-704).'),
  km('C-6756', 'Trouble C-6756: CCD power-supply voltage malfunction', 'The scanner’s CCD supply voltage is out of range — the power supply or the scanner board is faulty.'),
  km('C-8401', 'Trouble C-8401: data flash failure', 'The machine cannot write its settings and counters to flash memory — the main board or the backup medium needs service; settings may reset.'),
  km('C-9401', 'Trouble C-9401: exposure LED does not light', 'The scanner’s exposure LED does not light — the LED unit or its harness is faulty.'),
  km('C-9402', 'Trouble C-9402: exposure LED lights abnormally', 'The scanner’s exposure LED lights unevenly or flickers.'),
  km('C-9403', 'Trouble C-9403: CIS LED does not light', 'The contact image sensor’s LED does not light (DF-704).'),
  km('C-9404', 'Trouble C-9404: CIS LED lights abnormally', 'The contact image sensor’s LED lights unevenly (DF-704).'),

  /* ---------------- Controller boards ---------------- */
  km('C-A051', 'Trouble CA051: standard controller configuration failure', 'The controller does not match the machine’s configuration — after a controller replacement the configuration data is missing.'),
  km('C-A052', 'Trouble CA052: controller hardware error', 'The controller board reports a hardware fault — memory or the board itself.'),
  km('C-A053', 'Trouble CA053: controller start failure', 'The controller does not start — the firmware or the board is faulty; the firmware may need reinstalling.'),
  km('C-B001', 'Trouble CB001: fax board error 1', 'The optional fax board reports an error — reseat the board and reset.'),
  km('C-B002', 'Trouble CB002: fax board error 2', 'The optional fax board reports a second error.'),
  km('C-B003', 'Trouble CB003: fax board error 3', 'The optional fax board reports a third error.'),
  km('C-B051', 'Trouble CB051: fax board mount failure (line 1)', 'The fax board for line 1 is not recognised — reseat the board.'),
  km('C-B052', 'Trouble CB052: fax board mount failure (line 2)', 'The fax board for line 2 is not recognised — reseat the board.'),
];
