/**
 * DM/PL — Houston Instruments' "Digital Microprocessor Plotter Language",
 * the other language Chinese cutter boards speak (Refine RH360 and Vevor
 * KH-870 only understand it; Jinka, Creation, Liyu and the MH family take
 * either). It is not HP-GL: no semicolons, single-letter commands, and a
 * `;:` command header.
 *
 * What Anchorworks writes follows the three working sources rather than the
 * 1980s pen-plotter spec — InkCut's dmpl.py (one `U x,y ` / `D x,y ` per
 * point), EAGLE's HIDMP driver (`;:H A EC1` init, `U %d,%d\n` moves, `P0 @`
 * reset) and the captures from Chinese boards (FlatCraft's research: Vevor
 * KH-870 `;:H A L0 ECN U … @`, 0.025 mm steps, `;:H` makes the current head
 * position the origin, `V` ignored; Refine RH360 `ECN`, DM/PL only):
 *
 *   ;:H A L0 ECN    command header — H: the origin becomes where the blade
 *                   is now, A: absolute coordinates, L0: solid line,
 *                   ECN: no pen carousel
 *   U x,y           move with the tool up (relative after `I`)
 *   D x,y           move with the tool down
 *   BP n / V n / P n  blade pressure / speed / pen (classic DM/PL — read
 *                   here, never written: no Chinese board is documented to
 *                   honour them, force and speed are set on the panel)
 *   @               end of plot
 *
 * Steps are 0.025 mm — 40 per mm, 1016 per inch, the same as HP-GL plotter
 * units. Nothing here has run on a DM/PL board yet (0.22.0): the output is
 * built from those documents and labelled unverified wherever the UI shows it.
 *
 * This module is the single lexer; the generator (plotter.ts), the
 * explanation / lint / replay engine (hpglDebug.ts), the dry run
 * (plotterCalibration.ts) and the virtual plotter (plotterSimulator.ts) all
 * read DM/PL through it, so they cannot disagree about what a job does.
 */

import type { OutputFormat } from './hpglDebug';

/** DM/PL steps per mm (0.025 mm) and per inch. */
export const DMPL_UNITS_PER_MM = 40;
export const DMPL_UNITS_PER_IN = 1016;

/** The command header Anchorworks writes. */
export const DMPL_INIT = ';: A L0 ECN';
/** The same with `H`: the origin becomes the blade's current position. */
export const DMPL_INIT_HOME = ';:H A L0 ECN';

/** True for DM/PL text: the `;:` command header — the one thing HP-GL
 *  never starts with — or a bare `U x,y` / `D x,y` move, which HP-GL never
 *  has either (its moves are PU / PD / PA / PR, two letters). */
export function isDmpl(code: string): boolean {
  return /^\s*;:/.test(code) || /(^|[\s;])[UD]\s*[-+]?\d+\s*,\s*[-+]?\d+/.test(code);
}

export type DmplToken =
  /** The `;:` command header. */
  | { kind: 'header'; raw: string }
  /** `H` — origin := current head position (on the boards in the captures). */
  | { kind: 'home'; raw: string }
  /** `A` absolute / `I` relative coordinates from here on. */
  | { kind: 'mode'; absolute: boolean; raw: string }
  /** `U` / `D` with its coordinate pairs; `down: null` = bare coordinates
   *  continuing the previous move. */
  | { kind: 'move'; down: boolean | null; args: number[]; raw: string }
  | { kind: 'force'; value: number; raw: string }
  | { kind: 'speed'; value: number; raw: string }
  | { kind: 'pen'; value: number; raw: string }
  /** `@` — end of plot. */
  | { kind: 'end'; raw: string }
  /** Any other command (L0, ECN, CS…) — no effect on a cutter. */
  | { kind: 'other'; name: string; raw: string };

/** DM/PL commands with no effect on a cut; anything else is flagged by the linter. */
export const DMPL_SILENT = new Set([
  'L', 'EC', 'ECN', 'EB', 'EF', 'ES', 'CS', 'CA', 'CC', 'CG', 'CF', 'CM', 'CP', 'CR', 'CT', 'CV',
  'DS', 'MC', 'PE', 'PL', 'SC', 'SM', 'SR', 'TP', 'UL', 'XM', 'YT', 'LT', 'K', 'F', 'R', 'S', 'N', 'T',
]);

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)/;
const LETTERS = /[A-Za-z]+/;

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n';
/** What separates numbers and commands: whitespace, the pair comma, and
 *  the `;` some drivers write between statements. */
const isSeparator = (c: string) => isSpace(c) || c === ',' || c === ';' || c === ':';

/** Coordinate pairs after a move command, stopping at the next letter or
 *  header. `end` is right after the last number so a caller streaming a
 *  chunked job can tell a finished number from one still arriving. */
function lexArgs(text: string, from: number): { args: number[]; end: number } {
  const args: number[] = [];
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === ';' && text[i + 1] === ':') break;
    if (isSeparator(c)) { i++; continue; }
    const m = NUMBER.exec(text.slice(i));
    if (!m || m.index !== 0) break; // a letter: the next command, not a number
    args.push(Number(m[0]));
    i += m[0].length;
  }
  return { args, end: i === from ? from : i - trailingSeparators(text, from, i) };
}

/** Length of the separators just before `to` (a move's numbers end at its
 *  last digit, not at the space after it). */
function trailingSeparators(text: string, from: number, to: number): number {
  let k = 0;
  while (to - k > from && isSeparator(text[to - k - 1]) && !(text[to - k - 1] === ';' && text[to - k] === ':')) k++;
  return k;
}

/**
 * Tokenise DM/PL text. `consumed` is the length fully tokenised: without
 * `final`, a command that runs to the end of `text` is held back (its
 * numbers may continue in the next chunk). Throws nothing.
 */
export function lexDmpl(text: string, final = false): { tokens: DmplToken[]; consumed: number } {
  const tokens: DmplToken[] = [];
  const n = text.length;
  let i = 0;
  const atEnd = (end: number) => end >= n && !final;

  while (i < n) {
    const c = text[i];
    if (c === ';' && text[i + 1] === ':') {
      tokens.push({ kind: 'header', raw: text.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (isSeparator(c)) { i++; continue; }

    const start = i;
    // Bare numbers: the previous move's list continues.
    if (NUMBER.test(c) || c === '-' || c === '+' || c === '.') {
      const { args, end } = lexArgs(text, i);
      if (atEnd(end) || (args.length % 2 === 1 && end < n && text[end] === ',')) break;
      tokens.push({ kind: 'move', down: null, args, raw: text.slice(start, end) });
      i = end;
      continue;
    }

    const up = c.toUpperCase();
    if (up === 'U' || up === 'D') {
      const { args, end } = lexArgs(text, i + 1);
      // Streaming: a number still arriving, or a lone x whose y is behind
      // the comma, waits for the next chunk.
      if (atEnd(end) || (args.length % 2 === 1 && end < n && text[end] === ',')) break;
      tokens.push({ kind: 'move', down: up === 'D', args, raw: text.slice(start, end) });
      i = end;
      continue;
    }
    if (up === 'H' || up === '@') {
      tokens.push(up === 'H' ? { kind: 'home', raw: c } : { kind: 'end', raw: c });
      i++;
      continue;
    }
    if (up === 'A' || up === 'I') {
      tokens.push({ kind: 'mode', absolute: up === 'A', raw: c });
      i++;
      continue;
    }

    // A named command: its letters, then one optional number (L0, V20, BP60, EC1).
    const letters = LETTERS.exec(text.slice(i));
    const name = (letters?.[0] ?? c).toUpperCase();
    const afterName = i + (letters?.[0].length ?? 1);
    const num = NUMBER.exec(text.slice(afterName));
    const hasNum = num !== null && num.index === 0;
    const end = hasNum ? afterName + num[0].length : afterName;
    if (atEnd(end)) break;
    const raw = text.slice(start, end);
    const value = hasNum ? Number(num![0]) : 0;
    if (name === 'V') tokens.push({ kind: 'speed', value, raw });
    else if (name === 'BP') tokens.push({ kind: 'force', value, raw });
    else if (name === 'P') tokens.push({ kind: 'pen', value, raw });
    else tokens.push({ kind: 'other', name, raw });
    i = end;
  }
  return { tokens, consumed: i };
}

/** The language a snippet (jog, nudge, move-to…) is written in: DM/PL when
 *  the job would be, the output format otherwise. */
export type SnippetLang = OutputFormat | 'dmpl';
export function snippetLang(format: OutputFormat, dialect?: string): SnippetLang {
  return format === 'hpgl' && dialect === 'dmpl' ? 'dmpl' : format;
}

/* ---- What goes over the wire, one statement per line (EAGLE's framing:
 *  `U %d,%d\n`; a line feed after every command is also what keeps the
 *  Jinka and MH MK2 boards from crashing on long jobs). ---- */

export const dmplTravel = (x: number, y: number): string => `U ${Math.round(x)},${Math.round(y)}`;
export const dmplCut = (x: number, y: number): string => `D ${Math.round(x)},${Math.round(y)}`;
/** A polyline: travel to its first point, then cut through the rest. Coordinates in steps. */
export function dmplPolyline(points: Array<[number, number]>): string[] {
  return points.map(([x, y], i) => (i === 0 ? dmplTravel : dmplCut)(x, y));
}

export const DMPL_JOG = (dx: number, dy: number): string => `;:I\nU ${Math.round(dx)},${Math.round(dy)}\n;:A`;
export const DMPL_MOVE_TO = (x: number, y: number): string => `;:A\nU ${Math.round(x)},${Math.round(y)}`;
export const DMPL_SET_ORIGIN = ';:H';
export const DMPL_PEN_UP = 'U';
export const DMPL_END = '@';
