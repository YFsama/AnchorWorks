/**
 * System print queues — the bridge to `printers_list` (src-tauri/src/
 * printers.rs): WinSpool under the Windows desktop build, CUPS `lpstat` on
 * macOS / Linux, nothing at all in the PWA (browsers expose no queue list —
 * the system dialog is the only picker there).
 *
 * A queue row is what the spooler knows: a name to show, the port/driver
 * detail that tells a USB ticket printer from a networked wide-format, and
 * a coarse status an operator can act on. Nothing here decides where a job
 * goes — `window.print()` always opens the system dialog — the rows are for
 * picking, naming and checking the printer in front of you.
 */

import { callNative } from './runtime';

/** Coarse spooler states `printers.rs` reports. Anything newer arrives as
 *  a plain string and renders as "unknown". */
export type PrinterStatus = 'idle' | 'printing' | 'offline' | 'paper-out' | 'paper-jam' | 'error' | 'paused' | 'unknown';

/** Mirrors `SystemPrinter` in src-tauri/src/printers.rs (camelCase). */
export interface SystemPrinter {
  name: string;
  /** Spooler port (Windows) or CUPS device URI (macOS / Linux). */
  port: string;
  driver: string;
  isDefault: boolean;
  isNetwork: boolean;
  status: PrinterStatus | string;
  isEpson: boolean;
  /** Vendor family from the queue and driver names: epson, konica-minolta, hp, canon, brother… other. */
  vendor?: string;
  /** Network address the status tool can query, when Windows already knows
   *  it (port name, WSD device registry, Standard TCP/IP port registry). */
  host?: string | null;
  /** Where `host` came from: port / wsd / tcpip-port / name. */
  hostSource?: string | null;
}

/** One page of the picker: the queues plus the reason there are none when
 *  the spooler could not be read (Tauri with CUPS down, a busy spooler). */
export interface SystemPrinterList {
  printers: SystemPrinter[];
  /** '' when the list is trustworthy. */
  error: string;
}

const KNOWN_STATUSES: ReadonlySet<string> = new Set<PrinterStatus>([
  'idle', 'printing', 'offline', 'paper-out', 'paper-jam', 'error', 'paused', 'unknown',
]);

function sanitizePrinter(raw: unknown): SystemPrinter | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== 'string' || !r.name) return null;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    name: r.name,
    port: str(r.port),
    driver: str(r.driver),
    isDefault: r.isDefault === true,
    isNetwork: r.isNetwork === true || isNetworkPort(str(r.port)),
    status: typeof r.status === 'string' && KNOWN_STATUSES.has(r.status) ? r.status : 'unknown',
    isEpson: r.isEpson === true,
    vendor: typeof r.vendor === 'string' && r.vendor ? r.vendor : vendorOf(r.name, str(r.driver)),
    host: typeof r.host === 'string' && r.host ? r.host : null,
    hostSource: typeof r.hostSource === 'string' && r.hostSource ? r.hostSource : null,
  };
}

/** Vendor family from the queue and driver names — the frontend twin of
 *  `vendor_of` in printers.rs, for rows that arrive without one (an older
 *  desktop build, a CUPS list). */
export function vendorOf(name: string, driver: string): string {
  const hay = `${driver} ${name}`.toLowerCase();
  const families: Array<[string[], string]> = [
    [['konica', 'minolta', 'bizhub', 'magicolor'], 'konica-minolta'],
    [['epson'], 'epson'],
    [['hp ', 'hewlett', 'laserjet', 'deskjet', 'officejet', 'pagewide', 'smart tank', 'hp smart'], 'hp'],
    [['canon', 'pixma', 'imageclass', 'maxify'], 'canon'],
    [['brother', 'dcp-', 'mfc-', 'hl-'], 'brother'],
    [['lexmark'], 'lexmark'],
    [['ricoh', 'aficio', 'nashuatec', 'imagistic'], 'ricoh'],
    [['kyocera', 'taskalfa', 'ecosys', 'copystar'], 'kyocera'],
    [['samsung', 'xpress', 'proxpress'], 'samsung'],
    [['xerox', 'phaser', 'workcentre', 'versalink'], 'xerox'],
  ];
  for (const [needles, vendor] of families) if (needles.some(n => hay.includes(n))) return vendor;
  return 'other';
}

/** True when a spooler port name points at a network-attached printer.
 *  WinSpool's own network flag only covers shared-printer connections, so
 *  a locally installed queue on a WSD / raw-IP / host-name port reads as
 *  "local" — this reads the port instead. */
export function isNetworkPort(port: string): boolean {
  const p = port.trim().toLowerCase();
  return p.startsWith('wsd-') || p.startsWith('ip_') || p === 'hpstandardtcpipport'
    || /^(socket|ipp|ipps|http|https|lpd|smb|dnssd):\/\//.test(p)
    || /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(p);
}

/** Label per status — written out key by key so the static i18n guard
 *  sees every dictionary entry as a live literal. */
const STATUS_LABEL: Record<PrinterStatus, string> = {
  idle: 'Idle',
  printing: 'Printing',
  offline: 'Offline',
  'paper-out': 'Out of paper',
  'paper-jam': 'Paper jam',
  error: 'Needs attention',
  paused: 'Paused',
  unknown: 'Status unknown',
};

/** The i18n key for a status row. */
export function printerStatusLabelKey(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? STATUS_LABEL.unknown;
}

/** Installed print queues, newest spooler view first. Never rejects: a
 *  spooler that cannot be read comes back as an empty list plus the
 *  reason, so the picker can say why instead of failing silently. */
export async function fetchSystemPrinters(): Promise<SystemPrinterList> {
  try {
    const rows = await callNative<unknown>('printers_list', undefined, async () => []);
    const printers: SystemPrinter[] = [];
    for (const raw of Array.isArray(rows) ? rows : []) {
      const printer = sanitizePrinter(raw);
      // A queue listed twice (a connection to a local share) shows once.
      if (printer && !printers.some((p) => p.name === printer.name)) printers.push(printer);
    }
    printers.sort((a, b) => a.name.localeCompare(b.name));
    return { printers, error: '' };
  } catch (e) {
    return { printers: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/** Suggested profile name for a queue — "EPSONCAF163 (L3250 Series)"
 *  reads better as its own name; a plain name stays as it is. */
export function suggestProfileName(printer: SystemPrinter): string {
  const paren = printer.name.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  return paren ? paren[2].trim() : printer.name.trim();
}
