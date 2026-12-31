/**
 * Machine profiles — per-brand compatibility layer for HP-GL cutters and
 * grbl (G-code) engravers / pen plotters.
 *
 * A profile bundles everything that differs between cutter brands beyond
 * the dialects the HP-GL generator already knows (bare /
 * roland-camm / graphtec-fc / dmpl): the recommended serial knobs (most Chinese
 * clones ONLY work at 9600 with no flow control), brand force/speed
 * commands, what to send right after connecting, the eject command, and
 * operator notes ("quirks") from the field.
 *
 * `dialect` is OPTIONAL: profiles without one target grbl-class machines
 * that speak G-code (format 'gcode'), where HP-GL dialects, FS/VS and
 * IN;/!PG statements simply don't apply — their connect-init and
 * force/speed builders resolve to nothing.
 *
 * Honesty rule: only commands that are broadly documented go in here.
 * Machines whose force/speed can't be set reliably over HP-GL carry
 * `panelOnly: true` — the UI then says "set force on the machine panel"
 * instead of emitting a guess that silently does nothing.
 *
 * Everything a profile sets is a starting point the operator can override
 * in the dialog; picking a profile just loads sane defaults + notes.
 */

import type { HpglDialect } from './plotter';
import type { FlowControl } from './plotterLink';

export interface MachineProfile {
  id: string;
  /** Brand shown in the picker. */
  brand: string;
  /** Short label, e.g. "CAMM-1 GX series". */
  label: string;
  /** Representative models — search bait for the operator. */
  models: string;
  /** HP-GL dialect. Undefined = G-code (grbl) machine — no HP-GL quirks. */
  dialect?: HpglDialect;
  baud: number;
  flowControl: FlowControl;
  /** Sane force (gf) / speed (cm/s) starting points for sign vinyl. */
  defaultForce: number;
  defaultSpeed: number;
  /** Force command in grams-force. Undefined → set on the panel. */
  forceCommand?: (gf: number) => string;
  /** Speed command in cm/s. Undefined → set on the panel. */
  speedCommand?: (cmSec: number) => string;
  /** Statements sent right after a successful connect (before any job). */
  connectInit?: (force: number, speed: number) => string;
  /** Sheet eject / feed command, shown as a quick action tip. */
  eject?: string;
  /** Whether OE / OH / OA status queries are known to be answered. */
  statusQueries: boolean;
  /** Operator notes rendered under the profile picker. */
  quirks: string[];
  /** True when force/speed must be dialed in on the machine's panel. */
  panelOnly: boolean;
}

const graphtecForce = (gf: number) => (gf > 0 ? `FS${Math.round(gf)};` : '');
const graphtecSpeed = (cmSec: number) => (cmSec > 0 ? `VS${Math.round(cmSec)};` : '');

export const MACHINE_PROFILES: MachineProfile[] = [
  {
    id: 'generic-hpgl',
    brand: 'Generic',
    label: 'Generic HP-GL (unknown cutter)',
    models: 'HP 7475-style pen plotters, unlisted cutters',
    dialect: 'bare',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    eject: 'PG;',
    statusQueries: true,
    panelOnly: true,
    quirks: [
      'Vanilla IN; SP1; PU/PD output — start here when the brand is unknown.',
      'Force and speed are set on the machine panel (no HP-GL commands).',
    ],
  },
  {
    id: 'roland-camm1',
    brand: 'Roland',
    label: 'CAMM-1 GX / GS series',
    models: 'GX-24, GX-400/500/640, GS-24',
    dialect: 'roland-camm',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 50,
    defaultSpeed: 30,
    forceCommand: graphtecForce,   // CAMM-1 accepts FS/VS like the driver emits
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;PA;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: true,
    panelOnly: false,
    quirks: [
      'Job files start with the page-size number statement + CT1 (cut mode) — the Roland dialect does this automatically.',
      'Overcut is set with TB (already exposed in the machine options as Roland overcut units).',
      'Serial is 9600 8N1; hardware flow control is not wired on the GX serial port.',
    ],
  },
  {
    id: 'roland-pnc',
    brand: 'Roland',
    label: 'CAMM-1 PNC (legacy)',
    models: 'PNC-950/1000/1100/1410',
    dialect: 'roland-camm',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 45,
    defaultSpeed: 20,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'Older firmware: keep speed ≤ 20 cm/s and avoid very long single statements.',
      'Often ignores status queries — a silent console log is normal on these.',
    ],
  },
  {
    id: 'graphtec-ce',
    brand: 'Graphtec',
    label: 'CE Lite / Craft Robo / CE3000',
    models: 'CE3000-4, CE Lite-50, Craft Robo CC200',
    dialect: 'graphtec-fc',
    baud: 9600,
    flowControl: 'software',
    defaultForce: 40,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;PA;${graphtecForce(f)}${graphtecSpeed(s)}`,
    statusQueries: true,
    panelOnly: false,
    quirks: [
      'Prefers PA (absolute plot) mode — the Graphtec dialect header includes it.',
      'Serial wants XON/XOFF software flow control; the driver default is 9600.',
      'ARMS mark-reading supported: Type 1 circle / Type 2 square marks, arm length 4-20 mm — keep marks at least 50 mm from the sheet edges and the mark rectangle at least 60x60 mm.',
      'Blade offset: 0.25 mm is typical for a 45° blade — set it in the machine options before cutting fine detail.',
    ],
  },
  {
    id: 'graphtec-fc',
    brand: 'Graphtec',
    label: 'FC / CE Pro / CE7000 series',
    models: 'FC8000, FC9000, CE5000, CE6000, CE7000',
    dialect: 'graphtec-fc',
    baud: 19200,
    flowControl: 'software',
    defaultForce: 55,
    defaultSpeed: 30,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;PA;${graphtecForce(f)}${graphtecSpeed(s)}`,
    statusQueries: true,
    panelOnly: false,
    quirks: [
      'Condition (force/speed) can also be set per-slot on the panel; FS/VS here override the active slot.',
      'USB shows up as a virtual COM port — baud is whatever the Graphtec driver exposes (often 19200/38400).',
      'ARMS mark-reading supported: Type 1 circle / Type 2 square marks, arm length 4-20 mm — keep marks at least 50 mm from the sheet edges and the mark rectangle at least 60x60 mm.',
      'Blade offset: 0.25 mm is typical for a 45° blade — set it in the machine options before cutting fine detail.',
    ],
  },
  {
    id: 'china-clone',
    brand: 'Roland-compatible (China)',
    label: 'Artcut family: Rabbit / Teneth / Redsail / Refine / Seiki / SkyCut…',
    models: '文泰/Artcut, Rabbit/King Rabbit HX, Teneth TH/T/TS/TK, Redsail RS-C, Refine MH/EH, Seiki SK, SkyCut C/D, Saga, ANJC, MeiHua',
    dialect: 'roland-camm',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 60,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'This is the 文泰/Artcut ecosystem: Roland CAMM flavour at 9600 baud, HP-GL and DM-PL on most boards.',
      'Tiny receive buffers — keep flow control on "none (paced)" so the app throttles itself; raw dumping drops bytes mid-job.',
      'A job that stops half-way or cuts garbage on a long run is a board losing bytes at wire rate: switch on "Slow, compatible sending" (machine bar › Troubleshoot).',
      'Vendor software (ArtCut, SignTools) sets RTS/CTS. That is fine on a cable that wires CTS; on a USB adapter that does not, hardware flow blocks all output — none (paced) works either way.',
      'Some of these boards ignore relative moves (PR) and reject negative coordinates: this app sends absolute PU/PA only, never negative.',
      'Most clones ignore OE/OH status queries; judge the connection by the nudge (the head moves) instead.',
      'If corners lift, raise the TB overcut; if vinyl tears, drop force 10 gf at a time.',
    ],
  },
  {
    id: 'jinka-jk',
    brand: 'Jinka 金卡 (Hefei Kaxing)',
    label: 'JK / PixMax / GoldCut — and the later NXL/PE/XE/HE boards',
    models: 'JK720, JK721, JK361–1351, PixMax 720/721/1350/PME, GoldCut JK721, NXL, PE/XE/HE, XL Pro/PRO 721/1351, GH',
    dialect: 'roland-camm',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 60,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'JK boards (and the PixMax / GoldCut rebadges) speak HP-GL at 9600 8N1 — the panel default after RESET; RESET also restores that baud.',
      'Their CH340 link overflows the buffer on a long single line and the board crashes: one statement per line (this app writes one per line) and paced writes.',
      'A job that stops half-way or cuts garbage is the board losing bytes at wire rate: switch on "Slow, compatible sending" (machine bar › Troubleshoot).',
      'Vendor jobs end with PU0,0;!PG; — jobs here return to the origin and eject the same way unless the sheet feed is switched off.',
      'Later boards (NXL/PE/XE/HE) auto-detect DM-PL and HP-GL. The XL Pro / PRO is a USB printer-class device with no COM port unless its USB mode is set to Virtual COM.',
      'Speed/force: the 2019 JK-1351 ignores VS/FS (panel only); a 2025 JK-720 took software speed. Leave speed and force blank unless you know yours listens.',
      'ArtCut asks for RTS/CTS "sequential control" — only on a cable that wires CTS; otherwise keep none (paced). The origin is set on the panel.',
    ],
  },
  {
    id: 'liyu-tc',
    brand: 'Liyu 力宇',
    label: 'TC / TMC series (fixed 19200)',
    models: 'TC631, TC801, TC1061, TC1261, TMC series',
    dialect: 'roland-camm',
    baud: 19200,
    flowControl: 'none',
    defaultForce: 60,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'The TC/TMC manual fixes the baud at 19200 — not 9600 like most clones. The SC series is 9600: use the Roland-compatible (China) profile for it.',
      'Understands DM/PL and HP-GL; Cadlink ships it as a DM-PL device. HP-GL cuts fine here; DM-PL is the "DM/PL boards" profile / machine command type.',
      'USB is the plotter’s own CDC ("CDC RS-232 Emulation Demo"), not a CH340 — it gets no cutter-adapter hint, so pick the port by hand the first time.',
      'Use either USB or the COM port, never both at once (manual). The origin is the carriage position when LOCAL is confirmed; the 8 MB buffer keeps a job through a power-off.',
      'SignTools sets hardware RTS/CTS. Fine on a cable that wires CTS; otherwise none (paced) works either way.',
    ],
  },
  {
    id: 'vicsign',
    brand: 'Vicsign 维克赛',
    label: 'HL / HP / HS / HW series (38400, origin lower right)',
    models: 'HL/HP/HS/HSF/HSQ 330–1600, HW/HWF 330–1600, Q3',
    dialect: 'roland-camm',
    baud: 38400,
    flowControl: 'none',
    defaultForce: 60,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'The HW and HS manuals set 38400 8N1 with RTS/CTS; SignTools uses 9600 for older HL/HP models — try 38400 first, then 9600.',
      'The origin is the LOWER RIGHT corner of the work area and X grows leftward: the Origin button clears the coordinates there. A job placed "at the blade" comes out mirrored — switch on Mirror for text; a proper right-hand origin is on the backlog.',
      'FTDI USB cable (FT232R); RS-232, USB and SD slots. Reset clears the buffer.',
      'If nothing moves with hardware flow, the cable does not wire CTS — none (paced) works either way.',
    ],
  },
  {
    id: 'creation-pcut',
    brand: 'Creation / KingCut',
    label: 'PCut CT / CR / CS / CTN',
    models: 'CT630, CT1200, CTN-1390, CR630, CR1200, CS630, CS1200, CS1200H, KingCut A/CT/B',
    dialect: 'roland-camm',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 60,
    defaultSpeed: 25,
    forceCommand: graphtecForce,
    speedCommand: graphtecSpeed,
    connectInit: (f, s) => `IN;${graphtecForce(f)}${graphtecSpeed(s)}`,
    eject: '!PG;',
    statusQueries: false,
    panelOnly: false,
    quirks: [
      'CT models run at 9600 (SignTools); CS-1200 / KingCut / some PCut boards are reported at 38400 — both are panel settings, so try the other rate if the head stays still.',
      'A CT630 lifts the blade on "PU x,y" but does not travel: it needs "PU;" then "PAx,y;" — the form this app sends for every move.',
      'FTDI cable. Working drivers assert DTR and RTS on open and keep writes under ~4 KB — if nothing moves, assert DTR/RTS in the console.',
      '"DM/PL is more reliable" is the field report for some boards: switch the machine command type to DM-PL (the DM/PL boards profile) if a job misbehaves in HP-GL.',
      'SignTools sets hardware RTS/CTS. Fine on a cable that wires CTS; otherwise none (paced) works either way.',
    ],
  },
  {
    id: 'dmpl-boards',
    brand: 'DM/PL boards (China)',
    label: 'DM-PL — Refine RH360, Vevor KH-870, and any board set to DM/PL',
    models: 'Refine RH360, Vevor KH-870 / KH-720, Jinka JK (DM/PL setting), Creation PCut (DM/PL), Liyu (DM/PL), US Cutter MH',
    dialect: 'dmpl',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    connectInit: () => ';:H A L0 ECN',
    statusQueries: false,
    panelOnly: true,
    quirks: [
      'DM/PL output is built from InkCut, the EAGLE driver and board captures and has NOT been run on a real board yet — test with the test cut on scrap first, and send a diagnostic report either way.',
      'The header makes the blade\'s position the origin and the job starts there. Leave the head where the cut should begin.',
      'Force and speed are set on the panel: no Chinese DM/PL board is documented to take BP / V over the link.',
      'Coordinates are 0.025 mm steps, absolute and never negative; one command per line, back to the origin at the end.',
      'On the Vevor KH-870 the first coordinate moves the media, not the carriage: if the test square comes out rotated, this board is the reason.',
      'The Vevor KH-870 with the 0483:5750 USB id is a printer-class device with no COM port — switch its USB mode to Virtual COM first.',
    ],
  },
  {
    id: 'mimaki-cg',
    brand: 'Mimaki',
    label: 'CG series',
    models: 'CG-60SL, CG-130FX',
    dialect: 'bare',
    baud: 9600,
    flowControl: 'hardware',
    defaultForce: 0,
    defaultSpeed: 0,
    eject: 'PG;',
    statusQueries: true,
    panelOnly: true,
    quirks: [
      'Speaks standard HP-GL for geometry; cutting conditions live on the panel (no reliable FS/VS).',
      'Prefers hardware handshaking when the cable supports it.',
    ],
  },
  {
    id: 'summa',
    brand: 'Summa',
    label: 'SummaCut / S series',
    models: 'SummaCut D60/S140',
    dialect: 'bare',
    baud: 9600,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    eject: 'PG;',
    statusQueries: false,
    panelOnly: true,
    quirks: [
      'HP-GL geometry works with the bare dialect; force/speed/offset are panel settings.',
      'USB models expose a virtual COM port — 9600 works even when the label says otherwise.',
    ],
  },
  {
    id: 'gcc',
    brand: 'GCC',
    label: 'Puma / Expert / Jaguar',
    models: 'GCC Puma II, Expert II LX',
    dialect: 'bare',
    baud: 19200,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    eject: 'PG;',
    statusQueries: false,
    panelOnly: true,
    quirks: [
      'GCC defaults to 19200 8N1 on serial; check Communication in the panel if jobs stall.',
      'Force/speed/offset are set from the machine panel or GCC AAS software.',
    ],
  },
  {
    id: 'grbl-generic',
    brand: 'grbl',
    label: 'grbl pen plotter / spindle engraver',
    models: 'grbl 0.9 / 1.1 pen plotters, 3018-style CNC engravers',
    baud: 115200,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    statusQueries: true,
    panelOnly: true,
    quirks: [
      'G-code output with the Z-axis pen model — set pen-down/pen-up Z to match your tool.',
      'Serial is 115200 8N1 on virtually every grbl board (CP2102 / STM32 CDC adapters).',
      'After an alarm, run Unlock ($X) before motion; $H homes when limit switches are fitted.',
      'Spindle power % in the machine options adds M3/M5 with an S value; leave it empty for pen plotters.',
    ],
  },
  {
    id: 'grbl-laser',
    brand: 'grbl',
    label: 'grbl laser engraver',
    models: 'diode / CO2 laser boards running grbl (EleksMaker, Ortur-style)',
    baud: 115200,
    flowControl: 'none',
    defaultForce: 0,
    defaultSpeed: 0,
    statusQueries: true,
    panelOnly: true,
    quirks: [
      'Laser mode must be enabled on the controller: $32=1 (grbl laser mode) — otherwise M3 S… modulates the spindle instead.',
      'Set $30 (max spindle speed) to 1000 so power % maps cleanly: S = percent × 10.',
      'Spindle power % in the machine options adds M3 S…/M5 around the job — start low (10%) and step up with the laser gradient test.',
      'Eye protection: never run the laser without rated safety glasses for the diode/CO2 wavelength.',
    ],
  },
];

export function getMachineProfile(id: string | undefined): MachineProfile | null {
  if (!id) return null;
  return MACHINE_PROFILES.find(p => p.id === id) ?? null;
}

/** Force+speed statement for the profile's dialect (may be empty when
 *  the machine is panel-only). Falls back to the generic FS/VS pair for
 *  profile-less HP-GL setups; grbl (no-dialect) profiles have no HP-GL
 *  force/speed at all — G-code power is carried by M3/S in the job. */
export function profileForceSpeed(profile: MachineProfile | null, force: number, speed: number): string {
  if (!profile) return (force > 0 ? `FS${Math.round(force)};` : '') + (speed > 0 ? `VS${Math.round(speed)};` : '');
  if (!profile.dialect) return '';
  const f = profile.forceCommand?.(force) ?? '';
  const s = profile.speedCommand?.(speed) ?? '';
  return f + s;
}

/** Post-connect statement (IN + force/speed) or '' when the machine has
 *  nothing special to prime. grbl (no-dialect) profiles prime nothing —
 *  IN; is an HP-GL statement and would be an error on G-code machines. */
export function profileConnectInit(profile: MachineProfile | null, force: number, speed: number): string {
  if (!profile) return '';
  if (!profile.dialect) return '';
  if (profile.connectInit) return profile.connectInit(force, speed);
  if (profile.panelOnly) return 'IN;';
  return `IN;${profileForceSpeed(profile, force, speed)}`;
}
