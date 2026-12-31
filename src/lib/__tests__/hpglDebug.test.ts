import { describe, it, expect } from 'vitest';
import {
  buildMoveTo,
  buildJog,
  buildSetOrigin,
  buildAbortSnippet,
  buildCornerTour,
  buildForceSpeed,
  buildLaserTest,
  CAUTION_TEXT,
  describeStep,
  isQueryCommand,
  decodeReply,
  lintJob,
  renderStepNote,
  simulateMachineCode,
  explainStep,
  parsePositionReply,
  parsePageReply,
  parseTravelReply,
  sniffFormat,
  QUICK_COMMANDS, quickCommandsFor,
} from '../hpglDebug';
import { zhDict } from '../i18n-zh';

describe('buildJog', () => {
  it('emits a pen-up relative move in HP-GL plotter units (mm) — and leaves absolute mode behind', () => {
    expect(buildJog('hpgl', 10, 5, 'mm')).toBe('PU;PR400,200;PA;');
  });

  it('converts inches to 1016 units per inch', () => {
    expect(buildJog('hpgl', 1, -1, 'in')).toBe('PU;PR1016,-1016;PA;');
  });

  it('emits a grbl incremental jog for gcode', () => {
    expect(buildJog('gcode', 10, 5, 'mm', 1500)).toBe('$J=G91 G21 X10.00 Y5.00 F1500');
  });

  it('uses G20 when the unit is inches', () => {
    expect(buildJog('gcode', 1, 0, 'in', 1500)).toBe('$J=G91 G20 X1.000 Y0.000 F1500');
  });
});

describe('machine snippets', () => {
  it('builds origin-set commands per format', () => {
    expect(buildSetOrigin('hpgl')).toBe('IP;');
    expect(buildSetOrigin('gcode')).toBe('G92 X0 Y0');
  });

  it('builds abort snippets that stop the machine safely', () => {
    expect(buildAbortSnippet('hpgl')).toBe('PU;');
    expect(buildAbortSnippet('gcode')).toBe('!');
  });

  it('builds Graphtec force/speed statements, skipping zeros', () => {
    expect(buildForceSpeed(30, 20)).toBe('FS30;VS20;');
    expect(buildForceSpeed(0, 20)).toBe('VS20;');
    expect(buildForceSpeed(45, 0)).toBe('FS45;');
    expect(buildForceSpeed(0, 0)).toBe('');
  });
});

describe('isQueryCommand', () => {
  it('recognises HP-GL output commands', () => {
    expect(isQueryCommand('hpgl', 'OE;')).toBe(true);
    expect(isQueryCommand('hpgl', 'PA0,0;OH;')).toBe(true);
    expect(isQueryCommand('hpgl', 'IN;')).toBe(false);
    expect(isQueryCommand('hpgl', 'PD100,100;')).toBe(false);
  });

  it('recognises grbl report requests', () => {
    expect(isQueryCommand('gcode', '?')).toBe(true);
    expect(isQueryCommand('gcode', '$I')).toBe(true);
    expect(isQueryCommand('gcode', '$$')).toBe(true);
    expect(isQueryCommand('gcode', '$#')).toBe(true);
    expect(isQueryCommand('gcode', 'G0 X10')).toBe(false);
    expect(isQueryCommand('gcode', '$100=250')).toBe(false);
  });
});

describe('decodeReply', () => {
  it('decodes the HP-GL no-error code', () => {
    expect(decodeReply('hpgl', 'OE;', '0\r\n')).toBe('Error code 0: No error');
  });

  it('decodes the parity error code with the baud-rate hint', () => {
    expect(decodeReply('hpgl', 'OE;', '3')).toContain('baud rate');
  });

  it('decodes unknown vendor codes without crashing', () => {
    expect(decodeReply('hpgl', 'OE;', '99')).toContain('99');
  });

  it('decodes OH page limits into mm', () => {
    const out = decodeReply('hpgl', 'OH;', '0,0,11280,7920\r\n', 'mm');
    expect(out).toContain('282.00');
    expect(out).toContain('282 × 198 mm');
  });

  it('decodes OA position with pen state', () => {
    expect(decodeReply('hpgl', 'OA;', '400,200,0\r')).toBe('Position: (10.00, 5.00) mm · pen up');
    expect(decodeReply('hpgl', 'OA;', '400,200,1\r')).toContain('pen DOWN');
  });

  it('converts plotter units to inches when asked', () => {
    expect(decodeReply('hpgl', 'OA;', '1016,0,0\r', 'in')).toContain('(1.000, 0.000) in');
  });

  it('decodes grbl replies', () => {
    expect(decodeReply('gcode', '?', 'ok')).toBe('ok');
    expect(decodeReply('gcode', '?', 'error:9')).toContain('Locked');
    expect(decodeReply('gcode', '?', '<Idle|MPos:0.000,0.000,0.000|FS:0,0>')).toBe('State: Idle');
  });

  it('decodes a $$ settings table into a readable key=value list', () => {
    const out = decodeReply('gcode', '$$', '$0=10\r\n$32=1\r\n$130=300.000\r\nok');
    expect(out).toContain('3 settings');
    expect(out).toContain('$0=10');
    expect(out).toContain('$32=1');
    expect(out).toContain('$130=300.000');
    // long tables are truncated, not dumped wholesale
    const many = Array.from({ length: 20 }, (_, i) => `$${i}=1`).join('\r\n') + '\r\nok';
    expect(decodeReply('gcode', '$$', many)).toContain('…');
  });

  it('flags silence instead of an empty string', () => {
    expect(decodeReply('hpgl', 'OE;', '')).toBe('(no reply)');
    expect(decodeReply('hpgl', 'OE;', '\r\n')).toBe('(no reply)');
  });

  it('decodes the OS machine status word', () => {
    expect(decodeReply('hpgl', 'OS;', '1')).toBe('Machine status 1: Ready');
    expect(decodeReply('hpgl', 'OS;', '99')).toContain('99');
  });

  it('strips the ETX terminator some firmwares use', () => {
    expect(decodeReply('hpgl', 'OE;', '0\x03')).toBe('Error code 0: No error');
  });
});

describe('QUICK_COMMANDS', () => {
  it('every command has non-empty text except the composed force/speed one', () => {
    for (const cmd of QUICK_COMMANDS) {
      if (cmd.id !== 'force-speed') expect(cmd.command.length).toBeGreaterThan(0);
      expect(cmd.label.length).toBeGreaterThan(0);
      expect(cmd.description.length).toBeGreaterThan(0);
    }
  });

  it('splits cleanly between the two formats', () => {
    const hpgl = QUICK_COMMANDS.filter(c => c.formats?.includes('hpgl'));
    const gcode = QUICK_COMMANDS.filter(c => c.formats?.includes('gcode'));
    expect(hpgl.length).toBeGreaterThan(4);
    expect(gcode.length).toBeGreaterThan(3);
    expect(hpgl.some(c => c.id === 'error')).toBe(true);
    expect(gcode.some(c => c.id === 'status')).toBe(true);
  });
});

describe('lintJob — HP-GL', () => {
  it('accepts a generated-style bare job and reports plot extents', () => {
    const code = ['IN;', 'SP1;', 'PU400,800;', 'PD400,1200,800,1200;', 'PU0,0;', 'SP0;'].join('\n');
    const res = lintJob('hpgl', code, { unit: 'mm' });
    expect(res.ok).toBe(true);
    expect(res.issues).toHaveLength(0);
    expect(res.stats.penDownMoves).toBe(2);
    expect(res.stats.plot).toEqual({ w: 10, h: 10 });
  });

  it('flags an empty job', () => {
    const res = lintJob('hpgl', '   ');
    expect(res.ok).toBe(false);
    expect(res.issues.some(i => i.severity === 'error')).toBe(true);
  });

  it('flags a job with no pen-down moves', () => {
    const res = lintJob('hpgl', 'IN;PU100,100;');
    expect(res.issues.some(i => i.severity === 'error' && i.message.includes('pen-down'))).toBe(true);
  });

  it('warns when the plot runs left/below the origin', () => {
    const res = lintJob('hpgl', 'IN;PD-2000,100;');
    expect(res.issues.some(i => i.severity === 'warn' && i.message.includes('origin'))).toBe(true);
  });

  it('warns when the plot is taller than the declared page', () => {
    const res = lintJob('hpgl', 'IN;PD0,0,0,4000;', { unit: 'mm', paperHeightUnits: 50 });
    expect(res.issues.some(i => i.severity === 'warn' && i.message.includes('page'))).toBe(true);
  });

  it('tolerates Roland page statements and !PG, flags unknown mnemonics', () => {
    const roland = ['TB25;', '11280,7920;', 'CT1;', 'IN;', 'PD100,100;', '!PG;'].join('\n');
    expect(lintJob('hpgl', roland).issues.filter(i => i.message.includes('Unknown'))).toHaveLength(0);
    const dirty = lintJob('hpgl', 'IN;XX12;');
    expect(dirty.issues.some(i => i.severity === 'warn' && i.message.includes('XX12'))).toBe(true);
  });

  it('notes a missing IN as info only (still passes)', () => {
    const res = lintJob('hpgl', 'SP1;PD100,100;');
    expect(res.ok).toBe(true);
    expect(res.issues.every(i => i.severity === 'info')).toBe(true);
  });
});

describe('lintJob — G-code', () => {
  const good = [
    '; Anchorworks — G-code output',
    'G21 ; mm',
    'G90 ; absolute',
    'G0 Z5.000 F3000',
    'G0 X1.000 Y2.000 F3000',
    'G1 Z-1.000 F1500',
    'G1 X10.000 Y2.000 F1500',
    'G0 Z5.000 F3000',
    'M30 ; end',
  ].join('\n');

  it('accepts a generated-style job and reports plot extents', () => {
    const res = lintJob('gcode', good, { penDownZ: -1, penUpZ: 5 });
    expect(res.ok).toBe(true);
    expect(res.issues).toHaveLength(0);
    expect(res.stats.penDownMoves).toBe(1);
    expect(res.stats.plot?.w).toBeCloseTo(9, 3);
  });

  it('errors on cutting moves with no feed rate', () => {
    const res = lintJob('gcode', 'G21\nG90\nG1 Z-1\nG1 X10 Y0\nM30');
    expect(res.issues.some(i => i.severity === 'error' && i.message.includes('feed rate'))).toBe(true);
  });

  it('warns on negative coordinates (wrong origin / mirror)', () => {
    const res = lintJob('gcode', 'G21\nG90\nG0 Z5 F3000\nG0 X-5 Y0 F3000\nG1 Z-1 F1000\nG1 X-1 Y0 F1000\nM30');
    expect(res.issues.some(i => i.severity === 'warn' && i.message.includes('negative'))).toBe(true);
  });

  it('warns on missing unit selection and grbl settings writes', () => {
    const res = lintJob('gcode', 'G90\nG0 Z5 F1000\nG1 X1 F1000\nM30\n$$');
    expect(res.issues.some(i => i.message.includes('G20/G21'))).toBe(true);
    expect(res.issues.some(i => i.message.includes('grbl settings'))).toBe(true);
  });

  it('notes a missing M30 as info only', () => {
    const res = lintJob('gcode', 'G21\nG90\nG0 Z5 F1000\nG1 X1 F1000');
    expect(res.ok).toBe(true);
    expect(res.issues.some(i => i.severity === 'info' && i.message.includes('M30'))).toBe(true);
  });
});

describe('simulateMachineCode — HP-GL', () => {
  const square = ['IN;', 'SP1;', 'PU400,800;', 'PD400,1200,800,1200,800,800;', 'PU0,0;', 'SP0;'].join('\n');

  it('parses pen-down runs including the drop position', () => {
    const run = simulateMachineCode('hpgl', square, 'mm');
    // One cut polyline: (10,20) → (10,30) → (20,30) → (20,20)
    expect(run.cuts).toHaveLength(1);
    expect(run.cuts[0]).toEqual([[10, 20], [10, 30], [20, 30], [20, 20]]);
    expect(run.penDownMoves).toBe(3);
  });

  it('reports cut/travel lengths and the bbox in operator units', () => {
    const run = simulateMachineCode('hpgl', square, 'mm');
    expect(run.cutLen).toBeCloseTo(30, 6); // 10+10+10
    expect(run.travelLen).toBeGreaterThan(0);
    expect(run.bbox).toEqual({ minX: 0, minY: 0, maxX: 20, maxY: 30 });
  });

  it('converts to inches at 1016 units', () => {
    const run = simulateMachineCode('hpgl', 'IN;PD1016,0;', 'in');
    expect(run.cutLen).toBeCloseTo(1, 6);
  });

  it('classifies setup / query / vendor statements', () => {
    const run = simulateMachineCode('hpgl', ['TB25;', '11280,7920;', 'CT1;', 'OE;', 'PD400,400;', '!PG;'].join('\n'), 'mm');
    const kinds = Object.fromEntries(run.steps.map(s => [s.stmt, s.kind]));
    expect(kinds['TB25']).toBe('setup');
    expect(kinds['11280,7920']).toBe('setup');
    expect(kinds['CT1']).toBe('setup');
    expect(kinds['OE']).toBe('query');
    expect(kinds['!PG']).toBe('vendor');
  });

  it('returns an empty run for empty code', () => {
    const run = simulateMachineCode('hpgl', '  ');
    expect(run.steps).toHaveLength(0);
    expect(run.bbox).toBeNull();
  });
});

describe('simulateMachineCode — G-code', () => {
  const job = [
    'G21 ; mm',
    'G90 ; absolute',
    'G0 Z5.000 F3000',
    'G0 X1.000 Y2.000 F3000',
    'G1 Z-1.000 F1500',
    'G1 X10.000 Y2.000 F1500',
    'G0 Z5.000 F3000',
    'M30 ; end',
  ].join('\n');

  it('tracks the pen-drop position into the cut run', () => {
    const run = simulateMachineCode('gcode', job);
    expect(run.cuts).toHaveLength(1);
    expect(run.cuts[0]).toEqual([[1, 2], [10, 2]]);
    expect(run.penDownMoves).toBe(1);
    expect(run.cutLen).toBeCloseTo(9, 6);
  });

  it('classifies setup and end lines', () => {
    const run = simulateMachineCode('gcode', job);
    const kinds = Object.fromEntries(run.steps.map(s => [s.stmt, s.kind]));
    expect(kinds['G21 ; mm']).toBe('setup');
    expect(kinds['G90 ; absolute']).toBe('setup');
    expect(kinds['M30 ; end']).toBe('end');
    expect(kinds['G1 X10.000 Y2.000 F1500']).toBe('cut');
    expect(kinds['G0 X1.000 Y2.000 F3000']).toBe('travel');
  });

  it('handles relative mode', () => {
    const run = simulateMachineCode('gcode', 'G91\nG1 Z-1 F500\nG1 X10 Y0 F500\nG1 X0 Y10 F500');
    expect(run.cuts[0]).toEqual([[0, 0], [10, 0], [10, 10]]);
  });
});

describe('explainStep', () => {
  const explain = (stmt: string, format: 'gcode' | 'hpgl' = 'hpgl') => {
    const run = simulateMachineCode(format, stmt.includes(';') ? stmt : stmt, 'mm');
    return run.steps.length > 0 ? explainStep(run.steps[run.steps.length - 1], 'mm') : '';
  };

  it('explains common HP-GL statements in operator units', () => {
    expect(explain('IN;')).toContain('Initialize');
    expect(explain('FS30;')).toContain('30');
    expect(explain('VS20;')).toContain('20');
    expect(explain('PU;')).toContain('Raise');
    expect(explain('PD400,800;')).toContain('(10.00, 20.00)');
    expect(explain('OE;')).toContain('expects a reply');
    expect(explain('!PG;')).toContain('eject');
  });

  it('explains G-code setup and motion lines', () => {
    const pick = (code: string, needle: string) => {
      const run = simulateMachineCode('gcode', code);
      return explainStep(run.steps.find(s => s.stmt.includes(needle))!, 'mm');
    };
    expect(pick('G21', 'G21')).toContain('millimetres');
    expect(pick('G20', 'G20')).toContain('inches');
    expect(pick('G90', 'G90')).toContain('Absolute');
    expect(pick('M30', 'M30')).toContain('End');
  });
});

describe('describeStep', () => {
  const noteOf = (stmt: string, format: 'gcode' | 'hpgl' = 'hpgl') => {
    const run = simulateMachineCode(format, stmt, 'mm');
    const step = run.steps[run.steps.length - 1];
    return step ? describeStep(step, 'mm') : null;
  };

  it('names the one thing an operator should know before the machine runs the statement', () => {
    expect(noteOf('IN;')?.caution).toBe('origin-reset');
    expect(noteOf('!PG;')?.caution).toBe('eject');
    expect(noteOf('PU;PA-100,0;')?.caution).toBe('negative');
    expect(noteOf('PU;PR120,0;')?.caution).toBe('relative');
    expect(noteOf('PU;PA400,800;')?.caution).toBeUndefined();
    expect(noteOf('PU;')?.caution).toBeUndefined();
  });

  it('explains in translatable pieces and renders the same sentence explainStep always did', () => {
    const note = noteOf('PD400,800;')!;
    expect(note.key).toBe('Cut to ({x}, {y}) {unit} · {d} {unit} of blade-down.');
    expect(note.params).toMatchObject({ x: '10.00', y: '20.00', unit: 'mm' });
    expect(renderStepNote(note)).toBe(explainStep(simulateMachineCode('hpgl', 'PD400,800;', 'mm').steps[0], 'mm'));
    // The translator sees the whole sentence and keeps its placeholders; the values are then filled in as they are.
    const zh = (s: string) => (s.startsWith('Cut to') ? '刻到 ({x}, {y}) {unit} · 落刀 {d} {unit}。' : s);
    expect(renderStepNote(note, zh)).toBe('刻到 (10.00, 20.00) mm · 落刀 22.36 mm。');
    expect(noteOf('IN;')!.key).toBe('Initialize — reset the machine to power-on defaults.');
    expect(noteOf('SP1;')!.key).toBe('Select pen {n}.');
    expect(noteOf('SP0;')!.key).toBe('Stow the pen / blade.');
    expect(noteOf('PA;')!.key).toBe('Absolute plotting mode from here on.');
    expect(noteOf('PR;')!.key).toBe('Relative plotting mode from here on.');
    expect(noteOf('FS30;')!.params).toEqual({ n: '30' });
    expect(noteOf('TB25;')!.params).toEqual({ n: '25', mm: '0.63' });
  });

  it('every sentence it can produce has a Chinese entry — the keys reach t() through data', () => {
    const hpgl = [
      'IN;', 'SP1;', 'SP0;', 'PA;', 'PR;', 'FS30;', 'VS20;', 'TB25;', '11280,7920;', 'CT1;', 'IP;', 'ZZ123;',
      'OA;', 'OB;', 'OC;', 'OD;', 'OE;', 'OF;', 'OH;', 'OI;', 'OK;', 'OL;', 'OP;', 'OS;', 'OT;', 'OW;', 'OZ;',
      'PU;', 'PD400,800;', 'PU;PA400,800;', 'PU;PA-40,0;', 'PU;PR40,0;', 'PU;PR-40,0;',
      'PU;PA400,400;CI200;', 'PU;PA400,400;PD;CI200;', 'PU;PA400,400;AA800,400,90;', 'PU;PA400,400;PD;AA800,400,90;',
      '!PG;', 'PU;PA0,0;',
    ];
    const gcode = ['G21', 'G20', 'G90', 'G91', 'F1500', '$H', 'M30', 'G0 X10 Y10', 'G1 X10 Y10', 'M3 S1000'];
    const dmpl = [';:H A L0 ECN', ';: A L0 ECN', 'U 400,800', 'D 800,800', 'U -40,0', ';:I\nU 40,0', 'BP60', 'V20', 'P1', 'L0', 'EC1', '@', 'ZZ1'];
    const keys = new Set<string>(Object.values(CAUTION_TEXT));
    for (const stmt of hpgl) for (const step of simulateMachineCode('hpgl', stmt, 'mm').steps) keys.add(describeStep(step).key);
    for (const stmt of dmpl) for (const step of simulateMachineCode('hpgl', stmt, 'mm').steps) keys.add(describeStep(step).key);
    for (const cmd of quickCommandsFor('dmpl')) keys.add(cmd.label);
    for (const stmt of gcode) for (const step of simulateMachineCode('gcode', stmt, 'mm').steps) keys.add(describeStep(step).key);
    expect(keys.size).toBeGreaterThan(25);
    const missing = [...keys].filter(k => !(k in zhDict));
    expect(missing).toEqual([]);
  });
});

describe('parsePositionReply', () => {
  it('parses HP-GL OA replies including pen state', () => {
    expect(parsePositionReply('hpgl', '400,800,1\r', 'mm')).toEqual({ x: 10, y: 20, penDown: true });
    expect(parsePositionReply('hpgl', '400,800,0', 'mm')).toEqual({ x: 10, y: 20, penDown: false });
    expect(parsePositionReply('hpgl', '1016,0,1', 'in')).toEqual({ x: 1, y: 0, penDown: true });
  });

  it('parses grbl MPos/WPos status reports with the state word', () => {
    expect(parsePositionReply('gcode', '<Idle|MPos:10.500,20.000,5.000|FS:0,0>')).toEqual({ x: 10.5, y: 20, state: 'Idle' });
    expect(parsePositionReply('gcode', '<Run|WPos:1.0,2.0,0.0>')).toEqual({ x: 1, y: 2, state: 'Run' });
    // Sub-state variants like Hold:0 keep the bare word.
    expect(parsePositionReply('gcode', '<Hold:0|MPos:0.000,0.000,0.000>')?.state).toBe('Hold');
  });

  it('returns null for silence or garbage', () => {
    expect(parsePositionReply('hpgl', '')).toBeNull();
    expect(parsePositionReply('hpgl', '\r\n')).toBeNull();
    expect(parsePositionReply('gcode', 'ok')).toBeNull();
  });
});

describe('parsePageReply', () => {
  it('parses OH hard-clip limits into the operator unit', () => {
    expect(parsePageReply('0,0,11280,7920\r\n', 'mm')).toEqual({ x0: 0, y0: 0, x1: 282, y1: 198 });
    expect(parsePageReply('0,0,10160,10160', 'in')).toEqual({ x0: 0, y0: 0, x1: 10, y1: 10 });
  });

  it('returns null for short or non-numeric replies', () => {
    expect(parsePageReply('')).toBeNull();
    expect(parsePageReply('0,0')).toBeNull();
    expect(parsePageReply('a,b,c,d')).toBeNull();
  });
});

describe('MachineRun.segs — statement tagging', () => {
  it('tags each polyline with the statement that produced it', () => {
    const code = ['IN;', 'PU400,800;', 'PD400,1200,800,1200;', 'PU0,0;'].join('\n');
    const run = simulateMachineCode('hpgl', code, 'mm');
    expect(run.segs.map(s => ({ down: s.penDown, step: s.stepIndex }))).toEqual([
      { down: false, step: 1 }, // PU400,800 travel to the start point
      { down: true, step: 2 },  // PD… (pen drops, then cuts)
      { down: false, step: 3 }, // PU0,0 travel
    ]);
  });

  it('keeps seg points identical to the cuts/travels arrays', () => {
    const code = 'IN;PU400,800;PD400,1200,800,1200;';
    const run = simulateMachineCode('hpgl', code, 'mm');
    expect(run.segs.filter(s => s.penDown).map(s => s.pts)).toEqual(run.cuts);
    expect(run.segs.filter(s => !s.penDown).map(s => s.pts)).toEqual(run.travels);
  });
});

describe('HP-GL arcs — AA / AR / CI', () => {
  it('flattens CI into a full circle with the right length and extents', () => {
    // Center (10,10) mm, r = 10 mm → circle 2π·10 ≈ 62.83 mm plus the
    // drop-to-circle and return-to-center radii (10 + 10 mm).
    const run = simulateMachineCode('hpgl', 'IN;PU400,400;PD;CI400;', 'mm');
    expect(run.cutLen).toBeGreaterThan(80);
    expect(run.cutLen).toBeLessThan(85);
    expect(run.bbox?.minX).toBeCloseTo(0, 1);
    expect(run.bbox?.maxX).toBeCloseTo(20, 1);
    expect(run.bbox?.minY).toBeCloseTo(0, 1);
    // CI ends back at the circle center.
    const last = run.steps[run.steps.length - 1];
    expect(last.to).toEqual([10, 10]);
  });

  it('flattens AA quarter arcs with honest extents', () => {
    // Start (0,0), center (10,0) mm, sweep +90° CCW → arc ends at (10,-10).
    const run = simulateMachineCode('hpgl', 'IN;PU0,0;PD;AA400,0,90;', 'mm');
    expect(run.cutLen).toBeGreaterThan(14);   // π·10/2 ≈ 15.7
    expect(run.cutLen).toBeLessThan(17);
    expect(run.bbox?.minY).toBeCloseTo(-10, 1);
    expect(run.bbox?.maxX).toBeCloseTo(10, 1);
  });

  it('classifies arcs as cut/travel statements, not setup', () => {
    const run = simulateMachineCode('hpgl', 'IN;PD;CI400;', 'mm');
    const ci = run.steps.find(s => s.stmt.startsWith('CI'));
    expect(ci?.kind).toBe('cut');
    expect(ci?.moved).toBe(true);
  });

  it('lint accepts AA/AR/CI without unknown warnings and tracks extents', () => {
    const res = lintJob('hpgl', 'IN;PD;CI400;', { unit: 'mm' });
    expect(res.issues.some(i => i.message.includes('Unknown'))).toBe(false);
    expect(res.stats.plot?.h).toBeCloseTo(20, 1);
    const ar = lintJob('hpgl', 'IN;PD0,0;AR400,0,90;', { unit: 'mm' });
    expect(ar.issues.some(i => i.message.includes('Unknown'))).toBe(false);
  });
});

describe('sniffFormat', () => {
  it('recognises HP-GL by its statement verbs', () => {
    expect(sniffFormat('IN;SP1;PU100,100;PD200,200;')).toBe('hpgl');
    expect(sniffFormat('PU 10 20;PD 30 40;')).toBe('hpgl');
  });

  it('recognises grbl G-code by motion codes and $ commands', () => {
    expect(sniffFormat('; job\nG21\nG90\nG0 Z5\nG1 X10 F1500\nM30')).toBe('gcode');
    expect(sniffFormat('$X\n$H\n?')).toBe('gcode');
  });

  it('falls back to HP-GL for headerless .plt-style content', () => {
    expect(sniffFormat('100,200,300,400\n')).toBe('hpgl');
  });
});

describe('buildMoveTo', () => {
  it('emits an absolute pen-up move in HP-GL plotter units — saying PA; first', () => {
    // `PU;` then `PAx,y;`: `PUx,y` lifts but does not travel on a Creation CT630.
    expect(buildMoveTo('hpgl', 10, 5, 'mm')).toBe('PA;PU;PA400,200;');
    expect(buildMoveTo('hpgl', 1, 0, 'in')).toBe('PA;PU;PA1016,0;');
    expect(buildMoveTo('hpgl', 0, 0, 'mm')).toBe('PA;PU;PA0,0;'); // home
    expect(buildMoveTo('hpgl', 10, 5, 'mm')).not.toMatch(/^PA;PU\d/);
  });

  it('the Feed quick command moves relatively and hands absolute mode back too', async () => {
    const { QUICK_COMMANDS } = await import('../hpglDebug');
    for (const c of QUICK_COMMANDS.filter(cmd => (cmd.formats ?? []).includes('hpgl') && /PR/.test(cmd.command))) {
      expect(c.command.endsWith('PA;'), c.id).toBe(true);
    }
    expect(QUICK_COMMANDS.find(c => c.id === 'feed')?.command).toBe('PU;PR0,-2000;PA;');
  });

  it('emits an absolute grbl jog for gcode', () => {
    expect(buildMoveTo('gcode', 10, 5, 'mm', 1500)).toBe('$J=G90 G21 X10.00 Y5.00 F1500');
    expect(buildMoveTo('gcode', 1, 0, 'in', 1500)).toBe('$J=G90 G20 X1.000 Y0.000 F1500');
  });
});

describe('buildCornerTour', () => {
  it('gcode: absolute G0 corner visits, centre Z tap, then home + M30', () => {
    const out = buildCornerTour('gcode', 100, 100);
    const lines = out.split('\n');
    expect(lines).toContain('G21 ; mm');
    expect(lines).toContain('G90 ; absolute');
    expect(lines).toContain('G0 X10 Y10 F3000');
    expect(lines).toContain('G0 X90 Y10');
    expect(lines).toContain('G0 X90 Y90');
    expect(lines).toContain('G0 X10 Y90');
    expect(lines).toContain('G0 X50.00 Y50.00');
    expect(lines).toContain('G1 Z-1.000 F600'); // centre tap down
    expect(lines).toContain('G0 Z5.000');       // …and back up
    expect(lines[lines.length - 2]).toBe('G0 X0 Y0');
    expect(lines[lines.length - 1]).toBe('M30 ; end');
    // Parseable machine code: the run parser sees the motion statements.
    const lint = lintJob('gcode', out);
    expect(lint.stats.statements).toBeGreaterThan(0);
  });

  it('hpgl: PU/PA corner visits + centre PD;PU blade tap, returns home', () => {
    const out = buildCornerTour('hpgl', 100, 80);
    expect(out).toContain('IN;PU;PA;');
    expect(out).toContain('PU;PA400,400;');   // 10,10 mm in plotter units
    expect(out).toContain('PU;PA3600,400;');  // 90,10
    expect(out).toContain('PU;PA3600,2800;'); // 90,70
    expect(out).toContain('PU;PA400,2800;');  // 10,70
    expect(out).toContain('PU;PA2000,1600;'); // centre 50,40
    expect(out).toContain('PD;PU;');       // the visible centre tap
    expect(out.endsWith('PU;PA0,0;')).toBe(true);
    const lint = lintJob('hpgl', out);
    expect(lint.stats.statements).toBeGreaterThan(0);
  });

  it('clamps degenerate sizes so the tour never leaves a tiny work area', () => {
    const out = buildCornerTour('gcode', 5, 5);
    // x1 = max(m+1, w-m) keeps corners inside even for a 5 mm square.
    expect(out).toContain('G0 X11 Y11');
  });
});

describe('buildLaserTest', () => {
  it('burns gradient segments between M3/M5 pairs and homes with the laser off', () => {
    const out = buildLaserTest(10, { count: 3, stepPct: 10 });
    const lines = out.split('\n');
    expect(lines[0]).toBe('G21 ; mm');
    expect(lines).toContain('M3 S100'); // 10% of $30=1000
    expect(lines).toContain('M3 S200');
    expect(lines).toContain('M3 S300');
    // M3 always immediately followed by a G1 burn, then M5 — the laser is
    // never on during a G0 travel.
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('M3 ')) {
        expect(lines[i + 1].startsWith('G1 ')).toBe(true);
        expect(lines[i + 2]).toBe('M5');
      }
    }
    // Return home AFTER the final M5.
    const home = lines.indexOf('G0 X0 Y0');
    const lastM5 = lines.map((l, i) => [l, i] as const).filter(([l]) => l === 'M5').pop();
    expect(home).toBeGreaterThan(lastM5![1]);
    expect(lines[lines.length - 1]).toBe('M30 ; end');
  });

  it('maps percent onto the configured max spindle and clamps to 100%', () => {
    expect(buildLaserTest(10, { maxPower: 255 })).toContain('M3 S26'); // round(0.1×255)
    expect(buildLaserTest(150, { maxPower: 1000 })).toContain('M3 S1000');
  });

  it('is parseable machine code (motion statements for the run parser)', () => {
    const out = buildLaserTest(20, { count: 2 });
    const lint = lintJob('gcode', out);
    expect(lint.stats.statements).toBeGreaterThan(0);
    expect(out.match(/M3 S\d+/g)?.length).toBe(2);
  });
});

describe('parseTravelReply', () => {
  it('reads the $130/$131 max-travel pair (mm)', () => {
    expect(parseTravelReply('$130=300.000\r\n$131=210.000')).toEqual({ x: 300, y: 210 });
    // Also accepts the values riding in a fuller $$ dump.
    expect(parseTravelReply('$0=10\n$32=1\n$130=300.000\n$131=210.000\nok')).toEqual({ x: 300, y: 210 });
  });

  it('returns null when the travel lines are missing or degenerate', () => {
    expect(parseTravelReply('$0=10\r\nok')).toBeNull();
    expect(parseTravelReply('')).toBeNull();
    expect(parseTravelReply('$130=0.000\n$131=210.000')).toBeNull();
    expect(parseTravelReply('$130=abc\n$131=210.000')).toBeNull();
  });
});

describe('QUICK_COMMANDS — grbl settings / parameters', () => {
  it('exposes $$ and $# as gcode-side reply-awaiting commands', () => {
    const settings = QUICK_COMMANDS.find(c => c.id === 'grbl-settings')!;
    expect(settings.command).toBe('$$');
    expect(settings.formats).toEqual(['gcode']);
    expect(settings.expectsReply).toBe(true);
    const params = QUICK_COMMANDS.find(c => c.id === 'gcode-params')!;
    expect(params.command).toBe('$#');
    expect(params.formats).toEqual(['gcode']);
    expect(params.expectsReply).toBe(true);
  });
});
