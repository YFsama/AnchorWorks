/**
 * Live issues of the vendor-neutral network reading — the `printer-mib`
 * family of the error knowledge base (printerErrors.ts), plus the entry a
 * Konica Minolta trouble code found in a live reading maps onto.
 *
 * The reading (printerMib.ts) is the same for every brand: the Host
 * Resources error bits, marker supplies with their level, trays with
 * theirs, and the alert table. These entries say what each of those means
 * to an operator and what to do, so a laser MFP gets the same cause →
 * ordered fixes → tool buttons treatment the Epson block gets.
 *
 * Every text is a plain string literal with a Chinese translation.
 */

import type { ErrorCodeEntry } from './printerErrors';

const COMMUNITY = 'community' as const;

const entry = (suffix: string, code: string, severity: ErrorCodeEntry['severity'], title: string, cause: string, fixes: string[], tools?: ErrorCodeEntry['tools']): ErrorCodeEntry => ({
  id: `printer-mib.${suffix}`, family: 'printer-mib', code, severity, source: COMMUNITY, title, cause, fixes, ...(tools ? { tools } : {}),
});

/** The 15 bits of hrPrinterDetectedErrorState (RFC 2790) in order. */
export const MIB_ERROR_BITS = ['lowPaper', 'noPaper', 'lowToner', 'noToner', 'doorOpen', 'jammed', 'offline', 'serviceRequested', 'inputTrayMissing', 'outputTrayMissing', 'markerSupplyMissing', 'outputNearFull', 'outputFull', 'inputTrayEmpty', 'overduePreventMaint'] as const;

export const MIB_CODES: ErrorCodeEntry[] = [
  entry('lowPaper', 'Paper low (printer)', 'warning', 'Paper low',
    'The printer reports a tray running low on paper.',
    ['Top up the tray the printer names; fan the stack and keep it below the tray’s maximum mark.', 'Refresh to confirm the level.'], ['refresh']),
  entry('noPaper', 'Out of paper (printer)', 'error', 'Out of paper',
    'The printer itself reports that it has no paper to feed — the job waits until a tray is loaded.',
    ['Load paper of the size and type the job asks for into a tray; the tray card shows what each tray holds.', 'Adjust the paper guides so the stack sits straight.', 'On an MFP, press Start / Job Resume on the panel if it does not resume on its own.', 'Refresh once the printer picks up the paper.'], ['refresh']),
  entry('lowToner', 'Toner low (printer)', 'warning', 'Toner low',
    'A toner cartridge is nearly empty. The printer keeps going, but colours fade and the cartridge can fail before it reads zero.',
    ['The supplies card shows which colour is low — prepare a genuine cartridge of that colour.', 'Shake the cartridge gently along its axis to even the toner out and gain a few more pages.', 'Replace it before a long run; order all four when a colour runs out regularly.', 'Refresh to see the new level.'], ['refresh']),
  entry('noToner', 'No toner (printer)', 'error', 'No toner',
    'A toner cartridge is empty or missing, so printing stops.',
    ['Replace or reseat the toner cartridge the supplies card shows empty.', 'On Konica Minolta bizhub machines the toner cartridge is released by a lever — never pull it out against the lock.', 'After replacing, run the image adjustment / auto colour calibration the panel offers.', 'Refresh to confirm.'], ['refresh']),
  entry('doorOpen', 'Cover open (printer)', 'error', 'Cover or door open',
    'A cover or door on the printer is open, or not latched after clearing a jam.',
    ['Close every door and cover firmly — the front door, the duplex door and the tray covers.', 'After a jam, make sure no torn scrap keeps a door from latching.', 'Refresh.'], ['refresh']),
  entry('jammed', 'Paper jam (printer)', 'error', 'Paper jam',
    'The printer reports a jam in the feed, transport or fusing path.',
    ['Open the doors in the order the panel shows and pull the jammed paper out slowly, following the paper path — never against the feed direction.', 'Remove every torn piece; a scrap left in the fuser causes the next jam and can scratch the roller.', 'Fan the paper and do not overfill the tray; check the bypass for mis-fed sheets.', 'Close the doors and refresh.'], ['refresh']),
  entry('offline', 'Offline (printer)', 'error', 'Printer offline',
    'The printer is switched off, in a deep sleep it did not wake from, or has dropped off the network.',
    ['Check that the printer is on and awake; press any panel button to wake it.', 'Check the network cable or Wi-Fi link — on an MFP print the network settings page from the panel.', 'Refresh.'], ['refresh']),
  entry('serviceRequested', 'Service requested', 'error', 'Service requested',
    'The printer asks for a service: a trouble code, a counter over its limit, or a fault it cannot clear itself.',
    ['Look at the printer panel for a trouble code and type it into the lookup above — a Konica Minolta shows C plus four characters.', 'Run the trouble reset the entry describes, then refresh.', 'If the condition returns, the code is what the technician needs.'], ['refresh']),
  entry('inputTrayMissing', 'Tray missing', 'error', 'Paper tray missing',
    'A paper tray or cassette is not inserted (or not seated), so the printer cannot feed from it.',
    ['Slide the tray in until it clicks.', 'If the tray was removed to clear a jam, check for a scrap in the tray before reinserting it.', 'Refresh.'], ['refresh']),
  entry('outputTrayMissing', 'Output tray missing', 'warning', 'Output tray missing',
    'The output tray or finisher stacker is not attached.',
    ['Reattach the output tray or stacker.', 'Refresh.']),
  entry('markerSupplyMissing', 'Cartridge missing', 'error', 'Toner or ink cartridge missing',
    'A toner or ink cartridge is not inserted or is not recognised.',
    ['Insert the cartridge the supplies card shows missing, until it clicks.', 'A cartridge that was just replaced may need its seal removed or its lock released.', 'Refresh.'], ['refresh']),
  entry('outputNearFull', 'Output almost full', 'warning', 'Output tray almost full',
    'The output tray is nearly full; the printer stops when it is.',
    ['Remove the printed sheets from the output tray.']),
  entry('outputFull', 'Output full', 'error', 'Output tray full',
    'The output tray is full and printing has stopped.',
    ['Remove the printed sheets from the output tray; the printer resumes on its own or after Start on the panel.']),
  entry('inputTrayEmpty', 'Tray empty', 'error', 'Paper tray empty',
    'The tray the job feeds from is empty.',
    ['Load paper of the size the tray is set to — the tray card shows each tray’s size.', 'Or send the job to a tray that has paper (Print dialog → Paper tray).', 'Refresh once the paper is loaded.'], ['refresh']),
  entry('overduePreventMaint', 'Maintenance due', 'warning', 'Maintenance overdue',
    'A maintenance counter has run past its interval — the printer still works but should be serviced.',
    ['Book a maintenance visit and quote the model and the page count (shown on the Status tab).']),

  /* ---------------- Supplies and trays from the tables -------------------- */
  entry('supply-low', 'Supply low', 'warning', 'Toner or ink low',
    'A supply is at or below its low threshold — the supplies card names it.',
    ['Prepare a replacement of that supply; the level is in the detail.', 'Shake a toner cartridge gently along its axis to even it out.', 'Refresh to follow the level.'], ['refresh']),
  entry('supply-empty', 'Supply empty', 'error', 'Toner or ink empty',
    'A supply is empty; printing stops or loses that colour.',
    ['Replace the supply named in the detail.', 'On a laser MFP, replace toner before the cartridge reads zero for long — an empty cartridge can damage the developer.', 'Refresh to confirm.'], ['refresh']),
  entry('waste-near-full', 'Waste almost full', 'warning', 'Waste toner container almost full',
    'The waste toner container (or waste ink tank) is close to full.',
    ['Prepare a new waste toner container of the model’s own type.', 'Replace it before the printer stops; do not empty and reuse a full container — toner spills.']),
  entry('waste-full', 'Waste full', 'error', 'Waste toner container full',
    'The waste toner container is full and the printer stops until it is replaced.',
    ['Replace the waste toner container with a new one — open the door the panel shows, pull the container straight out and slide the new one in.', 'Reset the waste counter if the model asks for it after the exchange.', 'Refresh.']),
  entry('unit-near-end', 'Unit near its end', 'warning', 'Drum or fuser near the end of its life',
    'A long-life unit — drum, fusing unit, transfer belt — is near the end of its rated life.',
    ['Order the unit named in the detail so it is on hand.', 'Replace it when the printer announces its end of life; the print quality degrades first.']),
  entry('tray-fault', 'Tray fault', 'error', 'Paper tray fault',
    'The printer flags a tray as faulted — a lift or feed problem rather than an empty tray.',
    ['Pull the tray out, check for paper slipped underneath it, and reinsert it until it clicks.', 'Look at the panel for a trouble code (Tray 1 / 2 lift codes on a bizhub) and look it up above.', 'Refresh.'], ['refresh']),
  entry('tray-offline', 'Tray offline', 'info', 'Paper tray offline',
    'A tray is switched off in the printer’s settings and will not be used.',
    ['Switch the tray back on in the printer’s paper settings if it should feed.', 'Or print from another tray (Print dialog → Paper tray).']),
  entry('alert-critical', 'Printer alert', 'error', 'The printer reports a critical alert',
    'The printer’s alert table carries a critical entry; its text is in the detail.',
    ['Read the alert text (the detail) and the printer panel; a code on the panel goes into the lookup above.', 'Clear the condition and refresh.'], ['refresh']),
  entry('alert-warning', 'Printer warning', 'warning', 'The printer reports a warning',
    'The printer’s alert table carries a warning; its text is in the detail.',
    ['Read the warning text (the detail); printing usually continues.', 'Clear the condition and refresh.'], ['refresh']),

  /* ---------------- The wording of alerts and the panel line -------------------- */
  entry('unit-end', 'Unit at its end', 'error', 'Drum or fuser at the end of its life',
    'A long-life unit — drum, fusing unit, transfer belt — has reached its rated life; the printer asks for a replacement before it goes on.',
    ['Replace the unit named in the detail: on an MFP the panel’s [Start Guidance] shows the route, the manual has the part number.', 'Fit a genuine unit or one with a fresh chip, so its life counter starts from zero.', 'Refresh.'], ['refresh']),
  entry('banner-wait', 'Banner wait', 'info', 'Waiting for banner paper',
    'The MFP is in its banner-printing wait state: the long sheet is not loaded, so the job is held.',    ['Load the banner sheet in the bypass tray as the tray marks show, then tap [Complete] on the panel.', 'Support the sheet as it leaves — the output tray is too short for a banner.', 'Tap [Exit] once the last banner is through, so ordinary jobs resume.']),
];








/** What a bizhub does about the issues it shares with every MFP — appended to
 *  the generic fixes when the reading came from a Konica Minolta (written for
 *  the i-series: bizhub C250i / C300i / C360i; the part numbers are theirs). */
const KM_TONER = [
  'A bizhub names the colour on its panel; when a colour is out, [Continue] lets that job print in black only.',
  'Do not replace a colour the panel does not name — each cartridge is tracked by its chip.',
  'The bizhub C250i / C300i / C360i take TN-328K (black) and TN-328C / TN-328M / TN-328Y.',
];

export const KM_VENDOR_FIXES: Record<string, string[]> = {
  'printer-mib.waste-full': [
    'On a bizhub the panel offers [Start Guidance] — it animates opening the front door and sliding the box out; the new one goes back the same way until it clicks.',
    'The bizhub C250i / C300i / C360i take the WX-107 waste toner box; the machine recognises a new one by itself, so no counter is reset by hand.',
  ],
  'printer-mib.waste-near-full': ['The bizhub C250i / C300i / C360i take the WX-107 waste toner box.'],
  'printer-mib.noToner': KM_TONER,
  'printer-mib.supply-empty': KM_TONER,
  'printer-mib.supply-low': [KM_TONER[1]!, KM_TONER[2]!],
  'printer-mib.unit-near-end': [
    'On a bizhub the parts life counters are in the service menu (Counter → Life): the Tools tab’s bizhub guide says how to read them.',
  ],
  'printer-mib.unit-end': [
    'On a bizhub the panel offers [Start Guidance] for the unit; after fitting a genuine one its chip starts the life counter from zero.',
  ],
  'printer-mib.inputTrayEmpty': [
    'On a bizhub the panel names the tray and the size it is set to; change that size only in the tray’s paper settings (Utility → Paper Settings) so the driver follows.',
  ],
  'printer-mib.jammed': [
    'A bizhub animates the jam route door by door — follow it in order and close every door firmly; the machine clears the message on its own.',
  ],
  'printer-mib.banner-wait': [
    'Banner mode is switched on once in Utility → Banner Printing → Allow; the machine then waits per banner job.',
  ],
};

/** A Konica Minolta trouble code seen in a live reading (alert text, display). */
export const KM_TROUBLE_ENTRY: ErrorCodeEntry = {
  id: 'km-panel.trouble', family: 'km-panel', code: 'Trouble code', severity: 'error', source: 'konica-minolta',
  title: 'Konica Minolta trouble code on the panel',
  cause: 'The printer reports a trouble code — a fault it cannot clear itself. The detail names the code; its meaning and handling are in the lookup above.',
  fixes: [
    'Type the code into the lookup above for its meaning and the hands-on checks.',
    'Turn the main power switch off, then on while holding Utility / Counter and touch Trouble Reset.',
    'If the code returns after the reset, the unit it names needs a technician — quote the code and the model.',
  ],
  tools: ['refresh'],
};
