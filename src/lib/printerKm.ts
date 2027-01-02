/**
 * Konica Minolta bizhub — what the machine's own tools do and how to reach
 * them, for the Tools tab of the Printer status tool when the selected
 * printer is a Konica Minolta.
 *
 * How the various Konica Minolta tools work, and what of them this app can
 * use:
 *
 *  - The **status tool** reads the machine the way KM's own fleet tools and
 *    every community monitor do: the standard Printer-MIB over SNMP (KM hands
 *    out no private MIB; the bizhub lists 17 supplies there) and IPP, which
 *    a bizhub serves from its embedded web server on port 80, not 631.
 *    Nothing here is reset over the network — a bizhub has no keyed EEPROM
 *    protocol; its counters are changed on the panel.
 *  - **Web Connection** (http://<address>/, the device's web page) is KM's
 *    counter / consumables / network tool. The status tool links to it; a
 *    browser gets the full page.
 *  - The **service mode** is the panel's technician menu, where the parts
 *    life counters live: entered with Utility → Counter → Display Keypad →
 *    Stop 0 0 Stop 0 1 (then the CE password when enhanced security is on).
 *  - **[Start Guidance]** on the panel animates every consumable exchange;
 *    **Banner Printing** (Utility) switches on the long-sheet mode a sign
 *    shop prints posters in.
 *
 * Sources: Konica Minolta's user guides for the i-series (bizhub C250i /
 * C300i / C360i) and the service-mode notes the repair community publishes
 * (printcopy.info). None of this was verified on a real machine by this
 * app — the note in the UI says so.
 */

export type KmGuideSource = 'konica-minolta' | 'community';

export interface KmGuideSection {
  id: string;
  /** i18n key. */
  title: string;
  /** i18n keys, in order. */
  lines: string[];
  /** i18n key of the one-line caution shown under the lines. */
  caution?: string;
  source: KmGuideSource;
}

export const KM_GUIDE_NOTE = 'From Konica Minolta’s own i-series documentation and the service-mode notes the repair community publishes. Not verified by this app on a real C360i — confirm with your panel and service manual.';

export const KM_GUIDE: KmGuideSection[] = [
  {
    id: 'service-mode', title: 'Service mode (the technician menu)', source: 'community',
    lines: [
      'Home → [Utility] → [Counter] → [Display Keypad], then press Stop → 0 → 0 → Stop → 0 → 1.',
      'A CE password is asked when enhanced security is on; on many i-series machines the factory default is 9272927292729272.',
      'Leave with [Exit], then switch the main power off and on — changes take effect only after that cycle.',
    ],
    caution: 'This is the technician’s menu: Exit does not undo what was changed there. Note every setting before you touch it.',
  },
  {
    id: 'life-counters', title: 'Parts life counters', source: 'community',
    lines: [
      'In the service menu, [Counter] → [Life] lists the counters of the drum units, the developing units, the fusing unit, the transfer belt / unit and the waste toner route.',
      'After a replacement the old counter is stopped on its own screen (Stop / End — the key name varies with the firmware), so the machine tracks the new part from zero.',
      'A genuine i-series consumable carries a chip; the machine notices the exchange by itself, and only then is no manual stop needed.',
    ],
    caution: 'Confirm the exact keys on your panel or in the service manual — they differ between firmware versions.',
  },
  {
    id: 'meter', title: 'Meter counters', source: 'konica-minolta',
    lines: [
      'Panel: [Utility] → [Counter] — the meter counter (Total, Black, Color), the copy and printer counters, the paper counter and the duplex count.',
      'Web Connection, the printer’s web page, shows the same counters and the consumables status; this tool reads the page count over the network.',
    ],
  },
  {
    id: 'consumables', title: 'Consumables', source: 'konica-minolta',
    lines: [
      'Toner: an advance warning first, then the replacement prompt; only the colours the panel names are replaced. A colour that is out lets [Continue] print the job in black.',
      'Waste toner box: when it is full the panel offers [Start Guidance] for the exchange. For the C250i / C300i / C360i it is WX-107.',
      'Drum and developing units and the fusing unit are replaced on their end-of-life message; [Start Guidance] shows the route.',
      'Toner for the C250i / C300i / C360i: TN-328K (black), TN-328C, TN-328M, TN-328Y.',
    ],
  },
  {
    id: 'banner', title: 'Banner printing (long media)', source: 'konica-minolta',
    lines: [
      'Once: [Utility] → [Banner Printing] → [Allow] — from then on the machine waits for each banner job.',
      'Sizes: 210–297 mm wide and 457.3–1200 mm long, 127–210 g/m²; a banner feeds only from the bypass tray.',
      'Driver: a custom size in that range, paper tray = bypass, paper type by weight (Thick 1+ / Thick 2 / Thick 3).',
      'Load the sheet, tap [Complete], and support it by hand as it leaves; [Exit] ends the banner mode.',
    ],
  },
  {
    id: 'network', title: 'Network settings behind this tool', source: 'konica-minolta',
    lines: [
      'SNMP: [Utility] → [Administrator Settings] → [Network] → [SNMP Setting]; the read community name defaults to public.',
      'IPP: [Network] → [HTTP Server Setting] → [IPP Setting] — on by default and unencrypted, served by the web server on port 80 as /ipp.',
      'When this tool reads nothing, check both in Web Connection, the printer’s web page.',
    ],
  },
];

/** True when a queue / reading belongs to a Konica Minolta (vendor family or name). */
export function isKonicaMinolta(vendor: string | null | undefined, name: string | null | undefined): boolean {
  if (vendor === 'konica-minolta') return true;
  return /konica|minolta|bizhub|ineo/i.test(name ?? '');
}
