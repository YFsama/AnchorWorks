import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES, PRINTER_STATUS_BITS, PRINTER_ATTRIBUTE_BITS, JOB_STATUS_BITS,
  normalizeCode, lookupErrorCode, diagnose, windowsErrorNumber, errorCodeById,
  SOURCE_LABEL, SEVERITY_LABEL, FAMILY_LABEL, TOOL_LABEL, HEALTH_LABEL, inkColor,
  type DiagnoseInput,
} from '../printerErrors';
import { zhDict } from '../i18n-zh';
import type { St2Status } from '../epsonMaint';

const st2 = (over: Partial<St2Status> = {}): St2Status => ({
  status: 'Idle (ready)', errors: [], warnings: [], errorIds: [], warningIds: [],
  ink: [
    { cartridge: 'Black', color: 'Black', level: 80 },
    { cartridge: 'Cyan', color: 'Cyan', level: 60 },
    { cartridge: 'Magenta', color: 'Magenta', level: 70 },
    { cartridge: 'Yellow', color: 'Yellow', level: 90 },
  ],
  maintenanceBoxes: [], unknown: [], ...over,
});

const base = (over: Partial<DiagnoseInput> = {}): DiagnoseInput => ({
  st2: null, spooler: null, jobs: null, waste: null,
  printer: { name: 'EPSON ET-2800 Series', isEpson: true }, shell: 'tauri',
  queried: false, gotReply: false, now: 1_000_000, ...over,
});

describe('knowledge base integrity', () => {
  it('has unique ids and at least one fix per entry', () => {
    const ids = ERROR_CODES.map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of ERROR_CODES) {
      expect(e.title.length, e.id).toBeGreaterThan(0);
      expect(e.cause.length, e.id).toBeGreaterThan(0);
      expect(e.fixes.length, e.id).toBeGreaterThan(0);
      expect(e.fixes.every(f => f.length > 0), e.id).toBe(true);
      expect(e.id.startsWith(`${e.family}.`), e.id).toBe(true);
    }
  });

  it('every entry id diagnose() can emit exists', () => {
    for (const id of ['epson-st2.waste-overflow', 'epson-st2.box-full', 'epson-st2.ink-low', 'epson-st2.ink-out', 'epson-st2.black-only',
      'epson-st2.cleaning-disabled', 'spooler-job.stuck', 'app.web-shell', 'app.no-reply', 'app.non-epson', 'windows-print.none']) {
      expect(errorCodeById(id), id).not.toBeNull();
    }
  });

  it('pins the WinSpool bit values it decodes', () => {
    expect(PRINTER_STATUS_BITS.OUTPUT_BIN_FULL).toBe(0x800);
    expect(PRINTER_STATUS_BITS.USER_INTERVENTION).toBe(0x100000);
    expect(PRINTER_STATUS_BITS.OFFLINE).toBe(0x80);
    expect(PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE).toBe(0x400);
    expect(PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI).toBe(0x800);
    expect(JOB_STATUS_BITS.BLOCKED_DEVQ).toBe(0x200);
    expect(JOB_STATUS_BITS.PAPEROUT).toBe(0x40);
  });

  it('every knowledge-base text has a Chinese translation', () => {
    const missing: string[] = [];
    for (const e of ERROR_CODES) {
      // Word-like codes (Error, Needs attention) render through t(); bare codes
      // (E-01, 0x97, ST2 0x10, 1722) are universal and stay as typed.
      const code = /(^|\s)[A-Za-z]{3,}/.test(e.code) && !/^ST2\b/.test(e.code) ? [e.code] : [];
      for (const s of [...code, e.title, e.cause, ...e.fixes]) if (!(s in zhDict)) missing.push(s);
    }
    for (const table of [SOURCE_LABEL, SEVERITY_LABEL, FAMILY_LABEL, TOOL_LABEL, HEALTH_LABEL]) {
      for (const s of Object.values(table)) if (!(s in zhDict)) missing.push(s);
    }
    expect(missing, `untranslated (${missing.length}):\n${missing.join('\n')}`).toEqual([]);
  });

  it('keeps every knowledge-base text a plain source literal (the static i18n guard needs it)', () => {
    // Entries built through helpers must still carry literal titles.
    expect(errorCodeById('epson-panel.0xE1')!.title).toBe('Printer error 0xE1 (carriage / ink system mechanism)');
    expect(errorCodeById('epson-panel.0xE9')!.title).toBe('Printer error 0xE9 (carriage / ink system mechanism)');
  });

  it('only ships codes with a named source', () => {
    for (const e of ERROR_CODES) expect(['epson', 'community', 'microsoft', 'app', 'konica-minolta'], e.id).toContain(e.source);
  });
});

describe('normalizeCode', () => {
  it('canonicalises hex codes however they are typed', () => {
    expect(normalizeCode('0x97')).toBe('0x97');
    expect(normalizeCode('97')).toBe('0x97');
    expect(normalizeCode('0X97')).toBe('0x97');
    expect(normalizeCode('x97')).toBe('0x97');
    expect(normalizeCode('error 0x97')).toBe('0x97');
    expect(normalizeCode('错误码 0xEA')).toBe('0xEA');
    expect(normalizeCode('EA')).toBe('0xEA');
    expect(normalizeCode('E1')).toBe('0xE1'); // one digit, no dash → hex
  });

  it('canonicalises Epson E/W/I codes with their leading zero', () => {
    expect(normalizeCode('E-01')).toBe('E-01');
    expect(normalizeCode('e01')).toBe('E-01');
    expect(normalizeCode('E 01')).toBe('E-01');
    expect(normalizeCode('W11')).toBe('W-11');
    expect(normalizeCode('E10')).toBe('E-10');
  });

  it('keeps six-digit and Windows error numbers as typed', () => {
    expect(normalizeCode('000031')).toBe('000031');
    expect(normalizeCode('034004')).toBe('034004');
    expect(normalizeCode('1722')).toBe('1722');
    expect(normalizeCode('Windows error 1801')).toBe('1801');
  });

  it('returns null for free text', () => {
    expect(normalizeCode('paper jam')).toBeNull();
    expect(normalizeCode('lights flashing alternately')).toBeNull();
    expect(normalizeCode('')).toBeNull();
  });
});

describe('lookupErrorCode', () => {
  it('finds exact codes', () => {
    expect(lookupErrorCode('0x97').entry?.id).toBe('epson-panel.0x97');
    expect(lookupErrorCode('E-11').entry?.id).toBe('epson-panel.E-11');
    expect(lookupErrorCode('10').entry?.id).toBe('epson-panel.E-10');
    expect(lookupErrorCode('000031').entry?.id).toBe('epson-panel.000031');
    expect(lookupErrorCode('1722').entry?.id).toBe('windows-print.spooler-stopped');
    expect(lookupErrorCode('0xE1').entry?.id).toBe('epson-panel.0xE1');
  });

  it('suggests entries for descriptions and light patterns', () => {
    const lights = lookupErrorCode('paper and ink lights flashing alternately');
    expect(lights.entry).toBeNull();
    expect(lights.suggestions.map(e => e.id)).toContain('epson-lights.pad');
    const jam = lookupErrorCode('ink pad service life');
    expect(jam.suggestions.length).toBeGreaterThan(0);
    expect(jam.suggestions.every(e => /pad/i.test(e.title) || /pad/i.test(e.cause))).toBe(true);
  });

  it('gives nothing for nonsense or an empty query', () => {
    expect(lookupErrorCode('zzzz qqqq')).toEqual({ entry: null, suggestions: [] });
    expect(lookupErrorCode('')).toEqual({ entry: null, suggestions: [] });
  });
});

describe('diagnose', () => {
  it('is healthy with a clean ST2 block', () => {
    const d = diagnose(base({ st2: st2(), queried: true, gotReply: true }));
    expect(d.issues).toEqual([]);
    expect(d.health).toBe('ok');
  });

  it('maps an ST2 waste-ink overflow to the reset tools', () => {
    const d = diagnose(base({ st2: st2({ errorIds: [0x10], errors: ['Waste ink pad counter overflow'] }), queried: true, gotReply: true }));
    expect(d.health).toBe('error');
    const waste = d.issues.find(i => i.id === 'epson-st2.waste-overflow')!;
    expect(waste.tools).toEqual(['read-waste', 'temp-reset', 'factory-reset']);
    expect(d.issues[0].id).toBe('epson-st2.waste-overflow');
  });

  it('flags empty and low ink from the ink table even without a warning id', () => {
    const s = st2({ ink: [
      { cartridge: 'Black', color: 'Black', level: 0 },
      { cartridge: 'Cyan', color: 'Cyan', level: 12 },
      { cartridge: 'Magenta', color: 'Magenta', level: 9 },
      { cartridge: 'Yellow', color: 'Yellow', level: 90 },
    ] });
    const d = diagnose(base({ st2: s, queried: true, gotReply: true }));
    expect(d.issues.map(i => i.id)).toEqual(['epson-st2.ink-out', 'epson-st2.ink-low']);
    expect(d.issues[0].detail).toBe('Black 0%');
    // Both low tanks merge into one issue with both details.
    expect(d.issues[1].detail).toBe('Cyan 12%, Magenta 9%');
  });

  it('reads the maintenance box level', () => {
    const full = diagnose(base({ st2: st2({ maintenanceBoxes: [{ level: 2 }] }) }));
    expect(full.issues.map(i => i.id)).toContain('epson-st2.box-full');
    const near = diagnose(base({ st2: st2({ maintenanceBoxes: [{ level: 1, resetCount: 2 }] }) }));
    expect(near.issues.map(i => i.id)).toEqual(['epson-st2.box-near-end']);
    expect(near.health).toBe('warn');
  });

  it('reports ST2 warning ids (ink low slots, black-only mode, cleaning disabled)', () => {
    const d = diagnose(base({ st2: st2({ warningIds: [0x11, 0x44, 0x52], warnings: ['Ink low (slot 1)'] }) }));
    expect(d.issues.map(i => i.id).sort()).toEqual(['epson-st2.black-only', 'epson-st2.cleaning-disabled', 'epson-st2.ink-low']);
    expect(d.issues.find(i => i.id === 'epson-st2.ink-low')!.detail).toBe('Cyan 60%');
  });

  it('falls back to label text when the parser kept no raw ids', () => {
    const legacy = { ...st2(), errorIds: undefined, warningIds: undefined, errors: ['error 0x1b'] } as unknown as St2Status;
    const d = diagnose(base({ st2: legacy }));
    expect(d.issues[0].id).toBe('epson-st2.fatal');
    expect(d.issues[0].detail).toBe('ST2 0x1b');
  });

  it('turns waste-counter readings into pad issues with the reset tools', () => {
    const over = diagnose(base({ waste: [{ label: 'Main waste pad', percent: 100 }] }));
    expect(over.issues[0]).toMatchObject({ id: 'epson-panel.E-10', severity: 'error', detail: 'Main waste pad 100%' });
    expect(over.issues[0].tools).toContain('factory-reset');
    const due = diagnose(base({ waste: [{ label: 'Main waste pad', percent: 87.4 }, { label: 'Borderless waste', percent: 12 }] }));
    expect(due.issues.map(i => i.id)).toEqual(['epson-panel.W-11']);
    expect(due.issues[0].detail).toBe('Main waste pad 87%');
    expect(due.health).toBe('warn');
  });

  it('decodes spooler flags and names "Use Printer Offline" apart from a real offline state', () => {
    const ticked = diagnose(base({ spooler: { status: 0, attributes: PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE } }));
    expect(ticked.issues.map(i => i.id)).toEqual(['spooler.work-offline']);
    expect(ticked.issues[0].tools).toEqual(['resume-queue']);
    expect(ticked.health).toBe('offline');
    const asleep = diagnose(base({ spooler: { status: PRINTER_STATUS_BITS.OFFLINE, attributes: 0 } }));
    expect(asleep.issues.map(i => i.id)).toEqual(['spooler.offline']);
    expect(asleep.health).toBe('offline');
  });

  it('lets a jam outrank offline', () => {
    const d = diagnose(base({ spooler: { status: PRINTER_STATUS_BITS.OFFLINE | PRINTER_STATUS_BITS.PAPER_JAM | PRINTER_STATUS_BITS.ERROR, attributes: 0 } }));
    expect(d.issues.map(i => i.id).sort()).toEqual(['spooler.error', 'spooler.offline', 'spooler.paper-jam']);
    expect(d.health).toBe('error');
  });

  it('reports a paused queue with the resume tool and normal states as info', () => {
    const d = diagnose(base({ spooler: { status: PRINTER_STATUS_BITS.PAUSED | PRINTER_STATUS_BITS.PRINTING | PRINTER_STATUS_BITS.POWER_SAVE, attributes: 0 } }));
    const ids = d.issues.map(i => i.id);
    expect(ids).toContain('spooler.paused');
    expect(ids).toContain('spooler.printing');
    expect(ids).toContain('spooler.power-save');
    expect(d.issues.find(i => i.id === 'spooler.paused')!.tools).toEqual(['resume-queue']);
    expect(d.health).toBe('error');
  });

  it('notes missing bidirectional support only for local Epson queues', () => {
    const local = diagnose(base({ spooler: { status: 0, attributes: 0 } }));
    expect(local.issues.map(i => i.id)).toEqual(['spooler.bidi-off']);
    expect(local.health).toBe('ok');
    const network = diagnose(base({ spooler: { status: 0, attributes: PRINTER_ATTRIBUTE_BITS.NETWORK } }));
    expect(network.issues).toEqual([]);
    const other = diagnose(base({ spooler: { status: 0, attributes: 0 }, printer: { name: 'HP LaserJet', isEpson: false } }));
    expect(other.issues.map(i => i.id)).toEqual(['app.non-epson']);
  });

  it('finds stuck and errored jobs in the queue', () => {
    const now = 10_000_000;
    const jobs = [
      { id: 1, document: 'Old', status: 0, pagesPrinted: 0, totalPages: 1, submittedMs: now - 45 * 60_000 },
      { id: 2, document: 'Err', status: JOB_STATUS_BITS.ERROR, pagesPrinted: 0, totalPages: 1, submittedMs: now - 1000 },
      { id: 3, document: 'Moving', status: JOB_STATUS_BITS.PRINTING, pagesPrinted: 1, totalPages: 2, submittedMs: now - 60 * 60_000 },
    ];
    const d = diagnose(base({ jobs, now }));
    expect(d.issues.map(i => i.id)).toEqual(['spooler-job.error', 'spooler-job.stuck']);
    expect(d.issues[0].detail).toBe('“Err”');
    expect(d.issues[1].detail).toBe('1 · 45 min');
    // A printing job that has waited long is not stuck.
    expect(d.issues.filter(i => i.id === 'spooler-job.stuck')).toHaveLength(1);
  });

  it('maps spooler error numbers onto the Windows entries', () => {
    expect(windowsErrorNumber('OpenPrinter failed for "X" (Windows error 1722: x)')).toBe(1722);
    expect(diagnose(base({ error: 'OpenPrinter failed (Windows error 1722)' })).issues.map(i => i.id)).toEqual(['windows-print.spooler-stopped']);
    expect(diagnose(base({ error: 'SetJob(delete job 3) failed — access denied (Windows error 5)' })).issues.map(i => i.id)).toEqual(['windows-print.access-denied']);
    expect(diagnose(base({ error: 'x (Windows error 1801)' })).issues.map(i => i.id)).toEqual(['windows-print.invalid-name']);
    expect(diagnose(base({ error: 'x (Windows error 3012)' })).issues.map(i => i.id)).toEqual(['windows-print.not-found']);
    // A spooler failure is not also "the printer stayed silent".
    expect(diagnose(base({ error: 'x (Windows error 1722)', queried: true })).issues.map(i => i.id)).not.toContain('app.no-reply');
  });

  it('explains web shells, silence and empty printer lists', () => {
    expect(diagnose(base({ shell: 'web' })).issues.map(i => i.id)).toEqual(['app.web-shell']);
    // The virtual printer works in every shell — no desktop-app note for it.
    expect(diagnose(base({ shell: 'web', virtual: true })).issues).toEqual([]);
    const silent = diagnose(base({ queried: true, gotReply: false }));
    expect(silent.issues.map(i => i.id)).toEqual(['app.no-reply']);
    expect(silent.health).toBe('unknown');
    expect(diagnose(base({ noPrinters: true })).issues.map(i => i.id)).toEqual(['windows-print.none']);
    expect(diagnose(base({ queried: true, gotReply: false, noPrinters: true })).issues.map(i => i.id)).toEqual(['windows-print.none']);
  });

  it('sorts by severity and keeps one issue per entry', () => {
    const d = diagnose(base({
      st2: st2({ errorIds: [0x04, 0x02], errors: ['Paper jam', 'Cover open'], warningIds: [0x10, 0x11], warnings: [] }),
      spooler: { status: PRINTER_STATUS_BITS.POWER_SAVE, attributes: 0 },
      shell: 'web',
    }));
    expect(d.issues.map(i => i.severity)).toEqual(['error', 'error', 'warning', 'info', 'info']);
    expect(new Set(d.issues.map(i => i.id)).size).toBe(d.issues.length);
    expect(d.health).toBe('error');
  });

  it('maps ink colours for the UI', () => {
    expect(inkColor('Cyan')).toBe('#19b5e6');
    expect(inkColor('Magenta')).toBe('#e6328f');
    expect(inkColor('Something')).toBe('#8a8a8a');
  });
});
