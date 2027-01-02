/**
 * Epson inkjet maintenance toolkit — frontend side.
 *
 * The desktop shell talks to USB inkjet printers through WinSpool RAW
 * jobs (src-tauri/src/epsonprint.rs): WritePrinter sends ESC sequences,
 * ReadPrinter brings replies back. This module provides:
 *
 *  - the printer list / transact wrappers (callNative),
 *  - a catalogue of maintenance ACTIONS with safety tiers: documented
 *    ESC/P2 sequences (init, head cleaning, nozzle check) vs
 *    EXPERIMENTAL queries whose reply formats vary per model family,
 *  - a hex workbench (parse/format/reply hints) for pasting community
 *    maintenance templates — counter resets are model-specific and NOT
 *    built in; the workbench sends what the operator provides, clearly
 *    labelled.
 */

import { callNative } from './runtime';
import {
  counterPercent, counterValue, epsonModelNames, epsonWasteCounters, lookupEpsonModel, protectedAddresses, type EpsonModelEntry,
} from './epsonModels';
import { cleaningPayload } from './epsonEwr';
import { toHex } from './hex';
import { VIRTUAL_PRINTER_ID, getVirtualPrinter, isVirtualPrinter } from './printerSimulator';

export { VIRTUAL_PRINTER_ID, isVirtualPrinter };

export interface EpsonPrinter {
  name: string;
  port: string;
  driver: string;
  isEpson: boolean;
}

/** Installed printers as the spooler sees them. Empty on non-desktop. */
export async function listEpsonPrinters(): Promise<EpsonPrinter[]> {
  const ports = await callNative<EpsonPrinter[]>('epson_list_printers', undefined, async () => []);
  return ports ?? [];
}

/** One RAW send + read cycle. Returns reply bytes (may be empty).
 *  The virtual printer answers from its simulator in every shell. */
export async function epsonTransact(printer: string, hex: string, readMs = 700): Promise<Uint8Array> {
  if (isVirtualPrinter(printer)) return epsonVirtualTransact(hex, readMs, printer);
  const replyHex = await callNative<string>(
    'epson_raw_transact',
    { printer, hex: hex.replace(/[\s,:-]+/g, ''), readMs, maxRead: 4096 },
    async () => { throw new Error('Epson maintenance needs the Windows desktop app.'); },
  );
  if (!replyHex) return new Uint8Array(0);
  return parseHex(replyHex);
}

/** One exchange with a built-in virtual printer (any shell): its simulator
 *  answers synchronously; a short delay keeps the log readable. */
export async function epsonVirtualTransact(hex: string, readMs = 30, printer: string = VIRTUAL_PRINTER_ID): Promise<Uint8Array> {
  const clean = hex.replace(/[\s,:-]+/g, '');
  const reply = clean ? getVirtualPrinter(printer).write(parseHex(clean)) : new Uint8Array(0);
  await new Promise<void>(resolve => setTimeout(resolve, readMs));
  return reply;
}

/* ------------------------------------------------------------------ *
 * Hex workbench helpers
 */

/** Parse "1b 40", "1B40", "1b-40" (separators: space/tab/-/:/,) → bytes.
 *  Throws on odd length or any non-hex character. */
export function parseHex(text: string): Uint8Array {
  const clean = text.replace(/[\s,:-]+/g, '');
  if (clean.length === 0) throw new Error('hex payload is empty');
  if (clean.length % 2 !== 0) throw new Error('hex payload must have an even number of digits');
  if (/[^\da-fA-F]/.test(clean)) throw new Error('hex payload contains non-hex characters');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export { toHex };

/** Bytes for an ASCII command like "ESC @"-style plain text. */
export function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/**
 * Turn a reply into something readable: known status fragments decoded,
 * everything else shown as hex + printable characters. Printer status
 * layouts differ per family, so unknown bytes are surfaced, never hidden.
 */
export function explainEpsonReply(bytes: Uint8Array): string {
  if (bytes.length === 0) return '(no reply — many models only answer proprietary queries)';
  const hex = toHex(bytes);
  const printable = [...bytes].map(b => (b >= 0x20 && b < 0x7f) ? String.fromCharCode(b) : '·').join('');
  const notes: string[] = [];
  // Common Epson status bytes: a leading 0x00/0x01 + "I"/"S" style magic.
  for (const [i, b] of bytes.entries()) {
    if (b === 0x06 && i === 0) notes.push('ACK');
    if (b === 0x15) notes.push('NAK');
    if (b === 0xff) notes.push(`byte ${i}: 0xff (often a "not available" marker)`);
  }
  return `${hex}  |${printable}|${notes.length > 0 ? `  · ${[...new Set(notes)].join(', ')}` : ''}`;
}

/* ------------------------------------------------------------------ *
 * Action catalogue
 */

export type EpsonActionSafety = 'documented' | 'experimental' | 'custom';

export interface EpsonAction {
  id: string;
  label: string;
  /** Hex payload to send. */
  hex: string;
  description: string;
  safety: EpsonActionSafety;
  /** Wait for a reply afterwards. */
  expectsReply: boolean;
}

/* ------------------------------------------------------------------ *
 * Verified protocol layer — sequences and reply parsers extracted from
 * escputil (gutenprint, GPL-2+, © Robert Krawitz) and the ST2 status
 * field table from epson_print_conf (Ircama, EUPL-1.2). Sources:
 *   - gutenprint src/escputil.c (remote header/trailer, CH/VI/NC/ST,
 *     @EJL ID, D4 entry, ink reply records)
 *   - epson_print_conf status_parser (@BDC ST2 TLV field map)
 * The D4 packet payloads ("st\1\0\1" etc.) are identical to escputil's
 * new-printer mode, which is itself the USB/IEEE-1284.4 transport the
 * community resetters (reinkpy, ez-reset) build on.
 */

/** escputil: "\033@\033(R\010\000\000REMOTE1" */
const REMOTE_HDR = [0x1b, 0x40, 0x1b, 0x28, 0x52, 0x08, 0x00, 0x00, 0x52, 0x45, 0x4d, 0x4f, 0x54, 0x45, 0x31];
/** escputil: "\033\000\000\000\033\000" */
const REMOTE_TRAILER = [0x1b, 0x00, 0x00, 0x00, 0x1b, 0x00];
/** escputil ends every print job with "\f\033\000\033\000" */
const JOB_END = [0x0c, 0x1b, 0x00, 0x1b, 0x00];
/** escputil D4 exit/init: "\000\000\000\033\001@EJL 1284.4\n@EJL \n\033@" */
const D4_ENTER = [
  0x00, 0x00, 0x00, 0x1b, 0x01, 0x40, 0x45, 0x4a, 0x4c, 0x20, 0x31, 0x32, 0x38, 0x34, 0x2e, 0x34, 0x0a,
  0x40, 0x45, 0x4a, 0x4c, 0x20, 0x0a, 0x1b, 0x40,
];

/** Same rendering as the shared toHex, for the number[] frame builders. */
const hexOf = (bytes: number[]): string => toHex(Uint8Array.from(bytes));

/** One EPSON-CTRL command block: 2-letter name + LE16 arg count + 1-byte args
 *  (escputil do_remote_cmd wire format). */
export function epsonCtrlBytes(cmd: string, ...args: number[]): number[] {
  const out = [cmd.charCodeAt(0), cmd.charCodeAt(1), args.length & 0xff, (args.length >> 8) & 0xff];
  for (const a of args) out.push(a & 0xff);
  return out;
}

/** Full escputil REMOTE1 frame for classic Stylus models. */
export function buildRemoteCommand(cmd: string, ...args: number[]): string {
  return hexOf([...REMOTE_HDR, ...epsonCtrlBytes(cmd, ...args), ...REMOTE_TRAILER, ...JOB_END]);
}

/** escputil new-printer mode: D4 entry followed by bare EPSON-CTRL packets. */
export function buildD4Command(cmd: string, ...args: number[]): string {
  return hexOf([...D4_ENTER, ...epsonCtrlBytes(cmd, ...args)]);
}

/** "@EJL ID" — IEEE-1284-style identity request (escputil init_str). */
export function buildEjlIdRequest(): string {
  return hexOf([0x1b, 0x01, 0x40, 0x45, 0x4a, 0x4c, 0x20, 0x49, 0x44, 0x0d, 0x0a]);
}

/* ---------------- ST2 status reply (per epson_print_conf) ------------- */

export interface St2InkEntry {
  /** ST2 colour_ids name, e.g. "Black" / "Cyan". */
  cartridge: string;
  /** ink_color_ids name (physical ink colour). */
  color: string;
  /** 0–100 percent. */
  level: number;
}

export interface St2MaintenanceBox {
  /** 0 = not full, 1 = near full, 2 = full (ST2 type 0x37). */
  level: number;
  /** Present on wide-format models (2-byte entries). */
  resetCount?: number;
}

export interface St2Status {
  status?: string;
  errors: string[];
  warnings: string[];
  /** Raw ST2 error / warning ids behind `errors` / `warnings` — what the
   *  knowledge base (printerErrors.ts) maps onto entries. */
  errorIds: number[];
  warningIds: number[];
  ink: St2InkEntry[];
  maintenanceBoxes: St2MaintenanceBox[];
  serial?: string;
  serialInfo?: string;
  /** type 0x36 — five LE-int32 counters. */
  paperCount?: { normal: number; page: number; color: number; mono: number; blank: number };
  inkReplacementCounter?: string;
  maintenanceBoxReplacementCounter?: number;
  unknown: Array<{ type: number; hex: string }>;
}

/** ST2 status names — i18n keys (the status tool translates them). */
export const ST2_STATUS_IDS: Record<number, string> = {
  0x00: 'Error', 0x01: 'Self printing', 0x02: 'Busy', 0x03: 'Waiting',
  0x04: 'Idle (ready)', 0x05: 'Paused', 0x07: 'Cleaning', 0x08: 'Factory state',
  0x0a: 'Shutdown', 0x0f: 'Nozzle check', 0x11: 'Ink charging',
};

/** ST2 error names — i18n keys (the status tool translates them). */
export const ST2_ERROR_IDS: Record<number, string> = {
  0x00: 'Fatal error', 0x02: 'Cover open', 0x04: 'Paper jam', 0x05: 'Ink out',
  0x06: 'Paper out', 0x0c: 'Paper size/type/path error',
  0x10: 'Waste ink pad counter overflow', 0x1a: 'Cartridge cover open',
  0x22: 'Maintenance cartridge missing', 0x41: 'Maintenance request',
  0x47: 'Printing disabled', 0x4a: 'Maintenance box near end', 0x4b: 'Driver mismatch',
};

const ST2_CARTRIDGE_IDS: Record<number, string> = {
  0x01: 'Black', 0x03: 'Cyan', 0x04: 'Magenta', 0x05: 'Yellow',
  0x06: 'Light Cyan', 0x07: 'Light Magenta', 0x0a: 'Light Black',
  0x0b: 'Matte Black', 0x0f: 'Light Light Black', 0x10: 'Orange', 0x11: 'Green',
};

const ST2_INK_COLOR_IDS: Record<number, string> = {
  0x00: 'Black', 0x01: 'Cyan', 0x02: 'Magenta', 0x03: 'Yellow',
  0x04: 'Light Cyan', 0x05: 'Light Magenta', 0x06: 'Dark Yellow', 0x07: 'Grey',
  0x08: 'Light Black', 0x09: 'Red', 0x0a: 'Blue', 0x0b: 'Gloss Optimizer',
  0x0c: 'Light Grey', 0x0d: 'Orange',
};

const le32 = (b: Uint8Array, at: number): number =>
  (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

const ascii = (b: Uint8Array): string => new TextDecoder().decode(b).replace(/\0+$/, '').trim();

/**
 * Parse an "@BDC ST2" status reply: 11-byte header, LE16 payload length,
 * then a [type][len][item] TLV stream. Returns null when the bytes are
 * not an ST2 reply. Field map per epson_print_conf's status_parser.
 */
export function parseSt2Status(bytes: Uint8Array): St2Status | null {
  const at = bytes.findIndex((b, i) =>
    b === 0x40 && i + 9 < bytes.length &&
    bytes[i + 1] === 0x42 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x43 &&
    bytes[i + 4] === 0x20 && bytes[i + 5] === 0x53 && bytes[i + 6] === 0x54 &&
    bytes[i + 7] === 0x32 && bytes[i + 8] === 0x0d && bytes[i + 9] === 0x0a);
  if (at < 0) return null;
  const base = Math.max(0, at - 1); // usually the leading NUL of "\0@BDC ST2\r\n"
  const lenP = bytes[base + 11] | (bytes[base + 12] << 8);
  const payloadStart = base + 13;
  const payloadEnd = Math.min(bytes.length, payloadStart + lenP);
  const out: St2Status = { errors: [], warnings: [], errorIds: [], warningIds: [], ink: [], maintenanceBoxes: [], unknown: [] };
  let i = payloadStart;
  while (i + 1 < payloadEnd) {
    const type = bytes[i];
    const len = bytes[i + 1];
    const item = bytes.subarray(i + 2, Math.min(i + 2 + len, payloadEnd));
    i += 2 + Math.max(len, 1);
    switch (type) {
      case 0x01:
        if (item.length > 0) out.status = ST2_STATUS_IDS[item[0]] ?? `code 0x${item[0].toString(16)}`;
        break;
      case 0x02:
        for (const b of item) {
          out.errorIds.push(b);
          out.errors.push(ST2_ERROR_IDS[b] ?? `error 0x${b.toString(16)}`);
        }
        break;
      case 0x04:
        for (const b of item) {
          out.warningIds.push(b);
          if (b >= 0x10 && b <= 0x17) out.warnings.push(`Ink low (slot ${b - 0x10})`);
          else if (b === 0x44) out.warnings.push('Black print mode');
          else if (b >= 0x51 && b <= 0x54) out.warnings.push(`Cleaning disabled (slot ${b - 0x51})`);
          else if (b !== 0) out.warnings.push(`warning 0x${b.toString(16)}`);
        }
        break;
      case 0x0f: {
        // Ink information: item[0] = bytes per entry, then
        // [cartridgeId, colorId, level] triplets (escputil 0x0f record).
        const stride = item[0];
        if (stride > 0 && item.length >= 1 + stride) {
          for (let k = 1; k + stride <= item.length; k += stride) {
            out.ink.push({
              cartridge: ST2_CARTRIDGE_IDS[item[k]] ?? `cartridge 0x${item[k].toString(16)}`,
              color: ST2_INK_COLOR_IDS[item[k + 1]] ?? `0x${item[k + 1].toString(16)}`,
              level: item[k + 2] ?? 0,
            });
          }
        }
        break;
      }
      case 0x37: {
        // Maintenance box: item[0] = bytes per entry; entry = [level]
        // or [level, resetCount].
        const stride = item[0];
        if (stride > 0) {
          for (let k = 1; k < item.length; k += stride) {
            const box: St2MaintenanceBox = { level: item[k] };
            if (stride > 1 && k + 1 < item.length) box.resetCount = item[k + 1];
            out.maintenanceBoxes.push(box);
          }
        }
        break;
      }
      case 0x1f:
        out.serial = ascii(item);
        break;
      case 0x40:
        out.serialInfo = ascii(item);
        break;
      case 0x36:
        if (item.length === 20) {
          out.paperCount = {
            normal: le32(item, 0), page: le32(item, 4), color: le32(item, 8),
            mono: le32(item, 12), blank: le32(item, 16),
          };
        }
        break;
      case 0x45:
        out.inkReplacementCounter = hexOf([...item]);
        break;
      case 0x46:
        if (item.length > 0) out.maintenanceBoxReplacementCounter = item[0];
        break;
      default:
        out.unknown.push({ type, hex: hexOf([...item]) });
        break;
    }
  }
  return out;
}

/** Render a parsed ST2 status as operator-readable summary lines. */
export function formatSt2Summary(st: St2Status): string[] {
  const lines: string[] = [];
  if (st.status) lines.push(`Status: ${st.status}`);
  if (st.serial) lines.push(`Serial: ${st.serial}`);
  if (st.serialInfo && st.serialInfo !== st.serial) lines.push(`Serial info: ${st.serialInfo}`);
  for (const e of st.errors) lines.push(`ERROR: ${e}`);
  for (const w of st.warnings) lines.push(`Warning: ${w}`);
  for (const ink of st.ink) lines.push(`Ink ${ink.cartridge}${ink.color !== ink.cartridge ? ` (${ink.color})` : ''}: ${ink.level}%`);
  st.maintenanceBoxes.forEach((box, i) => {
    const label = box.level === 0 ? 'not full' : box.level === 1 ? 'NEAR FULL' : box.level === 2 ? 'FULL' : `level ${box.level}`;
    lines.push(`Maintenance box ${i + 1}: ${label}${box.resetCount !== undefined ? ` · reset count ${box.resetCount}` : ''}`);
  });
  if (st.maintenanceBoxReplacementCounter !== undefined) {
    lines.push(`Maintenance box replacements: ${st.maintenanceBoxReplacementCounter}`);
  }
  if (st.paperCount) {
    lines.push(`Pages: ${st.paperCount.page} (color ${st.paperCount.color} / mono ${st.paperCount.mono})`);
  }
  for (const u of st.unknown) lines.push(`Unknown field 0x${u.type.toString(16)}: ${u.hex}`);
  return lines;
}

/* ---------------- classic (old-protocol) reply parsing ---------------- */

/** Parse an "@EJL ID" reply: "…@EJL ID\r\n…MODEL:XP-XXXX …" → the ID line. */
export function parseEjlIdReply(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes);
  const m = text.match(/@EJL ID\r?\n([^\r\n]*)/);
  return m ? m[1].trim() : null;
}

/** Parse old escputil ink replies: `IQ:` groups of ASCII-hex per-cartridge
 *  percentages (2 digits each), semicolon-separated. Positional colour
 *  fallback: Black, Cyan, Magenta, Yellow, Light Cyan, Light Magenta. */
export function parseOldInkReply(bytes: Uint8Array): Array<{ color: string; level: number }> | null {
  const text = new TextDecoder().decode(bytes);
  const m = text.match(/IQ:([0-9A-Fa-f;]*)/);
  if (!m) return null;
  const digits = m[1].replace(/;/g, '');
  if (digits.length < 2) return null;
  const fallback = ['Black', 'Cyan', 'Magenta', 'Yellow', 'Light Cyan', 'Light Magenta'];
  const out: Array<{ color: string; level: number }> = [];
  for (let i = 0; i + 1 < digits.length; i += 2) {
    out.push({ color: fallback[i / 2] ?? `Slot ${i / 2}`, level: parseInt(digits.slice(i, i + 2), 16) });
  }
  return out;
}

/* ---------------- scripted transport (interleaved write/read) --------- *
 * A RAW spooler job can also run a sequence of write→read steps, which
 * stateful exchanges need. The big one is the FULL IEEE 1284.4 handshake
 * (reinkpy's D4Link, protocol cross-referenced): enter D4, Init on the
 * transaction channel, OpenChannel(2,2) for "EPSON-CTRL", then each
 * EPSON-CTRL frame wrapped in a 1284.4 packet header (psid, ssid, BE16
 * total length, credit, control), finally Exit. Newer firmware that stays
 * silent to escputil-style bare packets often answers this session.
 */

export interface EpsonScriptStep {
  hex: string;
  readMs: number;
}

/** Run interleaved write/read steps inside ONE RAW job. The virtual
 *  printer takes the steps in order against its simulator. */
export async function epsonScript(printer: string, steps: EpsonScriptStep[]): Promise<Uint8Array[]> {
  if (isVirtualPrinter(printer)) {
    const sim = getVirtualPrinter(printer);
    return steps.map(step => sim.write(parseHex(step.hex || '00')));
  }
  const replies = await callNative<string[]>(
    'epson_raw_script',
    { printer, steps },
    async () => { throw new Error('Epson maintenance needs the Windows desktop app.'); },
  );
  return (replies ?? []).map(hexOfReply => parseHex(hexOfReply || ''));
}

/**
 * One EPSON-CTRL frame over SNMP — the network path epson_print_conf uses
 * (frame bytes appended as OID arcs under 1.3.6.1.4.1.1248.1.2.2.44.1.1.2.1,
 * SNMP v1 GET, community "public"). Works on every platform (plain UDP).
 */
export async function epsonSnmpCtrl(host: string, frame: number[], readMs = 1500): Promise<Uint8Array> {
  const hex = frame.map(b => b.toString(16).padStart(2, '0')).join('');
  const replyHex = await callNative<string>(
    'epson_snmp_ctrl',
    { host, frameHex: hex, port: 161, timeoutMs: readMs },
    async () => { throw new Error('Epson SNMP needs the desktop app.'); },
  );
  if (!replyHex) return new Uint8Array(0);
  return parseHex(replyHex);
}

/** Pull an IPv4 address out of a spooler port name ("192.168.1.50", "IP_10.0.0.7_1", …). */
export function hostFromPortName(port: string): string | null {
  const m = port.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  return m ? m[1] : null;
}

/** reinkpy D4Link.CMD_ENTER_D4 — ends with two bare "@EJL\n" lines, no ESC @. */
const D4_ENTER_FULL = [
  0x00, 0x00, 0x00, 0x1b, 0x01, 0x40, 0x45, 0x4a, 0x4c, 0x20, 0x31, 0x32, 0x38, 0x34, 0x2e, 0x34, 0x0a,
  0x40, 0x45, 0x4a, 0x4c, 0x0a, 0x40, 0x45, 0x4a, 0x4c, 0x0a,
];

/** 1284.4 packet: [psid][ssid][BE16 total length][credit][control] + payload. */
export function d4Packet(psid: number, ssid: number, payload: number[]): number[] {
  const len = 6 + payload.length;
  return [psid, ssid, (len >> 8) & 0xff, len & 0xff, 1, 0, ...payload];
}

/** One "EPSON-CTRL" channel packet (socket 2/2, credit 1). */
export function d4CtrlPacket(ctrlFrame: number[]): number[] {
  return d4Packet(2, 2, ctrlFrame);
}

/** The full-session step list: enter, Init(rev 0x20), OpenChannel(2,2), one packet per frame, Exit. */
export function buildD4SessionSteps(ctrlFrames: number[][], dataReadMs = 1200): EpsonScriptStep[] {
  return [
    { hex: hexOf(D4_ENTER_FULL), readMs: 400 },
    { hex: hexOf(d4Packet(0, 0, [0x00, 0x20])), readMs: 400 },
    { hex: hexOf(d4Packet(0, 0, [0x01, 0x02, 0x02, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00])), readMs: 400 },
    ...ctrlFrames.map(f => ({ hex: hexOf(d4CtrlPacket(f)), readMs: dataReadMs })),
    { hex: hexOf(d4Packet(0, 0, [0x08])), readMs: 120 },
  ];
}

export interface D4PacketInfo {
  psid: number;
  ssid: number;
  payload: number[];
}

/** Split a reply stream into 1284.4 packets using the length header. */
export function parseD4Packets(bytes: Uint8Array): D4PacketInfo[] {
  const out: D4PacketInfo[] = [];
  let i = 0;
  while (i + 6 <= bytes.length) {
    const psid = bytes[i];
    const ssid = bytes[i + 1];
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 6 || i + len > bytes.length) break;
    out.push({ psid, ssid, payload: [...bytes.subarray(i + 6, i + len)] });
    i += len;
  }
  return out;
}

/** Concatenate the payloads of every EPSON-CTRL (2/2) packet in the replies. */
export function extractD4CtrlPayloads(replies: Uint8Array[]): number[] {
  const out: number[] = [];
  for (const r of replies) {
    for (const p of parseD4Packets(r)) {
      if (p.psid === 2 && p.ssid === 2) out.push(...p.payload);
    }
  }
  return out;
}

/* ---------------- EEPROM access ("||" command family) ----------------- *
 * Wire format verified against epson_print_conf (Ircama, EUPL-1.2) and
 * reinkpy (AGPL, protocol cross-reference only): an EPSON-CTRL command
 * named "||" (0x7C 0x7C) whose payload is
 *   [readKey LE16]['A'|'B'][~cmd][rot(cmd)][addr LE16]        (read)
 *   [readKey LE16]['B'][~'B'][rot('B')][addr LE16][value]     (write)
 *   … + writeKey with every byte Caesar-shifted +1             (write)
 * Replies carry "EE:xxxxxx;" (4 hex address + 2 hex value) and ":OK;" /
 * ":NA;" status tokens. The golden sample frame from epson_print_conf
 * (7C 7C 10 00 49 08 42 BD 21 30 00 1A 42 73 62 6F 75 6A 67 70 — readKey
 * 73/8, write "Arantifo") is covered by the tests byte for byte.
 */

/** (c >> 1 & 0x7f) | (c << 7 & 0x80) — the rotate check byte epson_print_conf sends. */
function eepromRot(c: number): number {
  return ((c >> 1) & 0x7f) | ((c << 7) & 0x80);
}

/** writeKey bytes as they travel: each byte +1 (epson_print_conf `caesar`). */
export function caesarShift(key: string): number[] {
  return [...key].map(ch => {
    const b = ch.charCodeAt(0) & 0xff;
    return b === 0 ? 0 : (b + 1) & 0xff;
  });
}

/** The address bytes of a frame: little-endian, one byte on the old Stylus
 *  models (EWR rlen / wlen 1 — two would shift every field after it), two on
 *  everything else. */
function addressBytes(addr: number, width: number): number[] {
  return width === 1 ? [addr & 0xff] : [addr & 0xff, (addr >> 8) & 0xff];
}

/** Read frame for one EEPROM address. */
export function eepromReadFrame(readKey: readonly number[], addr: number, addrBytes: 1 | 2 = 2): number[] {
  const payload = [readKey[0] & 0xff, readKey[1] & 0xff, 0x41, (~0x41) & 0xff, eepromRot(0x41), ...addressBytes(addr, addrBytes)];
  return [0x7c, 0x7c, payload.length & 0xff, (payload.length >> 8) & 0xff, ...payload];
}

/** Write frame for one EEPROM address/value, authenticated by the model's writeKey. */
export function eepromWriteFrame(readKey: readonly number[], writeKey: string, addr: number, value: number, addrBytes: 1 | 2 = 2): number[] {
  const payload = [
    readKey[0] & 0xff, readKey[1] & 0xff,
    0x42, (~0x42) & 0xff, eepromRot(0x42),
    ...addressBytes(addr, addrBytes), value & 0xff,
    ...caesarShift(writeKey),
  ];
  return [0x7c, 0x7c, payload.length & 0xff, (payload.length >> 8) & 0xff, ...payload];
}

/** Keyed factory command — action byte plus its payload (EWR FactoryPacket):
 *  the head-cleaning levels and the ink charge travel this way (0x84). */
export function factoryCommandFrame(readKey: readonly number[], action: number, ...payload: number[]): number[] {
  const body = [readKey[0] & 0xff, readKey[1] & 0xff, action & 0xff, (~action) & 0xff, eepromRot(action), ...payload.map(p => p & 0xff)];
  return [0x7c, 0x7c, body.length & 0xff, (body.length >> 8) & 0xff, ...body];
}

export interface EepromReadResult {
  addr: number;
  value: number;
}

/** All "EE:aaaavv;" occurrences in a reply, in order (read answers; the
 *  address echo is big-endian and one byte wide on 1-byte-address models:
 *  "EE:aavv;"). */
export function parseEepromReads(bytes: Uint8Array): EepromReadResult[] {
  const text = new TextDecoder('latin1').decode(bytes);
  const out: EepromReadResult[] = [];
  const re = /EE:([0-9A-Fa-f]{6}|[0-9A-Fa-f]{4});?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ addr: parseInt(m[1].slice(0, -2), 16), value: parseInt(m[1].slice(-2), 16) });
  }
  return out;
}

/** Status tokens: ':OK;' count (write acknowledged) and ':NA;' count (denied). */
export function parseEepromStatus(bytes: Uint8Array): { ok: number; na: number } {
  const text = new TextDecoder('latin1').decode(bytes);
  return {
    ok: (text.match(/:OK;/g) ?? []).length,
    na: (text.match(/:NA;/g) ?? []).length,
  };
}

/**
 * Waste-ink counters are big-endian multi-byte values stored across the
 * model's oids (most significant byte LAST in oid order — epson_print_conf
 * joins the reversed hex strings). Percent = value / divider.
 */
export function wastePercent(values: Array<number | null | undefined>, divider: number): number | null {
  if (values.some(v => v === null || v === undefined)) return null;
  const hex = values.map(v => (v as number).toString(16).padStart(2, '0')).reverse().join('');
  return Math.round((parseInt(hex, 16) / divider) * 100) / 100;
}

/* ---------------- temporary "rw" reset (serial-authenticated) ---------- *
 * epson_print_conf temporary_reset_waste: the "rw" command carries
 * struct.pack('<H', 1) + sha1(serial). Only the serial is needed — no
 * read_key — so it works on firmware that locks the EEPROM interface
 * (L3250 class). The reset survives until the printer is power-cycled.
 */

/** SHA-1 digest of the serial (Web Crypto, 20 bytes). */
export async function sha1Bytes(text: string): Promise<number[]> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(digest)];
}

/** "rw" frame with a precomputed digest (mode byte 1 — must be 0x01 to work). */
export function rwResetFrame(digest: number[], mode = 1): number[] {
  const payload = [mode & 0xff, 0, ...digest];
  return [0x72, 0x77, payload.length & 0xff, (payload.length >> 8) & 0xff, ...payload];
}

/** Did the printer acknowledge an "rw" reset? Token "rw:01:OK;". */
export function parseRwReply(bytes: Uint8Array): { ok: boolean; text: string } {
  const text = new TextDecoder('latin1').decode(bytes);
  return { ok: /rw:\d+:OK;/.test(text), text };
}

/* ---------------- high-level one-click flows -------------------------- */

export type EpsonLogFn = (dir: 'tx' | 'rx' | 'info' | 'err', text: string) => void;

/** 'bare' = escputil-style packets straight after the D4 entry (default);
 *  'd4' = full IEEE 1284.4 handshake session for newer firmware;
 *  'snmp' = network path over UDP (needs `host`);
 *  'virtual' = the built-in virtual printer (printerSimulator.ts) — works
 *  in every shell, so the whole maintenance flow is demonstrable without
 *  hardware and testable end to end. */
export type EpsonTransport = 'bare' | 'd4' | 'snmp' | 'virtual';

/** Shared options for every high-level flow. */
export interface EpsonCtrlOptions {
  log?: EpsonLogFn;
  transport?: EpsonTransport;
  /** IP / hostname — required by (and only used for) the 'snmp' transport. */
  host?: string;
}

/** Send EPSON-CTRL frames through the chosen transport, return the combined reply bytes. */
async function ctrlExchange(
  printer: string, frames: number[][], transport: EpsonTransport, readMs: number, host?: string,
): Promise<Uint8Array> {
  if (transport === 'virtual' || isVirtualPrinter(printer)) {
    return epsonVirtualTransact(hexOf(frames.flat()), 12, printer);
  }
  if (transport === 'snmp') {
    if (!host) throw new Error('SNMP transport needs a printer IP address.');
    const out: number[] = [];
    for (const f of frames) out.push(...await epsonSnmpCtrl(host, f, Math.max(readMs, 1200)));
    return new Uint8Array(out);
  }
  if (transport === 'd4') {
    const replies = await epsonScript(printer, buildD4SessionSteps(frames, readMs));
    return new Uint8Array(extractD4CtrlPayloads(replies));
  }
  return epsonTransact(printer, hexOf([...D4_ENTER, ...frames.flat()]), Math.max(readMs, 1200));
}

export interface WasteReading {
  label: string;
  percent: number | null;
  /** Raw per-address values that fed the percentage, for the log card. */
  oids: number[];
}

export interface WasteReadResult {
  readings: WasteReading[];
  /** value per EEPROM address actually answered. */
  values: Map<number, number>;
  reply: Uint8Array;
  reads: EepromReadResult[];
}

/**
 * Read the waste-ink counters of one model in a single D4 session: build a
 * read frame for every unique counter address (main, borderless, third…), send
 * the D4 entry followed by all frames in one RAW job, then map "EE:" answers
 * back onto addresses. No state is modified.
 */
export async function epsonReadWaste(
  printer: string, model: EpsonModelEntry, opts: EpsonCtrlOptions = {},
): Promise<WasteReadResult> {
  const { log, transport = 'bare' } = opts;
  const counters = epsonWasteCounters(model);
  const oids = [...new Set(counters.flatMap(c => c.counter.oids))];
  // No counter known for the model (read-only entries): nothing to ask.
  if (oids.length === 0) return { readings: [], values: new Map(), reply: new Uint8Array(), reads: [] };
  const frames = oids.map(a => eepromReadFrame(model.readKey, a, model.addrBytes?.read ?? 2));
  log?.('tx', `EEPROM read ${oids.length} addresses (${transport}): ${hexOf(frames[0])}${oids.length > 1 ? ' +…' : ''}`);
  const reply = await ctrlExchange(printer, frames, transport, 1500, opts.host);
  log?.('rx', explainEpsonReply(reply));
  const reads = parseEepromReads(reply);
  const values = new Map<number, number>(reads.map(r => [r.addr, r.value]));
  const readings: WasteReading[] = counters.map(({ label, counter }) => ({
    label,
    percent: counterPercent(counter, counterValue(counter, a => values.get(a))),
    oids: counter.oids,
  }));
  return { readings, values, reply, reads };
}

/** One completion byte of the factory reset (model.resetCommit). */
export interface EepromCommitStep {
  addr: number;
  /** The byte read back after the counter writes; null when it did not answer. */
  before: number | null;
  /** before & mask — what the completion byte has to hold afterwards. */
  after: number;
  verified: boolean;
}

/**
 * Permanent waste-ink reset: write the model's factory map (rawReset —
 * counter bytes to 0 plus maintenance-level bytes back to 94) in one D4
 * session, then apply the model's completion bytes (resetCommit) when it has
 * any. Returns per-address acknowledgement; every write must answer ":OK;" and
 * every completion byte must read back as expected for success.
 */
export async function epsonResetWastePermanent(
  printer: string,
  model: EpsonModelEntry,
  opts: EpsonCtrlOptions = {},
): Promise<{ ok: boolean; okCount: number; naCount: number; total: number; reply: Uint8Array; commit: EepromCommitStep[] }> {
  const { log, transport = 'bare' } = opts;
  // Read-only models never write; nor does an address the write frame cannot name.
  const writeBytes = model.addrBytes?.write ?? 2;
  const entries = Object.entries(model.rawReset).map(([a, v]) => ({ addr: parseInt(a, 10), value: v }))
    .filter(e => Boolean(model.writeKey) && (writeBytes === 2 || e.addr <= 0xff));
  const frames = entries.map(e => eepromWriteFrame(model.readKey, model.writeKey, e.addr, e.value, writeBytes));
  log?.('tx', `EEPROM write ${entries.length} bytes (${transport}): ${hexOf(frames[0])}${entries.length > 1 ? ' +…' : ''}`);
  const reply = await ctrlExchange(printer, frames, transport, 1500, opts.host);
  log?.('rx', explainEpsonReply(reply));
  const { ok, na } = parseEepromStatus(reply);
  const written = entries.length > 0 && ok >= entries.length && na === 0;
  const commit: EepromCommitStep[] = [];
  // The completion step only makes sense after every counter write landed.
  if (written) {
    for (const [a, mask] of Object.entries(model.resetCommit ?? {})) {
      commit.push(await commitResetByte(printer, model, parseInt(a, 10), mask, transport, opts.host, log));
    }
  }
  return { ok: written && commit.every(c => c.verified), okCount: ok, naCount: na, total: entries.length, reply, commit };
}

/**
 * Completion byte (epson_print_conf _commit_waste_reset, EWR "close"): read
 * the byte again AFTER the counter writes — never a value cached before them —
 * clear the bits the mask does not keep and verify the result. Zeroing the
 * counters alone leaves the overflow flag set on some firmware (ET-2812 class),
 * so an ACK alone does not prove the step.
 */
async function commitResetByte(
  printer: string, model: EpsonModelEntry, addr: number, mask: number,
  transport: EpsonTransport, host: string | undefined, log: EpsonLogFn | undefined,
): Promise<EepromCommitStep> {
  const readBack = async (): Promise<number | null> => {
    const reply = await ctrlExchange(printer, [eepromReadFrame(model.readKey, addr, model.addrBytes?.read ?? 2)], transport, 1500, host);
    log?.('rx', `waste reset flag @${addr}: ${explainEpsonReply(reply)}`);
    return parseEepromReads(reply).find(r => r.addr === addr)?.value ?? null;
  };
  const before = await readBack();
  const step: EepromCommitStep = { addr, before, after: before === null ? 0 : before & mask, verified: false };
  if (before === null) return step;
  if (step.after !== before) {
    const reply = await ctrlExchange(printer, [eepromWriteFrame(model.readKey, model.writeKey, addr, step.after, model.addrBytes?.write ?? 2)], transport, 1500, host);
    log?.('rx', `waste reset commit @${addr} -> 0x${step.after.toString(16).padStart(2, '0')}: ${explainEpsonReply(reply)}`);
  }
  step.verified = await readBack() === step.after;
  return step;
}

/**
 * Temporary waste-ink reset ("rw", authenticated by SHA-1 of the serial).
 * Needs no model key; clears the error until the next power cycle. The
 * serial comes from the ST2 status block (plaintext) or the operator.
 */
export async function epsonResetWasteTemporary(
  printer: string,
  serial: string,
  opts: EpsonCtrlOptions = {},
): Promise<{ ok: boolean; reply: Uint8Array }> {
  const { log, transport = 'bare' } = opts;
  const digest = await sha1Bytes(serial);
  const frame = rwResetFrame(digest);
  log?.('tx', `rw temporary reset (${transport}): ${hexOf(frame)}`);
  const reply = await ctrlExchange(printer, [frame], transport, 1200, opts.host);
  log?.('rx', explainEpsonReply(reply));
  const { ok } = parseRwReply(reply);
  return { ok, reply };
}

/* ---------------- keyed factory command: cleaning levels ------------- *
 * EWR maintenance: a head cleaning at the model's own level, or the ink
 * charge ("power cleaning"), is the keyed factory command 0x84 with a
 * one-byte payload — the only form verified on hardware. The payload comes
 * from the model entry (EWR cleaning tables); a model that lists none, or
 * lists 0xFF (where nobody knows what it does), gets nothing.
 */
export type EpsonCleanAction = 'clean' | 'charge';

export interface FactoryCleanResult {
  /** The byte sent; null when the model has no payload for the request. */
  payload: number | null;
  /** The printer answered ":84:OK;". */
  accepted: boolean;
  reply: string;
  /** not-sent: no payload · refused: ":84:NA;" or no answer · done: seen busy, idle again ·
   *  never-started: idle all through the start window · error / silent / timed-out. */
  phase: 'not-sent' | 'refused' | 'done' | 'never-started' | 'error' | 'silent' | 'timed-out';
  seconds: number;
}

export async function epsonFactoryClean(
  printer: string,
  model: EpsonModelEntry,
  action: EpsonCleanAction,
  opts: EpsonCtrlOptions & {
    group?: 'all' | 'black' | 'color';
    level?: string;
    /** How long to wait for the printer to leave idle / to finish, and how often to ask. */
    startMs?: number;
    watchMs?: number;
    pollMs?: number;
    onProgress?: (status: string, seconds: number) => void;
  } = {},
): Promise<FactoryCleanResult> {
  const { log, transport = 'bare', group = 'all', level = 'normal' } = opts;
  const payload = cleaningPayload(model, action, group, level);
  if (payload === null) return { payload: null, accepted: false, reply: '', phase: 'not-sent', seconds: 0 };
  const frame = factoryCommandFrame(model.readKey, 0x84, payload);
  log?.('tx', `factory cleaning command 0x84, payload ${payload} (${transport}): ${hexOf(frame)}`);
  const started = Date.now();
  const replyBytes = await ctrlExchange(printer, [frame], transport, 1500, opts.host);
  const reply = new TextDecoder('latin1').decode(replyBytes);
  log?.('rx', explainEpsonReply(replyBytes));
  const accepted = /:84:OK;?/.test(reply);
  const base = { payload, accepted, reply };
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  if (!accepted) return { ...base, phase: 'refused', seconds: elapsed() };
  // Watched like EWR does: busy within the start window, idle again before the
  // end of the watch; three silent status reads in a row mean the printer is gone.
  const startMs = opts.startMs ?? 45_000;
  const watchMs = opts.watchMs ?? 600_000;
  const pollMs = opts.pollMs ?? 3_000;
  let sawBusy = false;
  let silent = 0;
  while (Date.now() - started < watchMs) {
    await new Promise(resolve => setTimeout(resolve, pollMs));
    const statusBytes = await ctrlExchange(printer, [epsonCtrlBytes('st', 1)], transport, 1200, opts.host);
    const st = parseSt2Status(statusBytes);
    const status = st?.status ?? '';
    if (!st) {
      silent += 1;
      if (silent >= 3) return { ...base, phase: 'silent', seconds: elapsed() };
      continue;
    }
    silent = 0;
    opts.onProgress?.(status, elapsed());
    if (/busy|printing|waiting|cleaning/i.test(status)) { sawBusy = true; continue; }
    if (/error/i.test(status)) return { ...base, phase: 'error', seconds: elapsed() };
    if (sawBusy) return { ...base, phase: 'done', seconds: elapsed() };
    if (Date.now() - started > startMs) return { ...base, phase: 'never-started', seconds: elapsed() };
  }
  return { ...base, phase: 'timed-out', seconds: elapsed() };
}

/* ---------------- EEPROM dump / backup / restore / stats ------------- */

/** Backup file shape — a plain JSON snapshot of EEPROM addresses. */
export interface EepromBackup {
  app: 'AnchorWorks';
  kind: 'epson-eeprom';
  model: string;
  savedAt: string;
  serial?: string;
  /** EEPROM address -> byte value (decimal). */
  values: Record<string, number>;
}

export function makeEepromBackup(model: string, values: Map<number, number>, serial?: string): EepromBackup {
  const out: Record<string, number> = {};
  for (const [a, v] of values) out[String(a)] = v;
  return { app: 'AnchorWorks', kind: 'epson-eeprom', model, savedAt: new Date().toISOString(), serial, values: out };
}

/** Validate and parse a backup file; throws with a readable reason. */
export function parseEepromBackup(text: string): EepromBackup {
  const data = JSON.parse(text) as Partial<EepromBackup>;
  if (data.app !== 'AnchorWorks' || data.kind !== 'epson-eeprom' || typeof data.values !== 'object' || data.values === null) {
    throw new Error('not an AnchorWorks EEPROM backup file');
  }
  if (!data.model || !lookupEpsonModel(data.model)) {
    throw new Error(`backup is for unknown model "${data.model}"`);
  }
  return data as EepromBackup;
}

/** The highest address a model's read frames can name: 0xFF with one address
 *  byte, else the database's memory limit, else everything. */
export function epsonReadLimit(model: EpsonModelEntry): number {
  if (model.addrBytes?.read === 1) return 0xff;
  return model.memHigh ?? 0xffff;
}

function reachable(model: EpsonModelEntry, a: number): boolean {
  return Number.isInteger(a) && a >= 0 && a <= epsonReadLimit(model);
}

/**
 * Addresses a backup should cover: counters and stats live in 0..511, plus
 * everything the model names when it sits higher — the reset map and its
 * completion byte, the counters, the statistics, the serial, the first-use
 * date, the fatal-error slots and the identity bytes (ET series keep the
 * serial near 1604, photo models the pads at 535) — within what the model's
 * read frames can reach.
 */
export function epsonBackupAddresses(model: EpsonModelEntry): number[] {
  const addrs = new Set<number>();
  for (let a = 0; a <= 511; a++) addrs.add(a);
  for (const a of Object.keys(model.rawReset)) addrs.add(parseInt(a, 10));
  for (const a of Object.keys(model.resetCommit ?? {})) addrs.add(parseInt(a, 10));
  for (const { counter } of epsonWasteCounters(model)) for (const a of counter.oids) addrs.add(a);
  for (const list of Object.values(model.stats ?? {})) for (const a of list) addrs.add(a);
  for (const a of protectedAddresses(model)) addrs.add(a);
  for (const a of model.firstUse ?? []) addrs.add(a);
  for (const slot of model.fatal ?? []) for (const a of slot.oids) addrs.add(a);
  for (const a of model.fatalLog ?? []) addrs.add(a);
  return [...addrs].filter(a => reachable(model, a)).sort((a, b) => a - b);
}

/**
 * Read a set of EEPROM addresses in chunks (one RAW job per chunk so the
 * spooler and the printer both breathe). The caller picks the addresses —
 * typically 0..511 (all counter/stats addresses live there) plus the
 * model's serial range when it sits higher.
 */
export async function epsonDumpEeprom(
  printer: string,
  model: EpsonModelEntry,
  addresses: number[],
  opts: EpsonCtrlOptions & { chunk?: number } = {},
): Promise<{ values: Map<number, number>; answered: number; requested: number }> {
  const transport = opts.transport ?? 'bare';
  const chunk = Math.min(Math.max(opts.chunk ?? 32, 1), 64);
  const values = new Map<number, number>();
  // An address the read frames cannot name is not asked for.
  const wanted = addresses.filter(a => reachable(model, a));
  const total = wanted.length;
  let done = 0;
  for (let i = 0; i < wanted.length; i += chunk) {
    const addrs = wanted.slice(i, i + chunk);
    const frames = addrs.map(a => eepromReadFrame(model.readKey, a, model.addrBytes?.read ?? 2));
    const reply = await ctrlExchange(printer, frames, transport, 1500, opts.host);
    for (const r of parseEepromReads(reply)) values.set(r.addr, r.value);
    done += addrs.length;
    opts.log?.('info', `dump ${done}/${total} — ${values.size} answered`);
  }
  return { values, answered: values.size, requested: total };
}

/** A byte a restore left alone, and why: the unit's own identity (serial,
 *  head ID, MAC, USB IDs — they belong to the printer, not to a backup; EWR
 *  never writes them either) or an address the model's write frame cannot name. */
export interface EepromRestoreSkip {
  addr: number;
  reason: 'identity' | 'unencodable';
}

/**
 * Restore a backup: write every byte back (chunked) except the unit's
 * identity. Only addresses in the file are touched; the writeKey comes from
 * the CURRENT model entry, so the backup's model must match what is selected.
 * A read-only model (no write key) throws before anything is sent.
 */
export async function epsonRestoreBackup(
  printer: string,
  model: EpsonModelEntry,
  backup: EepromBackup,
  opts: EpsonCtrlOptions & { chunk?: number } = {},
): Promise<{ ok: boolean; okCount: number; naCount: number; total: number; skipped: EepromRestoreSkip[] }> {
  if (!model.writeKey) throw new Error(`"${backup.model}" is a read-only model: the database has no write key for it.`);
  const transport = opts.transport ?? 'bare';
  const chunk = Math.min(Math.max(opts.chunk ?? 16, 1), 32);
  const writeBytes = model.addrBytes?.write ?? 2;
  const identity = new Set(protectedAddresses(model));
  const all = Object.entries(backup.values).map(([a, v]) => ({ addr: parseInt(a, 10), value: v & 0xff }));
  const skipped: EepromRestoreSkip[] = all
    .filter(e => identity.has(e.addr) || writeBytes === 1 && e.addr > 0xff)
    .map(e => ({ addr: e.addr, reason: identity.has(e.addr) ? 'identity' as const : 'unencodable' as const }));
  const entries = all.filter(e => !skipped.some(s => s.addr === e.addr));
  if (skipped.length) opts.log?.('info', `restore leaves ${skipped.filter(s => s.reason === 'identity').length} identity byte(s) and ${skipped.filter(s => s.reason === 'unencodable').length} unreachable byte(s) alone`);
  let okCount = 0, naCount = 0;
  for (let i = 0; i < entries.length; i += chunk) {
    const part = entries.slice(i, i + chunk);
    const frames = part.map(e => eepromWriteFrame(model.readKey, model.writeKey, e.addr, e.value, writeBytes));
    const reply = await ctrlExchange(printer, frames, transport, 1500, opts.host);
    const { ok, na } = parseEepromStatus(reply);
    okCount += ok; naCount += na;
    opts.log?.('info', `restore ${Math.min(i + chunk, entries.length)}/${entries.length} — OK ${okCount} · NA ${naCount}`);
  }
  return { ok: entries.length > 0 && okCount >= entries.length && naCount === 0, okCount, naCount, total: entries.length, skipped };
}

export interface EpsonStatReading {
  /** i18n key. */
  name: string;
  /** The counter; null when an address did not answer or the row is textual. */
  value: number | null;
  /** What the row shows instead of the number: a date, hex bytes, a MAC. */
  text?: string;
  /** A qualifier after the name ("printer · #1"). */
  detail?: string;
}

/** Epson's packed date — 7 bits year since 2000, 4 bits month, 5 bits day
 *  (epson_print_conf "First TI received time"); null when it is not a date. */
export function decodeEpsonDate(value: number): string | null {
  const year = 2000 + Math.floor(value / 512);
  const month = Math.floor((value % 512) / 32);
  const day = value % 32;
  if (month < 1 || month > 12 || day < 1 || day > 31 || year > 2150) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const hexBytes = (bytes: number[], sep = ' '): string => bytes.map(b => b.toString(16).padStart(2, '0').toUpperCase()).join(sep);

/** Big-endian counter across an address list: FIRST address = most
 *  significant byte (epson_print_conf get_stats shifts left through the
 *  list in order — the opposite of the waste counters). */
export function bigEndianValue(bytes: Array<number | undefined | null>): number | null {
  if (bytes.some(b => b === undefined || b === null)) return null;
  return (bytes as number[]).reduce((acc, b) => (acc << 8) + b, 0) >>> 0;
}

/** Little-endian counter across an address list (EWR report counters and
 *  fatal-error slots) — the opposite order of the stats tables. */
export function littleEndianValue(bytes: Array<number | undefined | null>): number | null {
  if (bytes.some(b => b === undefined || b === null)) return null;
  return (bytes as number[]).reduce((acc, b, i) => acc + b * 256 ** i, 0);
}

/**
 * Read the model's statistics counters (page counts, cleaning counts…) in one
 * exchange, then what the database knows besides them: the first-use date, the
 * last fatal errors, and the unit's identity bytes (head ID, MAC, USB ID) as
 * plain text. Counters are big-endian across their address list: the FIRST
 * address holds the most significant byte (epson_print_conf get_stats:
 * total = (total << 8) + byte — the opposite of the waste counters); the
 * EWR slots are little-endian.
 */
export async function epsonReadStats(
  printer: string,
  model: EpsonModelEntry,
  opts: EpsonCtrlOptions = {},
): Promise<EpsonStatReading[]> {
  const { log, transport = 'bare' } = opts;
  const stats = model.stats ?? {};
  const identity = model.identity ?? {};
  const lists: number[][] = [
    ...Object.values(stats),
    model.firstUse ?? [],
    ...(model.fatal ?? []).map(slot => slot.oids),
    model.fatalLog ?? [],
    identity.headId ?? [], identity.netId ?? [], identity.usbId ?? [],
  ];
  const allAddrs = [...new Set(lists.flat())].filter(a => reachable(model, a));
  if (allAddrs.length === 0) return [];
  const frames = allAddrs.map(a => eepromReadFrame(model.readKey, a, model.addrBytes?.read ?? 2));
  log?.('tx', `EEPROM read ${allAddrs.length} addresses (${transport})`);
  const reply = await ctrlExchange(printer, frames, transport, 1500, opts.host);
  log?.('rx', explainEpsonReply(reply));
  const values = new Map<number, number>(parseEepromReads(reply).map(r => [r.addr, r.value]));
  const bytes = (addrs: number[]) => addrs.map(a => values.get(a));
  const text = (addrs: number[], sep = ' '): string | undefined =>
    (addrs.some(a => values.get(a) === undefined) ? undefined : hexBytes(addrs.map(a => values.get(a)!), sep));
  const out: EpsonStatReading[] = Object.entries(stats).map(([name, addrs]) => {
    const value = bigEndianValue(addrs.map(a => values.get(a)));
    // A packed Epson date among the stats reads as a date.
    const date = value !== null && /first (use|ti received) (date|time)/i.test(name) ? decodeEpsonDate(value) : null;
    return { name, value, text: date ?? undefined };
  });
  if (model.firstUse) {
    const value = bigEndianValue(bytes(model.firstUse));
    out.push({ name: 'First use date', value, text: value === null ? undefined : decodeEpsonDate(value) ?? undefined });
  }
  for (const slot of model.fatal ?? []) {
    const code = littleEndianValue(bytes(slot.oids));
    out.push({ name: 'Last fatal error', detail: `${slot.kind} · #${slot.slot}`, value: code, text: code === null ? undefined : `0x${code.toString(16).padStart(slot.oids.length * 2, '0').toUpperCase()}` });
  }
  if (model.fatalLog) out.push({ name: 'Fatal error log', value: null, text: text(model.fatalLog) });
  if (identity.headId) out.push({ name: 'Head ID', value: null, text: text(identity.headId) });
  if (identity.netId) out.push({ name: 'MAC address', value: null, text: text(identity.netId, '-') });
  if (identity.usbId) out.push({ name: 'USB ID', value: null, text: text(identity.usbId) });
  return out;
}

/* ---------------- cartridge chips / firmware / identity --------------- *
 * The "ii" command reads the cartridge chips, "vi" the firmware version,
 * "di" the IEEE-1284 device ID — all plain EPSON-CTRL frames that work
 * over any transport. Reply framing per epson_print_conf
 * (get_cartridge_information / get_firmware_version / get_device_identification).
 */

/** "ii" query for one cartridge slot (1–8): 'ii' + LE16 + [1, slot]. */
export function buildCartridgeQuery(slot: number): number[] {
  return [0x69, 0x69, 0x02, 0x00, 0x01, slot & 0xff];
}

/** "vi" firmware version query: 'vi' + LE16 + [0]. */
export function buildVersionQuery(): number[] {
  return [0x76, 0x69, 0x01, 0x00, 0x00];
}

/** "di" device identification query: 'di' + LE16 + [1]. */
export function buildDeviceIdQuery(): number[] {
  return [0x64, 0x69, 0x01, 0x00, 0x01];
}

/** Chip → cartridge colour (epson_print_conf CARTRIDGE_TYPE). */
const CARTRIDGE_TYPE_IDS: Record<number, string> = {
  1811: 'Black', 1812: 'Cyan', 1813: 'Magenta', 1814: 'Yellow', // T18xx / 18XL
  711: 'Black', 712: 'Cyan', 713: 'Magenta', 714: 'Yellow', // T7xx
  10332: 'Black', 10360: 'Cyan', 10361: 'Magenta', 10362: 'Yellow', // 603XL
};

export type CartridgeRecord =
  | {
    kind: 'cartridge';
    slot: number;
    color: string;
    /** Chip ink quantity in the printer's own units (IQT). */
    inkQuantity: number;
    productionYear?: number;
    productionMonth?: number;
    /** Chip serial / data field (SID). */
    data?: string;
    manufacturer?: string;
  }
  | { kind: 'empty' }
  | { kind: 'unknown'; typeCode: string };

function parseCartridgeSegment(segment: string, slot: number): CartridgeRecord | null {
  const fields: Record<string, string> = {};
  for (const part of segment.split(';')) {
    const at = part.indexOf(':');
    if (at > 0) fields[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  if (fields.II === undefined) return null;
  if (fields.II === '00') return { kind: 'empty' };
  if (fields.II !== '03') return { kind: 'unknown', typeCode: fields.II };
  const ic1 = fields.IC1 !== undefined ? parseInt(fields.IC1, 16) : NaN;
  const pdy = fields.PDY !== undefined ? parseInt(fields.PDY, 16) : NaN;
  return {
    kind: 'cartridge',
    slot,
    color: Number.isFinite(ic1)
      ? CARTRIDGE_TYPE_IDS[ic1] ?? `chip 0x${fields.IC1}`
      : 'cartridge',
    inkQuantity: fields.IQT !== undefined && /^[0-9A-Fa-f]+$/.test(fields.IQT) ? parseInt(fields.IQT, 16) : 0,
    productionYear: Number.isFinite(pdy) ? pdy + (pdy > 80 ? 1900 : 2000) : undefined,
    productionMonth: fields.PDM !== undefined && /^[0-9A-Fa-f]+$/.test(fields.PDM) ? parseInt(fields.PDM, 16) : undefined,
    data: fields.SID || undefined,
    manufacturer: fields.LOG || undefined,
  };
}

/** Parse one "@BDC PS\r\n…" cartridge reply (or null when it is not one). */
export function parseCartridgeReply(bytes: Uint8Array, slot = 1): CartridgeRecord | null {
  const text = new TextDecoder('latin1').decode(bytes);
  const at = text.indexOf('@BDC PS\r\n');
  if (at < 0) return null;
  return parseCartridgeSegment(text.slice(at + 9).replace(/[\s;]+$/, ''), slot);
}

/** Parse a stream of concatenated "@BDC PS\r\n…" records into per-slot
 *  results, numbering slots by position (1, 2, …). No production flow
 *  feeds it today — epsonReadCartridges exchanges one frame per slot —
 *  but the wire shape is real: several replies can arrive in one read. */
export function parseCartridgeReplies(bytes: Uint8Array): CartridgeRecord[] {
  const text = new TextDecoder('latin1').decode(bytes);
  const first = text.indexOf('@BDC PS\r\n');
  if (first < 0) return [];
  const out: CartridgeRecord[] = [];
  let slot = 1;
  for (const segment of text.slice(first).split('@BDC PS\r\n')) {
    if (segment.trim() === '') continue;
    const rec = parseCartridgeSegment(segment.replace(/[\s;]+$/, ''), slot++);
    if (rec) out.push(rec);
  }
  return out;
}

/** "vi" reply → firmware code + build date (epson_print_conf date math). */
export function parseFirmwareReply(bytes: Uint8Array): { code: string; date: string } | null {
  const text = new TextDecoder('latin1').decode(bytes);
  const m = text.match(/vi:00:(.{6})/);
  if (!m) return null;
  const f = m[1];
  const day = parseInt(f.slice(2, 4), 10);
  const year = f.charCodeAt(4) + 1945;
  const month = parseInt(f.slice(5), 16);
  // Out-of-range day/month means the code is not really a date — show the
  // bare code rather than an impossible date (upstream falls back the same
  // way when datetime() rejects the tuple).
  const plausible = Number.isFinite(day) && day >= 1 && day <= 31 && Number.isFinite(month) && month >= 1 && month <= 12;
  if (!plausible) return { code: f, date: '' };
  return { code: f, date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}

/** Strip trailing NUL padding without regex control escapes. */
function trimTrailingNul(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 0) end--;
  return s.slice(0, end);
}

/** "di" reply → the IEEE-1284 identification string (MFG/MDL/CLS…). */
export function parseDeviceIdReply(bytes: Uint8Array): string | null {
  const text = trimTrailingNul(new TextDecoder('latin1').decode(bytes));
  const at = text.indexOf('@EJL ID');
  if (at >= 0) return text.slice(at + 7).replace(/^[\r\n\s]+/, '').trim() || null;
  if (/MFG:|MDL:|CLS:/.test(text)) return text.trim();
  return null;
}

/**
 * Scan cartridge slots 1..8 sequentially, stopping at the first empty or
 * unanswered slot. Deliberately more conservative than epson_print_conf's
 * get_cartridge_information, which keeps scanning past empty and unknown
 * slots; on desktop-inkjet carriages a gap almost always means "no more
 * slots", and stopping saves up to seven timeout round-trips.
 */
export async function epsonReadCartridges(
  printer: string,
  opts: EpsonCtrlOptions = {},
): Promise<CartridgeRecord[]> {
  const { log, transport = 'bare' } = opts;
  const out: CartridgeRecord[] = [];
  for (let slot = 1; slot <= 8; slot++) {
    const frame = buildCartridgeQuery(slot);
    log?.('tx', `ii slot ${slot}`);
    const reply = await ctrlExchange(printer, [frame], transport, 1000, opts.host);
    log?.('rx', explainEpsonReply(reply));
    const rec = parseCartridgeReply(reply, slot);
    if (!rec || rec.kind === 'empty') break;
    out.push(rec);
    if (rec.kind === 'unknown') break;
  }
  return out;
}

/**
 * Guess the database model name from what the spooler and the printer
 * themselves report: the "MDL:" field of an @EJL ID reply first (most
 * precise), then the Windows printer name ("EPSON ET-2720 Series").
 * A name only counts as a whole word — "L3250" matches "EPSON L3250 Series"
 * but "T50" never matches inside "ET-2500" — and the longest match wins so
 * "Stylus Photo PX720WD" beats "PX720WD".
 */
export function guessEpsonModel(printerName: string, identity = ''): string | null {
  const names = epsonModelNames();
  const longestWordHit = (hay: string): string | null => {
    let best: string | null = null;
    for (const n of names) {
      if (n.length < 3 || (best !== null && n.length <= best.length)) continue;
      const needle = n.toLowerCase();
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
        const before = at > 0 ? hay[at - 1] : '';
        const after = hay[at + needle.length] ?? '';
        if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) { best = n; break; }
      }
    }
    return best;
  };
  const mdl = identity.match(/MDL:([^;]+)/i)?.[1]?.trim().replace(/\s+Series$/i, '');
  const hit = longestWordHit((mdl ?? '').toLowerCase()) ?? longestWordHit(printerName.toLowerCase());
  return hit;
}

/** Maintenance actions. `documented` = part of public ESC/P2 reference;
 *  `experimental` = command family known, exact reply/behaviour varies
 *  between model generations — sent at the operator's own judgement. */
export const EPSON_ACTIONS: EpsonAction[] = [
  {
    id: 'init',
    label: 'Initialize (ESC @)',
    hex: '1b 40',
    description: 'Software initialize — resets the interface buffer. The safest first test that a RAW channel works.',
    safety: 'documented',
    expectsReply: false,
  },
  {
    id: 'clean-basic',
    label: 'Head cleaning (normal)',
    hex: buildRemoteCommand('CH', 0, 0),
    description: 'escputil REMOTE1 "CH" head-cleaning request (gutenprint). Prints nothing; the printer runs its cleaning cycle. Classic Stylus protocol — newer ET/XP models may need the D4 variant from the workbench.',
    safety: 'documented',
    expectsReply: false,
  },
  {
    id: 'clean-d4',
    label: 'Head cleaning (D4 mode)',
    hex: buildD4Command('CH', 0, 0),
    description: 'Same CH command wrapped for new-generation printers: IEEE 1284.4 entry (@EJL 1284.4) then the bare EPSON-CTRL packet — the transport reinkpy/ez-reset use.',
    safety: 'documented',
    expectsReply: false,
  },
  {
    id: 'nozzle',
    label: 'Nozzle check',
    hex: buildRemoteCommand('VI', 0, 0),
    description: 'escputil "VI" nozzle-check request (classic models). Prints the diagnostic grid so clogged nozzles show up.',
    safety: 'documented',
    expectsReply: false,
  },
  {
    id: 'identify',
    label: 'Identify (@EJL ID)',
    hex: buildEjlIdRequest(),
    description: 'IEEE-1284-style identity request (escputil). A reply starting "@EJL ID" names the model family — proves the bidirectional channel and identifies the machine.',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'status-st2',
    label: 'Status + ink + maintenance box (ST2)',
    hex: buildD4Command('st', 1),
    description: 'New-generation status request ("st\\1\\0\\1"). A "\\0@BDC ST2" reply decodes into status, errors, per-colour ink levels, maintenance-box state, serial and page counters — shown as a card when it parses.',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'status-old',
    label: 'Ink levels (classic ST)',
    hex: buildRemoteCommand('ST', 0, 1),
    description: 'escputil "ST 0 1" status/ink request for classic Stylus models. Reply "IQ:" groups decode into per-cartridge percentages.',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'cartridge-chip',
    label: 'Cartridge chip (ii)',
    hex: buildD4Command('ii', 1, 1),
    description: 'EPSON-CTRL "ii" query for slot 1: chip ink quantity, production date and chip data. The card decodes it; empty slots answer II:00.',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'firmware',
    label: 'Firmware version (vi)',
    hex: buildD4Command('vi', 0),
    description: 'EPSON-CTRL "vi" query — firmware code plus its build date (date math per epson_print_conf).',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'device-id',
    label: 'Device ID (di)',
    hex: buildD4Command('di', 1),
    description: 'EPSON-CTRL "di" query returning the IEEE-1284 identification string (MFG/MDL/CLS) — richer than the raw @EJL probe and it feeds the model guess.',
    safety: 'documented',
    expectsReply: true,
  },
  {
    id: 'test-text',
    label: 'Test print (text)',
    hex: '1b 40 41 6e 63 68 6f 72 57 6f 72 6b 73 20 74 65 73 74 20 30 31 32 33 34 35 36 37 38 39 20 0c',
    description: 'Initializes, prints one line of text ("AnchorWorks test 0123456789"), then a form feed (0c) ejects the page. Verifies the whole path with paper.',
    safety: 'documented',
    expectsReply: false,
  },
];

/**
 * Community maintenance templates for the custom workbench. Counter
 * resets (waste ink / maintenance box) are MODEL-SPECIFIC — the correct
 * sequence depends on the machine generation and often a handshake the
 * vendor tools implement. We ship placeholders + guidance instead of a
 * wrong guess: paste the sequence for YOUR model from the community
 * tool you trust, review the hex, then send.
 */
export interface EpsonTemplate {
  id: string;
  label: string;
  hex: string;
  description: string;
}

export const EPSON_TEMPLATES: EpsonTemplate[] = [
  {
    id: 'blank',
    label: '— empty —',
    hex: '',
    description: '',
  },
  {
    id: 'sniff-status',
    label: 'Status probe (ESC @ + DLE DC4)',
    hex: '1b 40 10 04 01',
    description: 'Bidirectional-channel probe: initialize, then ask for a real-time status byte.',
  },
  {
    id: 'remote-ch-d4',
    label: 'Remote CH — D4 mode (escputil)',
    hex: buildD4Command('CH', 0, 0),
    description: 'Head cleaning for new-generation models: IEEE 1284.4 entry + bare EPSON-CTRL packet (escputil new-printer mode).',
  },
  {
    id: 'remote-vi-d4',
    label: 'Nozzle check — D4 mode (escputil)',
    hex: buildD4Command('VI', 0, 0),
    description: 'Nozzle-check request for new-generation models (escputil new-printer mode).',
  },
  {
    id: 'remote-st-d4',
    label: 'Status ST — D4 mode (escputil)',
    hex: buildD4Command('ST', 0, 1),
    description: 'Classic ST status request wrapped for D4 printers — reply carries IQ: ink groups on models that speak the old protocol.',
  },
];

/* ------------------------------------------------------------------ *
 * Persisted preferences — which printer, last custom command.
 */

export interface EpsonPrefs {
  printer: string;
  lastCustomHex: string;
  /** Last selected model in the waste-counter section. */
  model?: string;
  /** Last known serial (from ST2 or typed) for the rw temporary reset. */
  serial?: string;
  /** 'bare' (escputil-style), 'd4' (full 1284.4 handshake) or 'snmp'
   *  (network, needs the `host` field below). */
  transport?: EpsonTransport;
  /** Printer IP/hostname for the SNMP network transport. */
  host?: string;
}

const PREFS_KEY = 'vector.epson.prefs';

export function loadEpsonPrefs(): Partial<EpsonPrefs> {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as Partial<EpsonPrefs>) : {};
  } catch {
    return {};
  }
}

export function saveEpsonPrefs(prefs: Partial<EpsonPrefs>): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadEpsonPrefs(), ...prefs }));
  } catch { /* storage unavailable — prefs are a convenience */ }
}
