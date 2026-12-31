/**
 * Debug / operations toolkit for cutters & pen plotters.
 *
 * The Plotter console uses these to turn one click into the right machine
 * language for the selected format:
 *
 *   - quick commands (initialize, status query, page limits, pen up/down),
 *   - jog moves in mm for both HP-GL (`PU;PR x,y;` in plotter units) and
 *     grbl-style G-code (`$J=G91 …`),
 *   - reply decoders that turn raw bytes into operator-readable text —
 *     HP-GL `OE` error codes, `OH` hard-clip page limits, `OA` position,
 *     and grbl `error:N` / `<Idle|MPos:…>` status reports.
 *
 * HP-GL plotter-unit facts used throughout: 40 units/mm (1016/inch).
 * DM/PL (the `dmpl` dialect) goes through the same builders: they take a
 * `SnippetLang`, and the lexer in dmpl.ts is what reads DM/PL back.
 */

import { DMPL_END, DMPL_INIT_HOME, DMPL_JOG, DMPL_MOVE_TO, DMPL_PEN_UP, DMPL_SET_ORIGIN, DMPL_SILENT, isDmpl, lexDmpl, type DmplToken, type SnippetLang } from './dmpl';

export type OutputFormat = 'gcode' | 'hpgl';

export interface QuickCommand {
  id: string;
  label: string;
  /** Machine text to send. */
  command: string;
  description: string;
  /** True when the device answers and the console should await a reply. */
  expectsReply: boolean;
  formats?: Array<OutputFormat>;
  /** Languages this command is written in, when it is not one of the two
   *  output formats (DM/PL). Replaces `formats` for filtering. */
  langs?: Array<SnippetLang>;
}

/** One-click machine commands for the console toolbar. */
export const QUICK_COMMANDS: QuickCommand[] = [
  { id: 'dmpl-origin', label: 'Origin here', command: `${DMPL_INIT_HOME}\n`, description: 'DM/PL header: make the blade\'s position the origin, then absolute coordinates.', expectsReply: false, langs: ['dmpl'] },
  { id: 'dmpl-pen-up', label: 'Pen up', command: `${DMPL_PEN_UP}\n`, description: 'Raise the pen / blade immediately (DM/PL U).', expectsReply: false, langs: ['dmpl'] },
  { id: 'dmpl-end', label: 'End plot', command: `${DMPL_END}\n`, description: 'End the plot now (DM/PL @) — the board drops what is left in its buffer.', expectsReply: false, langs: ['dmpl'] },
  { id: 'init', label: 'Initialize', command: 'IN;', description: 'Reset the machine to power-on defaults (IN).', expectsReply: false, formats: ['hpgl'] },
  { id: 'pen-up', label: 'Pen up', command: 'PU;', description: 'Raise the pen / blade immediately.', expectsReply: false, formats: ['hpgl'] },
  { id: 'blade-tap', label: 'Blade tap', command: 'PD;PU;', description: 'Lower the blade for a moment to mark the current spot — the classic way to find origin on scrap.', expectsReply: false, formats: ['hpgl'] },
  { id: 'error', label: 'Error status', command: 'OE;', description: 'Ask the machine for its last HP-GL error code (OE).', expectsReply: true, formats: ['hpgl'] },
  { id: 'page', label: 'Page limits', command: 'OH;', description: 'Ask for the loaded page size in plotter units (OH).', expectsReply: true, formats: ['hpgl'] },
  { id: 'position', label: 'Position', command: 'OA;', description: 'Ask for the carriage position and pen state (OA).', expectsReply: true, formats: ['hpgl'] },
  { id: 'force-speed', label: 'Apply force/speed', command: '', description: 'Push the dialog\'s Graphtec force (FS) and speed (VS) settings to the cutter now.', expectsReply: false, formats: ['hpgl'] },
  { id: 'unlock', label: 'Unlock', command: '$X', description: 'Clear the grbl alarm lock so the machine accepts motion.', expectsReply: false, formats: ['gcode'] },
  { id: 'status', label: 'Status', command: '?', description: 'Request a grbl status report.', expectsReply: true, formats: ['gcode'] },
  { id: 'build', label: 'Build info', command: '$I', description: 'Ask grbl for firmware version info.', expectsReply: true, formats: ['gcode'] },
  { id: 'grbl-settings', label: 'Settings', command: '$$', description: 'Read the grbl settings table ($$) — every $key=value, incl. travel ($130-132) and laser mode ($32).', expectsReply: true, formats: ['gcode'] },
  { id: 'gcode-params', label: 'Parameters', command: '$#', description: 'Read the grbl parameter / offset data ($#) — G54.. work offsets, probe and tool-length values.', expectsReply: true, formats: ['gcode'] },
  { id: 'home', label: 'Home', command: '$H', description: 'Run the grbl homing cycle (needs limit switches).', expectsReply: false, formats: ['gcode'] },
  { id: 'feed-hold', label: 'Pause', command: '!', description: 'Feed hold — decelerate and pause motion (grbl).', expectsReply: false, formats: ['gcode'] },
  { id: 'resume', label: 'Resume', command: '~', description: 'Cycle resume — continue after a feed hold (grbl).', expectsReply: false, formats: ['gcode'] },
  { id: 'machine-status', label: 'Machine status', command: 'OS;', description: 'Ask for the HP-GL machine status word (OS).', expectsReply: true, formats: ['hpgl'] },
  { id: 'feed', label: 'Feed 50 mm', command: 'PU;PR0,-2000;PA;', description: 'Advance media 50 mm toward the operator with the blade up.', expectsReply: false, formats: ['hpgl'] },
  { id: 'eject', label: 'Eject', command: '!PG;', description: 'Eject / advance the sheet (Roland CAMM !PG).', expectsReply: false, formats: ['hpgl'] },
];

/** The quick commands written in the machine's language: the HP-GL set for
 *  HP-GL, the DM/PL set (and no HP-GL at all) for DM/PL. */
export function quickCommandsFor(lang: SnippetLang): QuickCommand[] {
  return QUICK_COMMANDS.filter(cmd => (cmd.langs ?? cmd.formats)?.includes(lang as OutputFormat) ?? true);
}

/** Jog the carriage by `dx`/`dy` in the operator's unit (Y up). Pen stays
 *  up, and HP-GL is left in absolute mode (`PA;` after the relative move):
 *  the next "move to coordinates" or job must not inherit `PR`. DM/PL does
 *  the same with `I` … `;:A`. */
export function buildJog(format: SnippetLang, dx: number, dy: number, unit: 'mm' | 'in', feedMmMin = 3000): string {
  const per = unit === 'mm' ? 40 : 1016; // plotter units / DM-PL steps per unit
  if (format === 'dmpl') return DMPL_JOG(dx * per, dy * per);
  if (format === 'hpgl') {
    return `PU;PR${Math.round(dx * per)},${Math.round(dy * per)};PA;`;
  }
  const feed = Math.max(100, Math.round(feedMmMin));
  const modal = unit === 'mm' ? 'G21' : 'G20';
  return `$J=G91 ${modal} X${dx.toFixed(unit === 'mm' ? 2 : 3)} Y${dy.toFixed(unit === 'mm' ? 2 : 3)} F${feed}`;
}

/** Lift the blade / stop motion — sent when the operator cancels a job. */
export function buildAbortSnippet(format: SnippetLang): string {
  if (format === 'dmpl') return `${DMPL_PEN_UP}\n`;
  return format === 'hpgl' ? 'PU;' : '!';
}

/** Set the current carriage position as origin. */
export function buildSetOrigin(format: SnippetLang): string {
  if (format === 'dmpl') return DMPL_SET_ORIGIN;
  return format === 'hpgl' ? 'IP;' : 'G92 X0 Y0';
}

/** Absolute move with the pen up — "go to X,Y" for positioning checks,
 *  plus the classic "return to origin" (0,0). HP-GL says `PA;` first: a job
 *  header would, and anything else that went before (a machine left in `PR`
 *  by another program) must not turn this into a relative move. The move
 *  itself is `PU;` then `PAx,y;` — the one form every board moves on (see
 *  `hpglTravel` in plotter.ts: `PUx,y` alone lifts but does not travel on a
 *  Creation CT630). DM/PL: `;:A` for the same reason, then `U x,y`. */
export function buildMoveTo(format: SnippetLang, x: number, y: number, unit: 'mm' | 'in', feedMmMin = 3000): string {
  const per = unit === 'mm' ? 40 : 1016;
  if (format === 'dmpl') return DMPL_MOVE_TO(x * per, y * per);
  if (format === 'hpgl') {
    return `PA;PU;PA${Math.round(x * per)},${Math.round(y * per)};`;
  }
  const modal = unit === 'mm' ? 'G21' : 'G20';
  const digits = unit === 'mm' ? 2 : 3;
  return `$J=G90 ${modal} X${x.toFixed(digits)} Y${y.toFixed(digits)} F${Math.max(100, Math.round(feedMmMin))}`;
}

/** The FS/VS values the dialog collected, as an immediate HP-GL statement
 *  (nothing for DM/PL: force and speed are set on those boards' panels). */
export function buildForceSpeed(force: number, speed: number, lang: SnippetLang = 'hpgl'): string {
  if (lang === 'dmpl') return '';
  const parts: string[] = [];
  if (force > 0) parts.push(`FS${Math.round(force)};`);
  if (speed > 0) parts.push(`VS${Math.round(speed)};`);
  return parts.join('');
}

/** Corner-location tour — G0/PU visits of the four corners of a w×h
 *  rectangle plus a centre mark, then returns to the origin. The classic
 *  "did I pick the right port / are the axes mapped right" check before
 *  any real job: everything travels with the pen/blade up except one tap
 *  in the centre so the operator can see where the work area sits.
 *  Coordinates are in mm from the current origin. */
export function buildCornerTour(format: SnippetLang, w = 100, h = 100, feedMmMin = 3000): string {
  const m = 10; // corner inset so the tour works even on small machines
  const x1 = Math.max(m + 1, w - m);
  const y1 = Math.max(m + 1, h - m);
  const U = (v: number) => Math.round(v * 40); // plotter units / DM-PL steps (mm)
  if (format === 'dmpl') {
    // `;:A` keeps a jog's `I` from turning the tour relative; the centre
    // tap is a D to the point the blade is already on.
    const cx = U(w / 2), cy = U(h / 2);
    const go = (x: number, y: number) => `U ${x},${y}`;
    return [
      ';:A',
      go(U(m), U(m)), go(U(x1), U(m)), go(U(x1), U(y1)), go(U(m), U(y1)),
      go(cx, cy), `D ${cx},${cy}`, 'U 0,0',
    ].join('\n');
  }
  if (format === 'hpgl') {
    const go = (x: number, y: number) => `PU;PA${x},${y};`;
    return [
      'IN;PU;PA;',
      go(U(m), U(m)), go(U(x1), U(m)), go(U(x1), U(y1)), go(U(m), U(y1)),
      go(U(w / 2), U(h / 2)),
      'PD;PU;', // centre blade tap — the visible anchor point
      go(0, 0),
    ].join('');
  }
  const cx = (w / 2).toFixed(2);
  const cy = (h / 2).toFixed(2);
  const feed = Math.max(100, Math.round(feedMmMin));
  return [
    'G21 ; mm', 'G90 ; absolute',
    `G0 X${m} Y${m} F${feed}`,
    `G0 X${x1} Y${m}`,
    `G0 X${x1} Y${y1}`,
    `G0 X${m} Y${y1}`,
    `G0 X${cx} Y${cy}`,
    'G1 Z-1.000 F600', 'G0 Z5.000', // centre pen tap
    'G0 X0 Y0',
    'M30 ; end',
  ].join('\n');
}

export interface LaserTestOptions {
  /** grbl $30 max spindle speed — power % maps to S = pct/100 × max. */
  maxPower?: number;
  /** Segment count for the strip (default 1). Powers step by `stepPct`. */
  count?: number;
  /** Percent added per segment (default 0 — one power, count times). */
  stepPct?: number;
  /** Segment length in mm (default 10). */
  segmentMm?: number;
  /** Feed rate mm/min for the burnt segments (default 600). */
  feedMmMin?: number;
}

/** Laser trial strip — M3 S<power> short segments with M5 between them,
 *  finished with M5 + M30. Diode/CO2 boards running grbl laser mode
 *  ($32=1): each segment burns at `powerPct` (+`stepPct` per segment for
 *  a gradient strip) so the operator can pick a working power by eye.
 *  The laser is only ever ON while the head moves along a segment —
 *  every travel between segments happens after M5. */
export function buildLaserTest(powerPct = 10, opts: LaserTestOptions = {}): string {
  const maxPower = opts.maxPower ?? 1000;
  const count = Math.max(1, Math.min(12, Math.round(opts.count ?? 1)));
  const stepPct = opts.stepPct ?? 0;
  const segLen = Math.max(1, opts.segmentMm ?? 10);
  const feed = Math.max(100, Math.round(opts.feedMmMin ?? 600));
  const clampPct = (p: number) => Math.max(0, Math.min(100, Math.round(p)));
  const lines: string[] = ['G21 ; mm', 'G90 ; absolute', 'M5 ; laser off'];
  let x = 0;
  for (let i = 0; i < count; i++) {
    const pct = clampPct(powerPct + stepPct * i);
    const s = Math.max(0, Math.round((pct / 100) * maxPower));
    x += 2; // 2 mm gap between segments, travelled with the laser off
    lines.push(`G0 X${x.toFixed(2)} Y0.00 F${feed}`);
    lines.push(`M3 S${s}`);
    lines.push(`G1 X${(x + segLen).toFixed(2)} Y0.00 F${feed}`);
    lines.push('M5');
    x += segLen;
  }
  lines.push('G0 X0 Y0', 'M30 ; end');
  return lines.join('\n');
}

/** Does this machine text expect a reply we should wait for? */
export function isQueryCommand(format: OutputFormat, text: string): boolean {
  if (format === 'hpgl') return /\b(OE|OH|OA|OC|OS|OF|OP|OD)\s*;/i.test(text);
  return /^\s*(\?|\$I|\$#|\$G|\$\$|\$SS?)/i.test(text);
}

const HPGL_ERRORS: Record<number, string> = {
  0: 'No error',
  1: 'Command error — the machine did not recognise a command',
  2: 'Operand error — a parameter was out of range',
  3: 'Unintelligible command — line noise / parity problem (check baud rate!)',
  4: 'Unrecognised parameter',
};

/** HP-GL OS (Output Status) machine-state words. */
const HPGL_STATUS: Record<number, string> = {
  0: 'Powered on / just initialised',
  1: 'Ready',
  2: 'Busy — drawing or moving',
};

const GRBL_ERRORS: Record<number, string> = {
  1: 'Expected command letter',
  2: 'Bad number format',
  3: 'Invalid $ statement',
  4: 'Negative value rejected',
  5: 'Homing not enabled',
  8: 'Not idle — command needs a still machine',
  9: 'Locked — run $X to unlock',
  15: 'Travel exceeded',
  20: 'Unsupported command',
  22: 'Undefined feed rate',
};

function parseLeadingInt(s: string): number | null {
  const m = s.match(/-?\d+/);
  return m ? Number(m[0]) : null;
}

const ETX = String.fromCharCode(3);

/**
 * Turn a raw reply into operator-readable text. `unit` converts plotter
 * units to the operator's unit. Unknown replies pass through verbatim.
 */
export function decodeReply(format: OutputFormat, command: string, reply: string, unit: 'mm' | 'in' = 'mm'): string {
  const raw = reply.replace(/[\r\n;]+$/g, '').replaceAll(ETX, '').trim();
  if (!raw) return '(no reply)';
  if (format === 'gcode') {
    // $$ → the settings table; render the key=value pairs readably
    // (travel $130-132, laser mode $32, max spindle $30 are the ones
    // operators actually look for).
    if (command.trim() === '$$') {
      const pairs = [...raw.matchAll(/\$(\d+)=([^\r\n]*)/g)].map(m => `$${m[1]}=${m[2].trim()}`);
      if (pairs.length > 0) {
        const shown = pairs.slice(0, 12).join(' · ');
        return `${pairs.length} settings: ${shown}${pairs.length > 12 ? ' · …' : ''}`;
      }
    }
    return decodeGrbl(raw);
  }

  const cmd = command.trim().toUpperCase();
  const perUnit = unit === 'mm' ? 40 : 1016;
  const toUnit = (v: number) => unit === 'mm' ? (v / 40).toFixed(2) : (v / 1016).toFixed(3);

  if (cmd.startsWith('OE')) {
    const code = parseLeadingInt(raw);
    if (code === null) return raw;
    const meaning = HPGL_ERRORS[code] ?? `Device-specific code ${code} (see the cutter manual)`;
    return `Error code ${code}: ${meaning}`;
  }
  if (cmd.startsWith('OS')) {
    const code = parseLeadingInt(raw);
    if (code === null) return raw;
    const meaning = HPGL_STATUS[code] ?? `status word ${code} (see the cutter manual)`;
    return `Machine status ${code}: ${meaning}`;
  }
  if (cmd.startsWith('OH')) {
    const nums = raw.split(',').map(Number);
    if (nums.length >= 4 && nums.every(n => Number.isFinite(n))) {
      const [x0, y0, x1, y1] = nums;
      const w = (x1 - x0) / perUnit, h = (y1 - y0) / perUnit;
      return `Page: (${toUnit(x0)}, ${toUnit(y0)}) to (${toUnit(x1)}, ${toUnit(y1)}) ${unit} — ${w.toFixed(0)} × ${h.toFixed(0)} ${unit}`;
    }
    return raw;
  }
  if (cmd.startsWith('OA') || cmd.startsWith('O')) {
    const nums = raw.split(',').map(Number);
    if (nums.length >= 2 && nums.slice(0, 2).every(n => Number.isFinite(n))) {
      const pen = nums.length >= 3 ? (nums[2] ? 'pen DOWN' : 'pen up') : '';
      return `Position: (${toUnit(nums[0])}, ${toUnit(nums[1])}) ${unit}${pen ? ` · ${pen}` : ''}`;
    }
    return raw;
  }
  return raw;
}

function decodeGrbl(raw: string): string {
  if (/^ok/i.test(raw)) return 'ok';
  const err = raw.match(/^error:(\d+)/i);
  if (err) {
    const code = Number(err[1]);
    return `error:${code} — ${GRBL_ERRORS[code] ?? 'see the grbl error list'}`;
  }
  const state = raw.match(/^<(\w+)/);
  if (state) return `State: ${state[1]}`;
  if (/^\[MSG:/i.test(raw)) return raw;
  return raw;
}

/* ------------------------------------------------------------------ *
 * Preflight job linter — a dry-run check of the generated machine code
 * BEFORE it goes to a blade. Catches the classic footguns (empty jobs,
 * plots taller than the page, negative coordinates from a misplaced
 * origin, cut moves with no feed rate) and reports plot extents so the
 * operator can eyeball them against the loaded media.
 */

export interface JobIssue {
  severity: 'error' | 'warn' | 'info';
  message: string;
}

export interface LintStats {
  /** HP-GL statements / G-code motion lines parsed. */
  statements: number;
  /** Pen-down moves that will actually mark/cut. */
  penDownMoves: number;
  /** Pen-down plot extents in the operator's unit, when there are any. */
  plot: { w: number; h: number } | null;
}

export interface LintResult {
  issues: JobIssue[];
  stats: LintStats;
  /** True when no error/warn issues were found. */
  ok: boolean;
}

export interface LintOptions {
  unit?: 'mm' | 'in';
  originBottomLeft?: boolean;
  /** Declared page height in the operator's unit (HP-GL page check). */
  paperHeightUnits?: number;
  penDownZ?: number;
  penUpZ?: number;
}

/** HP-GL mnemonics Anchorworks emits or accepts. Anything else in a job
 *  is flagged — either a vendor extension or a typo worth a look. */
const HPGL_KNOWN = new Set([
  'IN', 'SP', 'PU', 'PD', 'PA', 'PR', 'FS', 'VS', 'IP', 'SC',
  'OA', 'OB', 'OC', 'OD', 'OE', 'OF', 'OH', 'OI', 'OK', 'OL',
  'OP', 'OS', 'OT', 'OW', 'TL', 'LT', 'AC', 'CT', 'TB', 'PG',
  'NP', 'FR', 'DW', 'MC', 'IM', 'CB', 'PT', 'SM', 'EA', 'RA',
  'AA', 'AR', 'CI', 'PW',
]);

/** Flatten an HP-GL arc into polyline points (EXCLUDING the start point).
 *  `cx/cy` = center, `r` = radius, `a0` = start angle (radians), `sweepDeg`
 *  = sweep in degrees (CCW positive). Step density is capped so huge
 *  sweeps stay cheap. Shared by the linter and the run parser so imported
 *  PLT files with arcs plot honestly in both. */
export function flattenArcPoints(cx: number, cy: number, r: number, a0: number, sweepDeg: number): Array<[number, number]> {
  const steps = Math.max(6, Math.min(96, Math.ceil(Math.abs(sweepDeg) / 5)));
  const out: Array<[number, number]> = [];
  for (let i = 1; i <= steps; i++) {
    const a = a0 + (sweepDeg * Math.PI / 180) * (i / steps);
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function lintHpgl(code: string, ctx: LintOptions, issues: JobIssue[], stats: LintStats): void {
  const per = ctx.unit === 'in' ? 1016 : 40;
  // Statements are ';'-terminated; the generator also separates with
  // newlines. Trim noise so `PU10,20\n` and `PU 10,20` both parse.
  const stmts = code
    .split(';')
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  stats.statements = stmts.length;

  let penDown = false;
  let x = 0, y = 0; // tracked position in plotter units
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  stmts.forEach((stmt, i) => {
    if (stmt.startsWith('!')) return; // vendor control (!PG)
    if (/^[-\d.,]/.test(stmt)) return; // bare page-size statement (Roland)

    const m = stmt.match(/^([A-Za-z]{2})\s*(.*)$/);
    if (!m) {
      if (i > 0) issues.push({ severity: 'warn', message: `Unintelligible HP-GL statement: “${stmt.slice(0, 40)}”` });
      return;
    }
    const mnemonic = m[1].toUpperCase();
    if (!HPGL_KNOWN.has(mnemonic)) {
      issues.push({ severity: 'warn', message: `Unknown HP-GL statement “${stmt.slice(0, 40)}” — vendor extension or typo.` });
      return;
    }
    const args = m[2].split(',').map(Number).filter(n => Number.isFinite(n));

    if (mnemonic === 'PU' || mnemonic === 'PD') {
      const newDown = mnemonic === 'PD';
      if (newDown && !penDown) {
        // The pen drops at the CURRENT position before the listed moves —
        // that point is part of the plot extents too.
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      penDown = newDown;
    }
    if (mnemonic === 'PR' || mnemonic === 'PA' || mnemonic === 'PU' || mnemonic === 'PD') {
      const relative = mnemonic === 'PR';
      // Even index = X, odd = Y. A trailing lone X is applied alone.
      for (let k = 0; k + 1 < args.length; k += 2) {
        if (relative) { x += args[k]; y += args[k + 1]; }
        else { x = args[k]; y = args[k + 1]; }
        stats.penDownMoves += penDown ? 1 : 0;
        if (penDown) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    } else if (mnemonic === 'AA' || mnemonic === 'AR' || mnemonic === 'CI') {
      // Arcs (AA/AR) and circles (CI) — flattened so extents stay honest
      // on imported PLT files. Coordinates stay in plotter units.
      let cx: number, cy: number, r: number, a0: number;
      let sweep: number;
      let returnsToCenter = false;
      if (mnemonic === 'CI') {
        r = args[0] ?? 0;
        sweep = args[1] ?? 360;
        cx = x; cy = y; a0 = 0;
        returnsToCenter = true;
      } else {
        cx = mnemonic === 'AR' ? x + (args[0] ?? 0) : (args[0] ?? 0);
        cy = mnemonic === 'AR' ? y + (args[1] ?? 0) : (args[1] ?? 0);
        sweep = args[2] ?? 360;
        r = Math.hypot(cx - x, cy - y);
        a0 = Math.atan2(y - cy, x - cx);
      }
      for (const [ax, ay] of flattenArcPoints(cx, cy, r, a0, sweep)) {
        x = ax; y = ay;
        stats.penDownMoves += penDown ? 1 : 0;
        if (penDown) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
      if (returnsToCenter) {
        x = cx; y = cy;
        if (penDown) {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        }
      }
    }
  });

  if (stats.penDownMoves > 0) {
    stats.plot = { w: (maxX - minX) / per, h: (maxY - minY) / per };
  }

  if (stmts.length === 0) {
    issues.push({ severity: 'error', message: 'The job is empty — nothing would be sent.' });
    return;
  }
  if (stats.penDownMoves === 0) {
    issues.push({ severity: 'error', message: 'No pen-down moves — the machine would travel but never cut.' });
  }
  if (!/^IN/i.test(stmts[0])) {
    issues.push({ severity: 'info', message: 'The job does not start with IN — force/speed from the previous job may still apply.' });
  }
  if (minX < -20 || minY < -20) {
    issues.push({
      severity: 'warn',
      message: `The plot extends ${(Math.max(-minX, -minY) / per).toFixed(1)} ${ctx.unit ?? 'mm'} left/below the origin — check media position and the origin setting.`,
    });
  }
  if (ctx.paperHeightUnits && stats.plot && stats.plot.h > ctx.paperHeightUnits) {
    issues.push({
      severity: 'warn',
      message: `The plot is ${stats.plot.h.toFixed(0)} ${ctx.unit ?? 'mm'} tall but the page is ${ctx.paperHeightUnits} — the cutter may refuse or clip it.`,
    });
  }
  const longest = Math.max(...stmts.map(s => s.length));
  if (longest > 4000) {
    issues.push({ severity: 'info', message: `Longest statement is ${longest} characters — some cutter buffers choke on huge single statements (raise curve tolerance to split points).` });
  }
}

/** DM/PL dry run through the same lexer the replay uses. A job that does
 *  not start with the `;:` header is reported, not guessed at: the boards
 *  in command mode and in plot mode read the same letters differently. */
function lintDmpl(code: string, ctx: LintOptions, issues: JobIssue[], stats: LintStats): void {
  const per = ctx.unit === 'in' ? 1016 : 40;
  const tokens = lexDmpl(code, true).tokens;
  stats.statements = tokens.filter(t => t.kind === 'move' && t.args.length >= 2).length;

  let penDown = false;
  let relative = false;
  let x = 0, y = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const mark = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };

  tokens.forEach(t => {
    if (t.kind === 'home') { x = 0; y = 0; return; }
    if (t.kind === 'mode') { relative = !t.absolute; return; }
    if (t.kind === 'other' && !DMPL_SILENT.has(t.name)) {
      issues.push({ severity: 'warn', message: `Unknown DM/PL command “${t.raw.slice(0, 40)}” — vendor extension or typo.` });
      return;
    }
    if (t.kind !== 'move') return;
    if (t.down !== null) {
      penDown = t.down;
      if (penDown) mark(x, y); // the blade drops where the carriage is
    }
    for (let k = 0; k + 1 < t.args.length; k += 2) {
      x = relative ? x + t.args[k] : t.args[k];
      y = relative ? y + t.args[k + 1] : t.args[k + 1];
      stats.penDownMoves += penDown ? 1 : 0;
      if (penDown) mark(x, y);
    }
  });

  if (stats.penDownMoves > 0) {
    stats.plot = { w: (maxX - minX) / per, h: (maxY - minY) / per };
  }
  if (tokens.length === 0) {
    issues.push({ severity: 'error', message: 'The job is empty — nothing would be sent.' });
    return;
  }
  if (stats.penDownMoves === 0) {
    issues.push({ severity: 'error', message: 'No pen-down moves — the machine would travel but never cut.' });
  }
  if (tokens[0].kind !== 'header') {
    issues.push({ severity: 'info', message: 'The job does not start with the DM/PL command header (;:) — the board may still be in plot mode from the last job.' });
  }
  if (minX < -20 || minY < -20) {
    issues.push({
      severity: 'warn',
      message: `The plot extends ${(Math.max(-minX, -minY) / per).toFixed(1)} ${ctx.unit ?? 'mm'} left/below the origin — check media position and the origin setting.`,
    });
  }
  if (ctx.paperHeightUnits && stats.plot && stats.plot.h > ctx.paperHeightUnits) {
    issues.push({
      severity: 'warn',
      message: `The plot is ${stats.plot.h.toFixed(0)} ${ctx.unit ?? 'mm'} tall but the page is ${ctx.paperHeightUnits} — the cutter may refuse or clip it.`,
    });
  }
}

function lintGcode(code: string, ctx: LintOptions, issues: JobIssue[], stats: LintStats): void {
  const lines = code.split('\n').map(l => l.trim());
  let absolute = true;
  let unitSeen = false;
  let feedSeen = false;
  let programEnd = false;
  let x = 0, y = 0;
  const penDownZ = ctx.penDownZ ?? -1;
  const penUpZ = ctx.penUpZ ?? 5;
  let penDown = false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  for (const line of lines) {
    const bare = line.replace(/;.*$/, '').replace(/\([^)]*\)/g, '').trim();
    if (!bare) { if (/M(30|2)\b/.test(line)) programEnd = true; continue; }
    if (/^\$\$?$/.test(bare) || /^\$\d+=/.test(bare)) {
      issues.push({ severity: 'warn', message: `“${bare}” writes grbl settings — not a plotting move.` });
      continue;
    }
    const words: Array<[string, number]> = [];
    for (const w of bare.matchAll(/([A-Za-z])([-+]?\d*\.?\d+)/g)) words.push([w[1].toUpperCase(), Number(w[2])]);
    let motion = false;
    let hasXY = false;
    for (const [letter, value] of words) {
      switch (letter) {
        case 'G':
          if (value === 90) absolute = true;
          else if (value === 91) absolute = false;
          else if (value === 20 || value === 21) unitSeen = true;
          else if (value === 0 || value === 1 || value === 2 || value === 3) motion = true;
          break;
        case 'F': feedSeen = true; break;
        case 'X': hasXY = true; x = absolute ? value : x + value; break;
        case 'Y': hasXY = true; y = absolute ? value : y + value; break;
        case 'Z': {
          const down = value <= Math.min(penDownZ, penUpZ) + 0.01;
          if (down && !penDown) {
            // The pen drops at the CURRENT position — part of the plot.
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          }
          penDown = down;
          break;
        }
        case 'M': if (value === 30 || value === 2) programEnd = true; break;
      }
    }
    if (motion) stats.statements++;
    if (motion && hasXY) {
      if (penDown) {
        stats.penDownMoves++;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      if (penDown && !feedSeen) {
        issues.push({ severity: 'error', message: `Cutting move with no feed rate set: “${line.slice(0, 40)}”.` });
      }
    }
  }

  if (stats.penDownMoves > 0) {
    stats.plot = { w: maxX - minX, h: maxY - minY };
  }

  if (stats.statements === 0) {
    issues.push({ severity: 'error', message: 'The job is empty — no motion commands.' });
    return;
  }
  if (!unitSeen) {
    issues.push({ severity: 'warn', message: 'No G20/G21 unit selection — the machine default applies.' });
  }
  if (minX < -0.01 || minY < -0.01) {
    issues.push({
      severity: 'warn',
      message: `The plot reaches negative coordinates (${minX.toFixed(1)}, ${minY.toFixed(1)}) — usually a wrong origin or mirror setting.`,
    });
  }
  if (!programEnd) {
    issues.push({ severity: 'info', message: 'No M30/M2 program end — grbl just stops after the last line.' });
  }
}

/** Dry-run check of generated machine code. Pure function — safe to run
 *  on every preview refresh. */
export function lintJob(format: OutputFormat, code: string, ctx: LintOptions = {}): LintResult {
  const stats: LintStats = { statements: 0, penDownMoves: 0, plot: null };
  const issues: JobIssue[] = [];
  if (!code.trim()) {
    issues.push({ severity: 'error', message: 'The job is empty — nothing would be sent.' });
    return { issues, stats, ok: false };
  }
  if (format === 'hpgl') {
    if (isDmpl(code)) lintDmpl(code, ctx, issues, stats);
    else lintHpgl(code, ctx, issues, stats);
  } else lintGcode(code, ctx, issues, stats);
  return { issues, stats, ok: !issues.some(i => i.severity !== 'info') };
}

/* ------------------------------------------------------------------ *
 * Machine-code run parser — shared engine behind the Annotated view
 * and the machine-code simulator. It walks the ACTUAL text that will
 * ship to the machine (not the design geometry), tracking carriage
 * position and pen state statement by statement, so generator or
 * dialect mistakes become visible before the blade touches media.
 */

export type StepKind = 'setup' | 'travel' | 'cut' | 'query' | 'vendor' | 'unknown' | 'end';

export interface RunStep {
  index: number;
  /** Raw statement / line exactly as it appears in the code tab. */
  stmt: string;
  mnemonic: string;
  kind: StepKind;
  /** Carriage position before / after the step, in the operator's unit. */
  from: [number, number];
  to: [number, number];
  /** Pen state AFTER the step. */
  penDown: boolean;
  moved: boolean;
  /** Distance travelled by this step, in the operator's unit. */
  distance: number;
}

/** One carriage polyline (cut or travel) tagged with the statement that
 *  produced it — lets the replay view highlight the active statement. */
export interface RunSeg {
  pts: Array<[number, number]>;
  penDown: boolean;
  /** Index into MachineRun.steps, or −1 when unknown. */
  stepIndex: number;
}

export interface MachineRun {
  steps: RunStep[];
  /** Pen-down polylines in operator units — what the blade marks. */
  cuts: Array<Array<[number, number]>>;
  /** Pen-up repositioning polylines in operator units. */
  travels: Array<Array<[number, number]>>;
  /** All polylines in job order, tagged with their source statement. */
  segs: RunSeg[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  cutLen: number;
  travelLen: number;
  penDownMoves: number;
}

const HPGL_QUERY_INFO: Record<string, string> = {
  OA: 'carriage position', OB: 'buffered position', OC: 'digitalise position',
  OD: 'output digitised point', OE: 'last error code', OF: 'feed/speed factors',
  OH: 'hard-clip page limits', OI: 'machine identification', OK: 'key state',
  OL: 'software clip limits', OP: 'paged preview area', OS: 'machine status word',
  OT: 'carousel type', OW: 'hard-clip corner points',
};

const HPGL_SETUP_MNEMONICS = new Set([
  'IN', 'SP', 'FS', 'VS', 'IP', 'SC', 'TB', 'CT', 'NP', 'FR', 'LT', 'PT',
  'AC', 'IM', 'CB', 'MC', 'SM', 'EA', 'RA', 'PW',
]);

function runHpgl(code: string, per: number): MachineRun {
  const steps: RunStep[] = [];
  const cuts: Array<Array<[number, number]>> = [];
  const travels: Array<Array<[number, number]>> = [];
  const segs: RunSeg[] = [];
  let penDown = false;
  let x = 0, y = 0; // tracked position in plotter units
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let cutLen = 0, travelLen = 0, penDownMoves = 0;
  let cut: Array<[number, number]> | null = null;
  let travel: Array<[number, number]> | null = null;
  let curStep = 0; // statement currently being walked (for seg tagging)

  const u = (v: number) => v / per;
  const touch = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  /** Plotter-unit move with polyline-run bookkeeping; returns operator-unit distance. */
  const movePoint = (nx: number, ny: number): number => {
    touch(x, y); touch(nx, ny);
    const d = Math.hypot(nx - x, ny - y) / per;
    if (penDown) {
      cutLen += d; penDownMoves++;
      if (!cut) { cut = [[u(x), u(y)]]; cuts.push(cut); segs.push({ pts: cut, penDown: true, stepIndex: curStep }); }
      cut.push([u(nx), u(ny)]);
      travel = null;
    } else {
      travelLen += d;
      if (!travel) { travel = [[u(x), u(y)]]; travels.push(travel); segs.push({ pts: travel, penDown: false, stepIndex: curStep }); }
      travel.push([u(nx), u(ny)]);
      cut = null;
    }
    x = nx; y = ny;
    return d;
  };

  const stmts = code.split(';').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  stmts.forEach((stmt, i) => {
    curStep = i;
    const from: [number, number] = [u(x), u(y)];
    const isVendor = stmt.startsWith('!');
    const m = isVendor ? null : stmt.match(/^([A-Za-z]{2})\s*(.*)$/);
    const mnemonic = isVendor ? '!PG' : m ? m[1].toUpperCase() : '';
    const args = m ? (m[2] || '').split(',').map(Number).filter(Number.isFinite) : [];

    let kind: StepKind = 'unknown';
    let distance = 0;
    let moved = false;

    if (isVendor) kind = 'vendor';
    else if (/^[-\d.,]/.test(stmt)) kind = 'setup'; // Roland bare page-size statement
    else if (HPGL_QUERY_INFO[mnemonic]) kind = 'query';
    else if (mnemonic === 'PU' || mnemonic === 'PD') {
      if (mnemonic === 'PD' && !penDown) {
        // Pen drops at the CURRENT position — the cut run starts there.
        cut = [[u(x), u(y)]]; cuts.push(cut); travel = null;
        segs.push({ pts: cut, penDown: true, stepIndex: curStep });
      } else if (mnemonic === 'PU' && penDown) {
        cut = null; travel = null;
      }
      penDown = mnemonic === 'PD';
      kind = penDown ? 'cut' : 'travel';
      for (let k = 0; k + 1 < args.length; k += 2) {
        distance += movePoint(args[k], args[k + 1]);
        moved = true;
      }
    } else if (mnemonic === 'PR' || mnemonic === 'PA') {
      kind = penDown ? 'cut' : 'travel';
      for (let k = 0; k + 1 < args.length; k += 2) {
        const nx = mnemonic === 'PR' ? x + args[k] : args[k];
        const ny = mnemonic === 'PR' ? y + args[k + 1] : args[k + 1];
        distance += movePoint(nx, ny);
        moved = true;
      }
    } else if (mnemonic === 'AA' || mnemonic === 'AR' || mnemonic === 'CI') {
      // Arcs and circles, flattened into the same polyline runs.
      kind = penDown ? 'cut' : 'travel';
      let cx: number, cy: number, r: number, a0: number, sweep: number;
      let returnsToCenter = false;
      if (mnemonic === 'CI') {
        r = args[0] ?? 0;
        sweep = args[1] ?? 360;
        cx = x; cy = y; a0 = 0;
        returnsToCenter = true;
      } else {
        cx = mnemonic === 'AR' ? x + (args[0] ?? 0) : (args[0] ?? 0);
        cy = mnemonic === 'AR' ? y + (args[1] ?? 0) : (args[1] ?? 0);
        sweep = args[2] ?? 360;
        r = Math.hypot(cx - x, cy - y);
        a0 = Math.atan2(y - cy, x - cx);
      }
      for (const [ax, ay] of flattenArcPoints(cx, cy, r, a0, sweep)) {
        distance += movePoint(ax, ay);
      }
      // CI: the pen ends back at the circle's center.
      if (returnsToCenter) distance += movePoint(cx, cy);
      moved = true;
    } else if (mnemonic === 'PG') kind = 'end';
    else if (HPGL_SETUP_MNEMONICS.has(mnemonic)) kind = 'setup';

    steps.push({
      index: i, stmt, mnemonic: mnemonic || stmt.slice(0, 2).toUpperCase(),
      kind, from, to: [u(x), u(y)], penDown, moved,
      distance: Math.round(distance * 1000) / 1000,
    });
  });

  return {
    steps, cuts, travels, segs,
    bbox: Number.isFinite(minX) ? { minX: u(minX), minY: u(minY), maxX: u(maxX), maxY: u(maxY) } : null,
    cutLen, travelLen, penDownMoves,
  };
}

/** The one mnemonic-ish label a DM/PL token carries into a RunStep. */
function dmplMnemonic(t: DmplToken): string {
  switch (t.kind) {
    case 'header': return ';:';
    case 'home': return 'H';
    case 'mode': return t.absolute ? 'A' : 'I';
    case 'move': return t.down === false ? 'U' : t.down === true ? 'D' : 'U';
    case 'force': return 'BP';
    case 'speed': return 'V';
    case 'pen': return 'P';
    case 'end': return '@';
    default: return t.name;
  }
}

/** DM/PL replay: the same carriage bookkeeping as `runHpgl`, fed from the
 *  lexer. `H` makes the current position the origin, so the tracked
 *  coordinates restart at 0,0 there — a later `U 0,0` returns the head to
 *  where it was when the job began. */
function runDmpl(code: string, per: number): MachineRun {
  const tokens = lexDmpl(code, true).tokens;
  const steps: RunStep[] = [];
  const cuts: Array<Array<[number, number]>> = [];
  const travels: Array<Array<[number, number]>> = [];
  const segs: RunSeg[] = [];
  let penDown = false;
  let relative = false;
  let x = 0, y = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let cutLen = 0, travelLen = 0, penDownMoves = 0;
  let cut: Array<[number, number]> | null = null;
  let travel: Array<[number, number]> | null = null;

  const u = (v: number) => v / per;
  const touch = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  const movePoint = (nx: number, ny: number): number => {
    touch(x, y); touch(nx, ny);
    const d = Math.hypot(nx - x, ny - y) / per;
    if (penDown) {
      cutLen += d; penDownMoves++;
      if (!cut) { cut = [[u(x), u(y)]]; cuts.push(cut); segs.push({ pts: cut, penDown: true, stepIndex: steps.length }); }
      cut.push([u(nx), u(ny)]);
      travel = null;
    } else {
      travelLen += d;
      if (!travel) { travel = [[u(x), u(y)]]; travels.push(travel); segs.push({ pts: travel, penDown: false, stepIndex: steps.length }); }
      travel.push([u(nx), u(ny)]);
      cut = null;
    }
    x = nx; y = ny;
    return d;
  };

  tokens.forEach(t => {
    const from: [number, number] = [u(x), u(y)];
    let kind: StepKind = 'setup';
    let distance = 0;
    let moved = false;

    switch (t.kind) {
      case 'header':
      case 'force':
      case 'speed':
      case 'pen':
      case 'other':
        break;
      case 'home':
        x = 0; y = 0;
        break;
      case 'mode':
        relative = !t.absolute;
        break;
      case 'end':
        kind = 'end';
        break;
      case 'move': {
        if (t.down !== null) {
          // The blade drops where the carriage is — the cut run starts there.
          if (t.down && !penDown) {
            cut = [[u(x), u(y)]]; cuts.push(cut); travel = null;
            segs.push({ pts: cut, penDown: true, stepIndex: steps.length });
          } else if (!t.down && penDown) {
            cut = null; travel = null;
          }
          penDown = t.down;
        }
        kind = penDown ? 'cut' : 'travel';
        for (let k = 0; k + 1 < t.args.length; k += 2) {
          const nx = relative ? x + t.args[k] : t.args[k];
          const ny = relative ? y + t.args[k + 1] : t.args[k + 1];
          distance += movePoint(nx, ny);
          moved = true;
        }
        break;
      }
    }

    steps.push({
      index: steps.length, stmt: t.raw, mnemonic: dmplMnemonic(t),
      kind, from, to: [u(x), u(y)], penDown, moved,
      distance: Math.round(distance * 1000) / 1000,
    });
  });

  return {
    steps, cuts, travels, segs,
    bbox: Number.isFinite(minX) ? { minX: u(minX), minY: u(minY), maxX: u(maxX), maxY: u(maxY) } : null,
    cutLen, travelLen, penDownMoves,
  };
}

function runGcode(code: string): MachineRun {
  // G-code coordinates are already in the operator's unit (per = 1).
  const steps: RunStep[] = [];
  const cuts: Array<Array<[number, number]>> = [];
  const travels: Array<Array<[number, number]>> = [];
  const segs: RunSeg[] = [];
  let penDown = false;
  let absolute = true;
  let x = 0, y = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let cutLen = 0, travelLen = 0, penDownMoves = 0;
  let cut: Array<[number, number]> | null = null;
  let travel: Array<[number, number]> | null = null;
  let curStep = 0; // line currently being walked (for seg tagging)

  const touch = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  const movePoint = (nx: number, ny: number): number => {
    touch(x, y); touch(nx, ny);
    const d = Math.hypot(nx - x, ny - y);
    if (penDown) {
      cutLen += d; penDownMoves++;
      if (!cut) { cut = [[x, y]]; cuts.push(cut); segs.push({ pts: cut, penDown: true, stepIndex: curStep }); }
      cut.push([nx, ny]);
      travel = null;
    } else {
      travelLen += d;
      if (!travel) { travel = [[x, y]]; travels.push(travel); segs.push({ pts: travel, penDown: false, stepIndex: curStep }); }
      travel.push([nx, ny]);
      cut = null;
    }
    x = nx; y = ny;
    return d;
  };

  let index = 0;
  for (const rawLine of code.split('\n')) {
    const line = rawLine.trim();
    const bare = line.replace(/;.*$/, '').replace(/\([^)]*\)/g, '').trim();
    if (!bare) continue;
    curStep = index;
    const from: [number, number] = [x, y];

    if (bare.startsWith('$')) {
      steps.push({ index: index++, stmt: line, mnemonic: bare.split(/[ =]/)[0], kind: 'setup', from, to: [x, y], penDown, moved: false, distance: 0 });
      continue;
    }

    const words: Array<[string, number]> = [];
    for (const w of bare.matchAll(/([A-Za-z])([-+]?\d*\.?\d+)/g)) words.push([w[1].toUpperCase(), Number(w[2])]);

    let motion: 0 | 1 | 2 | 3 | null = null;
    let nx: number | null = null, ny: number | null = null;
    let zValue: number | null = null;
    let feed: number | null = null;
    let programEnd = false;
    let unitSel = '';
    let coordMode: 'abs' | 'rel' | '' = '';

    for (const [letter, value] of words) {
      switch (letter) {
        case 'G':
          if (value === 0 || value === 1 || value === 2 || value === 3) motion = value as 0 | 1 | 2 | 3;
          else if (value === 20) unitSel = 'in';
          else if (value === 21) unitSel = 'mm';
          else if (value === 90) coordMode = 'abs';
          else if (value === 91) coordMode = 'rel';
          break;
        case 'X': nx = value; break;
        case 'Y': ny = value; break;
        case 'Z': zValue = value; break;
        case 'F': feed = value; break;
        case 'M': if (value === 30 || value === 2) programEnd = true; break;
      }
    }
    if (coordMode === 'abs') absolute = true;
    else if (coordMode === 'rel') absolute = false;

    let kind: StepKind = 'unknown';
    let distance = 0;
    let moved = false;
    let mnemonic = motion !== null ? `G${motion}` : '';

    if (zValue !== null) {
      // Pen-lift lines: pen drops at the CURRENT position — the cut run
      // starts there (mirrors the HP-GL PD-at-position semantics).
      const down = zValue < 0;
      if (down && !penDown) {
        cut = [[x, y]]; cuts.push(cut); travel = null;
        segs.push({ pts: cut, penDown: true, stepIndex: curStep });
      } else if (!down && penDown) {
        cut = null; travel = null;
      }
      penDown = down;
    }

    if (unitSel || coordMode || (feed !== null && motion === null && nx === null && ny === null && zValue === null)) {
      kind = 'setup';
      mnemonic = mnemonic || (unitSel ? `G${unitSel === 'mm' ? 21 : 20}` : coordMode ? `G${coordMode === 'abs' ? 90 : 91}` : 'F');
    } else if (programEnd) {
      kind = 'end';
      mnemonic = mnemonic || 'M30';
    } else if (motion !== null) {
      kind = penDown ? 'cut' : 'travel';
      if (nx !== null || ny !== null) {
        const tx = nx === null ? x : absolute ? nx : x + nx;
        const ty = ny === null ? y : absolute ? ny : y + ny;
        distance += movePoint(tx, ty);
        moved = true;
      }
    } else if (zValue !== null) {
      kind = penDown ? 'cut' : 'travel';
    }

    steps.push({
      index: index++, stmt: line, mnemonic: mnemonic || line.slice(0, 2).toUpperCase(),
      kind, from, to: [x, y], penDown, moved,
      distance: Math.round(distance * 1000) / 1000,
    });
  }

  return {
    steps, cuts, travels, segs,
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
    cutLen, travelLen, penDownMoves,
  };
}

/** Parse the machine code into a carriage-run timeline. Pure — safe to run
 *  on every preview refresh. Throws nothing, even on garbage input. */
export function simulateMachineCode(format: OutputFormat, code: string, unit: 'mm' | 'in' = 'mm'): MachineRun {
  if (!code.trim()) {
    return { steps: [], cuts: [], travels: [], segs: [], bbox: null, cutLen: 0, travelLen: 0, penDownMoves: 0 };
  }
  // DM/PL arrives as 'hpgl' (it is a dialect of the HP-GL output); the `;:`
  // header tells the two apart with no caller having to know.
  if (format === 'hpgl') return isDmpl(code) ? runDmpl(code, unit === 'in' ? 1016 : 40) : runHpgl(code, unit === 'in' ? 1016 : 40);
  return runGcode(code);
}

/** A statement explained in pieces the UI can translate: an English source
 *  key with `{name}` placeholders (the app's `t()` has no interpolation), the
 *  values to fill in, and — where it matters — the one thing an operator
 *  should know before the machine runs this statement. */
export interface StepNote {
  key: string;
  params: Record<string, string>;
  caution?: StepCaution;
}

/** What a statement does that an operator may not expect. */
export type StepCaution = 'origin-reset' | 'eject' | 'negative' | 'relative' | 'origin-here';

const QUERY_NOTE: Record<string, string> = {
  OA: 'Ask where the carriage is (OA;) — expects a reply.',
  OB: 'Ask for the buffered position (OB;) — expects a reply.',
  OC: 'Ask for the digitalise position (OC;) — expects a reply.',
  OD: 'Ask for a digitised point (OD;) — expects a reply.',
  OE: 'Ask for the last error code (OE;) — expects a reply.',
  OF: 'Ask for the feed/speed factors (OF;) — expects a reply.',
  OH: 'Ask for the working area — the page limits (OH;) — expects a reply.',
  OI: 'Ask the machine its model (OI;) — expects a reply.',
  OK: 'Ask for the key state (OK;) — expects a reply.',
  OL: 'Ask for the software clip limits (OL;) — expects a reply.',
  OP: 'Ask for the paged preview area (OP;) — expects a reply.',
  OS: 'Ask for the machine status word (OS;) — expects a reply.',
  OT: 'Ask for the carousel type (OT;) — expects a reply.',
  OW: 'Ask for the hard-clip corner points (OW;) — expects a reply.',
};

/** The caution said in one English line (the UI shows `t(CAUTION_TEXT[…])`). */
export const CAUTION_TEXT: Record<StepCaution, string> = {
  'origin-reset': 'Resets the machine: an origin set on the panel is lost.',
  eject: 'Feeds the sheet out after this job.',
  negative: 'Negative coordinate: some Chinese boards reject it.',
  relative: 'Relative move: some Chinese boards ignore PR.',
  'origin-here': 'Moves the origin to where the blade is now — an origin set elsewhere is lost.',
};

const hasNegative = (stmt: string): boolean => /(^|[^\d.])\s*-\d/.test(stmt);
const isArc = (mn: string) => mn === 'AA' || mn === 'AR' || mn === 'CI';

/** What a step does, in translatable pieces. */
export function describeStep(step: RunStep, unit: 'mm' | 'in' = 'mm'): StepNote {
  const n = (v: number) => v.toFixed(2);
  const pos = (p: [number, number]) => ({ x: n(p[0]), y: n(p[1]), unit });
  const num = (fallback: number) => {
    const m = step.stmt.match(/(-?\d+(?:\.\d+)?)/);
    return m ? m[1] : String(fallback);
  };
  const motionParams = () => ({ ...pos(step.to), d: n(step.distance), unit });
  const motionCaution = (): StepCaution | undefined =>
    hasNegative(step.stmt) ? 'negative' : step.mnemonic === 'PR' ? 'relative' : undefined;
  switch (step.kind) {
    case 'setup': {
      const mn = step.mnemonic;
      if (mn === 'IN') return { key: 'Initialize — reset the machine to power-on defaults.', params: {}, caution: 'origin-reset' };
      // SP0 stows; SPn selects a tool that is only lowered by the first PD after it.
      if (mn === 'SP') return num(1) === '0' ? { key: 'Stow the pen / blade.', params: {} } : { key: 'Select pen {n}.', params: { n: num(1) } };
      if (mn === 'FS') return { key: 'Set cutting force to {n} gf.', params: { n: num(0) } };
      if (mn === 'VS') return { key: 'Set velocity to {n} cm/s.', params: { n: num(0) } };
      if (mn === 'TB') return { key: 'Roland overcut {n} plotter units ({mm} mm).', params: { n: num(0), mm: (Number(num(25)) / 40).toFixed(2) } };
      if (mn === 'CT') return { key: 'Cut-through mode {n}.', params: { n: num(1) } };
      if (mn === 'IP') return { key: 'Declare the current position as the origin.', params: {} };
      // DM/PL
      if (mn === 'H') return { key: 'Set the origin at the current blade position (H).', params: {}, caution: 'origin-here' };
      if (mn === ';:') return { key: 'DM/PL command header.', params: {} };
      if (mn === 'BP') return { key: 'Set blade pressure to {n}.', params: { n: num(0) } };
      if (mn === 'V') return { key: 'Set velocity to {n} cm/s.', params: { n: num(0) } };
      if (mn === 'P') return { key: 'Select pen {n}.', params: { n: num(0) } };
      if (mn === 'A') return { key: 'Absolute coordinates from here on.', params: {} };
      if (mn === 'I') return { key: 'Relative (incremental) coordinates from here on.', params: {}, caution: 'relative' };
      if (mn === 'G21') return { key: 'Units: millimetres.', params: {} };
      if (mn === 'G20') return { key: 'Units: inches.', params: {} };
      if (mn === 'G90') return { key: 'Absolute coordinates from here on.', params: {} };
      if (mn === 'G91') return { key: 'Relative (incremental) coordinates from here on.', params: {} };
      if (mn === 'F') return { key: 'Feed rate {n} {unit}/min.', params: { n: num(0), unit } };
      if (/^[-\d.,]/.test(step.stmt)) {
        const nums = step.stmt.split(',').map(Number).filter(Number.isFinite);
        if (nums.length >= 2) return { key: 'Roland page size {w} × {h} mm.', params: { w: n(nums[0] / 40), h: n(nums[1] / 40) } };
      }
      if (step.mnemonic.startsWith('$')) return { key: 'grbl control: {s}', params: { s: step.stmt } };
      return { key: '{mn}: {stmt}', params: { mn: step.mnemonic, stmt: step.stmt } };
    }
    case 'query': {
      const key = QUERY_NOTE[step.mnemonic] ?? 'Ask the machine something ({mn};) — expects a reply.';
      return { key, params: { mn: step.mnemonic } };
    }
    case 'travel':
      if (!step.moved) {
        // A bare PA; / PR; moves nothing: it picks the mode every later coordinate is read in.
        if (step.mnemonic === 'PA') return { key: 'Absolute plotting mode from here on.', params: {} };
        if (step.mnemonic === 'PR') return { key: 'Relative plotting mode from here on.', params: {}, caution: 'relative' };
        return { key: 'Raise the pen / blade.', params: {} };
      }
      if (isArc(step.mnemonic)) return { key: 'Trace arc ({mn}) · {d} {unit} with the pen up.', params: { ...motionParams(), mn: step.mnemonic }, caution: motionCaution() };
      return { key: 'Pen up → ({x}, {y}) {unit} · {d} {unit} of travel.', params: motionParams(), caution: motionCaution() };
    case 'cut':
      if (!step.moved) return { key: 'Lower the pen / blade here.', params: {} };
      if (isArc(step.mnemonic)) return { key: 'Cut arc ({mn}) · {d} {unit} of blade-down.', params: { ...motionParams(), mn: step.mnemonic }, caution: motionCaution() };
      return { key: 'Cut to ({x}, {y}) {unit} · {d} {unit} of blade-down.', params: motionParams(), caution: motionCaution() };
    case 'vendor':
      return { key: 'Page eject — advance the sheet out (Roland !PG).', params: {}, caution: 'eject' };
    case 'end':
      return { key: 'End of program / page.', params: {} };
    default:
      return { key: 'Unrecognised statement: {s}', params: { s: step.stmt.slice(0, 40) } };
  }
}

/** The sentence in the operator's language: the key through `tr` (the app's
 *  `t()`, a plain lookup — the translated template keeps its `{name}`
 *  placeholders), then the values filled in. The one piece of interpolation
 *  `t()` lacks lives here. */
export function renderStepNote(note: StepNote, tr: (s: string) => string = s => s): string {
  return tr(note.key).replace(/\{(\w+)\}/g, (_m, name: string) => note.params[name] ?? '');
}

/** One English sentence describing what a step does (the caution is the
 *  UI's to show — see `describeStep`). */
export function explainStep(step: RunStep, unit: 'mm' | 'in' = 'mm'): string {
  return renderStepNote(describeStep(step, unit));
}


/* ------------------------------------------------------------------ *
 * Live position parsing — turns status-query replies into structured
 * numbers for the console's position readout.
 */

export interface MachinePosition {
  x: number;
  y: number;
  penDown?: boolean;
  /** grbl state word (Idle / Run / Hold:0 / Alarm …). */
  state?: string;
}

/** Parse an OA;/OB;/OC; (HP-GL) or ? (grbl status report) reply into a
 *  machine position in the operator's unit. Null when unparseable. */
export function parsePositionReply(format: OutputFormat, reply: string, unit: 'mm' | 'in' = 'mm'): MachinePosition | null {
  const raw = reply.replace(/[\r\n;]+$/g, '').replaceAll(ETX, '').trim();
  if (!raw) return null;
  if (format === 'gcode') {
    // <Idle|MPos:10.500,20.000,5.000|FS:400,0> / <Run|WPos:…>
    // The buffer also holds whatever piled up in front of the report — the
    // boot banner, the `ok` of every job line already executed — so take the
    // LAST report in it rather than anchoring at the start.
    const m = [...raw.matchAll(/<(\w+)(?::\d+)?\|(?:[A-Za-z]+:)?(M|W)Pos:(-?[\d.]+),(-?[\d.]+)/g)].pop();
    if (!m) return null;
    return { x: Number(m[3]), y: Number(m[4]), state: m[1] };
  }
  const nums = raw.split(',').map(Number);
  if (nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) {
    const per = unit === 'in' ? 1016 : 40;
    return {
      x: nums[0] / per,
      y: nums[1] / per,
      penDown: nums.length >= 3 ? nums[2] === 1 : undefined,
    };
  }
  return null;
}

/** Page rectangle from an OH; (hard-clip limits) reply, in the operator's
 *  unit. Null when unparseable. */
export function parsePageReply(reply: string, unit: 'mm' | 'in' = 'mm'): { x0: number; y0: number; x1: number; y1: number } | null {
  const raw = reply.replace(/[\r\n;]+$/g, '').replaceAll(ETX, '').trim();
  if (!raw) return null;
  const nums = raw.split(',').map(Number);
  if (nums.length < 4 || !nums.slice(0, 4).every(n => Number.isFinite(n))) return null;
  const per = unit === 'in' ? 1016 : 40;
  return { x0: nums[0] / per, y0: nums[1] / per, x1: nums[2] / per, y1: nums[3] / per };
}

/** X/Y travel limits from a grbl `$$` settings reply — $130/$131 are the
 *  max-travel soft limits in mm (grbl's `$#` prints offsets instead, so
 *  travel genuinely lives in `$$`). Null when the lines aren't there;
 *  callers skip the off-page jog warning rather than guessing. */
export function parseTravelReply(reply: string): { x: number; y: number } | null {
  const x = reply.match(/\$130=([\d.]+)/);
  const y = reply.match(/\$131=([\d.]+)/);
  if (!x || !y) return null;
  const xv = Number(x[1]);
  const yv = Number(y[1]);
  if (!Number.isFinite(xv) || !Number.isFinite(yv) || xv <= 0 || yv <= 0) return null;
  return { x: xv, y: yv };
}

/** Best-effort format sniff for loaded machine-code files: HP-GL vs grbl
 *  G-code. HP-GL is the fallback — most .plt content has no header. */
export function sniffFormat(text: string): OutputFormat {
  const head = text.slice(0, 4000).toUpperCase();
  if (/;(PU|PD|IN|SP|VS|FS)/.test(head) || /^(PU|PD|IN|SP|VS|FS)/m.test(head) || /^\s*;:/.test(head)) return 'hpgl'; // DM/PL rides in the HP-GL family
  if (/(^|\n)\s*(G0|G1|G2|G3|G20|G21|G90|G91|M3|M5|M30|\$)/.test(head)) return 'gcode';
  return 'hpgl';
}
