/**
 * Connecting a cutter — the decisions, without the I/O.
 *
 * Most Chinese HP-GL cutters (a CH340 USB-serial adapter behind Roland
 * firmware) never answer a status query, so "is it connected?" cannot be
 * read off the line: the port opens at any baud, writes succeed whether or
 * not the machine understands them, and `OI;` / `OH;` come back empty. What
 * an operator can always see is the carriage MOVING. So a connection is
 * only called verified once something proved it: the machine answered, or
 * the operator saw the head move on request.
 *
 * Everything here is pure: baud defaults, which port to try, the nudge
 * snippet, how a reply reads, and the state machine `plotterConnectSession`
 * drives. The session module owns the link; this one owns the reasoning.
 */

import type { NativeSerialPort } from './plotter';
import type { SnippetLang } from './dmpl';
import { chipForPort, chipForVidPid, type ChipInfo } from './plotterIdentify';
import { getMachineProfile } from './machineProfiles';

/** The rate nearly every HP-GL vinyl cutter speaks (the app's own baud
 *  tooltip says so; the old dialog default of 115200 was grbl's). */
export const HPGL_DEFAULT_BAUD = 9600;
/** grbl boards, virtually without exception (CP2102 / STM32 CDC adapters). */
export const GRBL_DEFAULT_BAUD = 115200;

/** Rates worth trying, best first, when a cutter stays silent: the two
 *  clone defaults, then what brand machines and faster clones use, then the
 *  old pen-plotter rates. */
export const CUTTER_BAUD_LADDER = [9600, 19200, 38400, 57600, 115200, 4800, 2400] as const;

/** Baud for a format / profile: the profile's own rate, else the format's. */
export function defaultBaudFor(format: 'gcode' | 'hpgl', profileId?: string): number {
  return getMachineProfile(profileId)?.baud ?? (format === 'gcode' ? GRBL_DEFAULT_BAUD : HPGL_DEFAULT_BAUD);
}

/**
 * Baud to start a session with. A rate the operator picked themselves is
 * kept whatever it is. One saved by an older build is not: before 0.22 the
 * dialog defaulted to 115200 for every machine, so an HP-GL setup that still
 * carries exactly that number (and no profile that asks for it) is almost
 * certainly the old default rather than a choice — and a clone spoken to at
 * 115200 simply stays silent. Anything else saved is honoured.
 */
export function initialBaud(
  saved: number | undefined,
  ctx: { format: 'gcode' | 'hpgl'; profileId?: string; manual?: boolean },
): number {
  const fallback = defaultBaudFor(ctx.format, ctx.profileId);
  if (saved === undefined || !Number.isFinite(saved) || saved <= 0) return fallback;
  if (ctx.manual) return saved;
  const legacyDefault = saved === GRBL_DEFAULT_BAUD && ctx.format === 'hpgl' && defaultBaudFor('hpgl', ctx.profileId) !== GRBL_DEFAULT_BAUD;
  return legacyDefault ? fallback : saved;
}

/** Why the one-click connect picked a port — said out loud in the UI. */
export type PortChoiceReason = 'last-used' | 'cutter-adapter' | 'only-usb' | 'only-port';

export interface PortChoice {
  path: string;
  reason: PortChoiceReason;
  chip: ChipInfo | null;
}

/**
 * The port "Connect" opens without asking, or null when the list gives no
 * single answer (several candidates and nothing to prefer one by — the
 * operator picks). Order of trust: the port that worked last time, then a
 * port behind a cutter-typical USB-serial chip (CH340 family), then the one
 * USB port, then the one port of any kind.
 */
export function chooseConnectPort(ports: readonly NativeSerialPort[], lastPort: string | null | undefined): PortChoice | null {
  if (ports.length === 0) return null;
  if (lastPort) {
    const last = ports.find(p => p.path === lastPort);
    if (last) return { path: last.path, reason: 'last-used', chip: chipForPort(last) };
  }
  const cutters = ports.filter(p => chipForPort(p)?.likelihood === 'high');
  if (cutters.length > 0) {
    const port = [...cutters].sort((a, b) => a.path.localeCompare(b.path))[0];
    return { path: port.path, reason: 'cutter-adapter', chip: chipForPort(port) };
  }
  const usb = ports.filter(p => p.kind === 'usb');
  if (usb.length === 1) return { path: usb[0].path, reason: 'only-usb', chip: chipForPort(usb[0]) };
  if (ports.length === 1) return { path: ports[0].path, reason: 'only-port', chip: chipForPort(ports[0]) };
  return null;
}

/**
 * Profile to assume for a port nobody has named a machine for: a cutter-
 * typical adapter (CH340 / CH9102 / CH549) is the classic Chinese clone
 * cable, so the Roland-compatible profile is the right starting point.
 * Anything else — null: no guess.
 */
export function suggestProfileForPort(port: Pick<NativeSerialPort, 'vid' | 'pid'> | null | undefined): string | null {
  return port && chipForVidPid(port.vid, port.pid)?.likelihood === 'high' ? 'china-clone' : null;
}

/** Plotter units per mm / inch in the HP-GL stream. */
const HPGL_UNITS_PER: Record<'mm' | 'in', number> = { mm: 40, in: 1016 };

/**
 * The "does it move?" nudge: from the origin, three millimetres out along X
 * and straight back to the origin. Three millimetres is plainly visible and
 * audible, and small enough that a carriage parked against an end stop loses
 * nothing that matters. Y is left alone on purpose — feeding media and
 * pulling it back is where cheap cutters mis-track.
 *
 * Absolute and non-negative, `PU`/`PA` only. The obvious `PR120,0;PR-120,0;`
 * has two ways to fail on the very boards this is for: some Chinese boards
 * ignore `PR`, others reject negative coordinates (FlatCraft's HP-GL notes,
 * London Hackspace / InkCut field reports) — the worst case being a head that
 * moves out and never comes back, putting the next job 3 mm off. Every
 * Artcut-class clone moves on `PA`. It starts at 0,0: the origin the operator
 * just set, which is where the head is — so that first statement moves
 * nothing in the normal flow, and shows where the machine thinks its origin
 * is when none was set.
 *
 * DM/PL (`lang` 'dmpl') says the same with `;:A` and `U` moves: absolute,
 * non-negative, no relative mode — and `;:A` first, because a jog may have
 * left the board in `I`.
 */
export function buildNudge(lang: SnippetLang, unit: 'mm' | 'in', mm = 3): string {
  const dist = Math.round((unit === 'mm' ? mm : mm / 25.4) * HPGL_UNITS_PER[unit]);
  if (lang === 'dmpl') return `;:A\nU 0,0\nU ${dist},0\nU 0,0`;
  if (lang === 'hpgl') {
    return `PU;PA0,0;PA${dist},0;PA0,0;`;
  }
  const d = (unit === 'mm' ? mm : mm / 25.4).toFixed(2);
  const modal = unit === 'mm' ? 'G21' : 'G20';
  return `$J=G91 ${modal} X${d} F3000\n$J=G91 ${modal} X-${d} F3000`;
}

/** What the machine said to the connect probe. */
export type ReplyQuality =
  /** Nothing came back — normal for a Chinese clone, fatal to nothing. */
  | 'none'
  /** A well-formed answer (HP-GL `OH;` limits / grbl `$130` value). */
  | 'clean'
  /** Bytes arrived but no usable answer — the usual face of a wrong baud. */
  | 'unclear';

/** Decide what a reply to the working-area probe means. */
export function classifyReply(reply: string, format: 'gcode' | 'hpgl'): ReplyQuality {
  const text = reply.trim();
  if (!text) return 'none';
  if (format === 'gcode') {
    // $130 answers with its setting line (`[130:400.000]`), then `ok`.
    if (text.split(/[\r\n]+/).some(line => /^\[\d+:-?\d+(?:\.\d+)?\]/.test(line.trim()))) return 'clean';
    return 'unclear';
  }
  // HP-GL OH;: four numbers on one closed line (an echoed "OH;" may lead).
  // ETX terminates a reply on a few cutters, like a line break.
  const lines = text.replaceAll('\x03', '\n').split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
  const last = lines[lines.length - 1] ?? '';
  return /^(?:OH;)?\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*$/i.test(last)
    ? 'clean'
    : 'unclear';
}

/* ------------------------------------------------------------------ *
 * Connection state machine
 *
 *   idle ──connecting──▶ connecting ──opened──▶ open ──probed clean──▶ verified
 *                                                   │ probed none/unclear  ▲
 *                                                   └──nudge confirmed─────┘
 *   any ──closed──▶ idle        any ──failed──▶ error
 *
 * `open` is the honest state of a silent clone: the port is ours, nothing
 * has proved the machine is listening. Nothing is blocked in it — a job
 * may be sent (it will prove the link by moving, or not) — but the UI says
 * so and offers the nudge.
 * ------------------------------------------------------------------ */

export type ConnectPhase = 'idle' | 'connecting' | 'open' | 'verified' | 'error';

export type NudgeState = 'none' | 'sent' | 'confirmed' | 'failed';

export interface ConnectState {
  phase: ConnectPhase;
  /** Port the state is about ('' = none / the browser's chooser). */
  port: string;
  baud: number;
  /** Opened without the operator asking (auto-reconnect when the dialog opens). */
  auto: boolean;
  simulated: boolean;
  reply: ReplyQuality;
  nudge: NudgeState;
  /** Error text while `phase === 'error'`. */
  detail: string;
}

export const initialConnectState: ConnectState = {
  phase: 'idle', port: '', baud: 0, auto: false, simulated: false, reply: 'none', nudge: 'none', detail: '',
};

export type ConnectAction =
  | { type: 'connecting'; port: string; baud: number; auto: boolean }
  | { type: 'opened'; port: string; baud: number; simulated: boolean }
  | { type: 'probed'; reply: ReplyQuality }
  | { type: 'nudge-sent' }
  | { type: 'nudge-confirmed' }
  | { type: 'nudge-failed' }
  | { type: 'closed' }
  /** The attempt itself ended without a link (a dismissed chooser, nothing
   *  to open): straight back to idle, even from `connecting` — unlike a
   *  `closed` event, which may be the previous link's teardown and is
   *  ignored while a new attempt is under way. */
  | { type: 'aborted' }
  | { type: 'failed'; detail: string };

export function connectReducer(state: ConnectState, action: ConnectAction): ConnectState {
  switch (action.type) {
    case 'connecting':
      return { ...initialConnectState, phase: 'connecting', port: action.port, baud: action.baud, auto: action.auto };
    case 'opened':
      return { ...state, phase: 'open', port: action.port, baud: action.baud, simulated: action.simulated, reply: 'none', nudge: 'none', detail: '' };
    case 'probed': {
      if (state.phase !== 'open' && state.phase !== 'verified') return state;
      return { ...state, phase: action.reply === 'clean' ? 'verified' : 'open', reply: action.reply };
    }
    case 'nudge-sent':
      return state.phase === 'open' || state.phase === 'verified' ? { ...state, nudge: 'sent' } : state;
    case 'nudge-confirmed':
      return (state.phase === 'open' || state.phase === 'verified') && state.nudge === 'sent'
        ? { ...state, phase: 'verified', nudge: 'confirmed' }
        : state;
    case 'nudge-failed':
      return state.nudge === 'sent' ? { ...state, nudge: 'failed' } : state;
    case 'closed':
      return state.phase === 'connecting' ? state : initialConnectState;
    case 'aborted':
      return initialConnectState;
    case 'failed':
      return { ...initialConnectState, phase: 'error', port: state.port, baud: state.baud, auto: state.auto, detail: action.detail };
    default:
      return state;
  }
}

/** True once something proved the machine is listening. */
export const linkVerified = (state: ConnectState): boolean => state.phase === 'verified';

/** Rates still worth trying from the ladder (the current one first, then the rest). */
export function baudsToTry(current: number): number[] {
  return [...new Set([current, ...CUTTER_BAUD_LADDER])].filter(b => Number.isFinite(b) && b > 0);
}
