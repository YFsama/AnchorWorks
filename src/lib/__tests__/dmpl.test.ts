import { describe, expect, it } from 'vitest';
import { DMPL_INIT, isDmpl, lexDmpl, snippetLang } from '../dmpl';
import {
  buildAbortSnippet, buildCornerTour, buildForceSpeed, buildJog, buildMoveTo, buildSetOrigin, describeStep,
  lintJob, quickCommandsFor, simulateMachineCode,
} from '../hpglDebug';
import { buildNudge } from '../plotterConnect';
import { getMachineProfile, profileConnectInit, profileForceSpeed } from '../machineProfiles';
import { PlotterSimulator } from '../plotterSimulator';
import { buildDryRun, DryRunUnsafeError, payloadMarks } from '../plotterCalibration';
import {
  buildForceTest, buildTestCut, defaultPlotterOptions, generateHPGL, loadPlotterPrefs, savePlotterPrefs, type PlotterOptions,
} from '../plotter';

/**
 * DM/PL — the output for boards that do not take HP-GL. The byte patterns
 * are the documented ones (InkCut dmpl.py, EAGLE's HIDMP driver, the Vevor
 * KH-870 / Refine RH360 captures); these tests pin the generator to them
 * and check that everything that READS machine code back (replay, lint, dry
 * run, virtual plotter) agrees with what the generator writes.
 */

const dmplOpts = (over: Partial<PlotterOptions> = {}): PlotterOptions => ({ ...defaultPlotterOptions, unit: 'mm', dialect: 'dmpl', ...over });
const square: Array<{ points: Array<[number, number]>; closed: boolean }> = [
  { points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], closed: true },
];
const JOB = generateHPGL(square, dmplOpts());

const kinds = (text: string) => lexDmpl(text, true).tokens.map(t => t.kind);
const runAll = (sim: PlotterSimulator) => { for (let i = 0; i < 2000 && !sim.done; i++) sim.advance(0.1); };

describe('lexDmpl', () => {
  it('reads the captured board stream — header commands, one point per move, the end', () => {
    const { tokens } = lexDmpl(';:H A L0 ECN\nU 400,800\nD 800,800\n@\n', true);
    expect(tokens.map(t => t.kind)).toEqual(['header', 'home', 'mode', 'other', 'other', 'move', 'move', 'end']);
    expect(tokens[2]).toMatchObject({ absolute: true });
    expect(tokens[3]).toMatchObject({ name: 'L' });
    expect(tokens[4]).toMatchObject({ name: 'ECN' });
    expect(tokens[5]).toMatchObject({ down: false, args: [400, 800], raw: 'U 400,800' });
    expect(tokens[6]).toMatchObject({ down: true, args: [800, 800] });
  });

  it('reads the other framings — InkCut spaces, EAGLE newlines, the compact HAEC1, ; separators, a coordinate run', () => {
    expect(kinds(' ;:ECN A L0 ')).toEqual(['header', 'other', 'mode', 'other']);
    expect(kinds(';:HAEC1')).toEqual(['header', 'home', 'mode', 'other']);
    expect(kinds('U 400,800\nD 800,800\n')).toEqual(['move', 'move']);
    const run = lexDmpl(';:H A L0 ECN;U 400,800;D 800,800 900,800 1000,800;', true).tokens;
    expect(run.at(-1)).toMatchObject({ down: true, args: [800, 800, 900, 800, 1000, 800] });
    const { tokens } = lexDmpl('V20 BP60 P1 L0 EC1 @', true);
    expect(tokens.map(t => t.kind)).toEqual(['speed', 'force', 'pen', 'other', 'other', 'end']);
    expect(tokens[0]).toMatchObject({ value: 20 });
    expect(tokens[1]).toMatchObject({ value: 60 });
  });

  it('bare numbers continue the previous move, relative mode is a mode token', () => {
    // A coordinate run is one move; bare numbers only appear when the link
    // cut a run between two chunks.
    const { tokens } = lexDmpl('U 400,800 900,800\n;:I\nU -120,0\n;:A', true);
    expect(tokens[0]).toMatchObject({ down: false, args: [400, 800, 900, 800] });
    expect(tokens[1]).toMatchObject({ kind: 'header' });
    expect(tokens[2]).toMatchObject({ absolute: false });
    expect(tokens[3]).toMatchObject({ down: false, args: [-120, 0] });
    expect(tokens[5]).toMatchObject({ absolute: true });
    expect(lexDmpl(' 900,800\n', true).tokens[0]).toMatchObject({ down: null, args: [900, 800] });
  });

  it('streams: a command that runs to the end of a chunk waits for the rest of it', () => {
    const first = lexDmpl(';:H A L0 ECN\nU 40', false);
    expect(first.tokens.map(t => t.kind)).toEqual(['header', 'home', 'mode', 'other', 'other']);
    expect(first.consumed).toBe(';:H A L0 ECN\n'.length);
    // The serial link delivers the rest: the held-back "U 40" plus what follows.
    const rest = lexDmpl('U 40' + '0,800\nD 1,2\n', false);
    expect(rest.tokens.map(t => (t as { args?: number[] }).args ?? (t as { absolute?: boolean }).absolute)).toEqual([[400, 800], [1, 2]]);
    expect(rest.consumed).toBe('U 400,800\nD 1,2\n'.length);
    // A lone x behind the comma waits for its y.
    const half = lexDmpl('D 400,', false);
    expect(half.tokens).toEqual([]);
    expect(half.consumed).toBe(0);
    // Final: whatever is left is complete.
    expect(lexDmpl('U', true).tokens[0]).toMatchObject({ down: false, args: [] });
  });

  it('throws nothing on garbage and reports the one header HP-GL never has', () => {
    expect(() => lexDmpl('\u0000\u0001;:;:\n\r', true)).not.toThrow();
    expect(isDmpl('  ;:H A L0 ECN')).toBe(true);
    expect(isDmpl('IN;PA;')).toBe(false);
    expect(isDmpl('PU;PA400,800;\nPD400,0;')).toBe(false); // HP-GL moves are two letters
    expect(isDmpl('U 0,0\nD 400,0')).toBe(true); // DM/PL without a header
    expect(snippetLang('hpgl', 'dmpl')).toBe('dmpl');
    expect(snippetLang('hpgl', 'roland-camm')).toBe('hpgl');
    expect(snippetLang('gcode', 'dmpl')).toBe('gcode');
  });
});

describe('generateHPGL — the dmpl dialect', () => {
  it('writes the documented job: header, one U then D per point, back to the origin, @', () => {
    expect(JOB).toBe(';:H A L0 ECN\nU 0,0\nD 400,0\nD 400,400\nD 0,400\nD 0,0\nU 0,0\n@');
    expect(DMPL_INIT).toBe(';: A L0 ECN');
  });

  it('leaves H out for the calibration patterns and for page placement; keeps force and speed out of the job', () => {
    const pattern = buildTestCut('hpgl', dmplOpts({ graphtecForce: 80, graphtecSpeed: 30 }));
    expect(pattern.split('\n')[0]).toBe(';: A L0 ECN');
    expect(generateHPGL(square, dmplOpts({ placement: 'page' })).split('\n')[0]).toBe(';: A L0 ECN');
    expect(JOB).not.toMatch(/BP|V\d|FS|VS/);
    expect(pattern).toMatch(/U 0,0\n@$/);
  });

  it('never writes a negative coordinate, and the force test is the plain test cut', () => {
    const shifted = generateHPGL([{ points: [[-5, -2], [5, 0]], closed: false }], dmplOpts({ placement: 'page' }));
    expect(shifted).toBe(';: A L0 ECN\nU 0,0\nD 200,0\nU 0,0\n@');
    expect(buildForceTest('hpgl', dmplOpts(), 30, 10, 4)).toBe(buildTestCut('hpgl', dmplOpts()));
  });

  it('survives the preferences round trip', () => {
    savePlotterPrefs({ opts: dmplOpts(), format: 'hpgl', materialId: '', baud: 9600, flowControl: 'none', lastPort: '', profileId: 'dmpl-boards' });
    expect(loadPlotterPrefs().opts?.dialect).toBe('dmpl');
    window.localStorage.clear();
  });
});

describe('replay, lint and explanation read it back', () => {
  it('simulateMachineCode walks the DM/PL job as the HP-GL one: cuts, travel, bbox', () => {
    const run = simulateMachineCode('hpgl', JOB, 'mm');
    expect(run.penDownMoves).toBe(4);
    expect(run.cutLen).toBeCloseTo(40, 6);
    expect(run.travelLen).toBe(0); // the job begins where the head is
    expect(run.cuts).toEqual([[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]);
    expect(run.bbox).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
    expect(run.steps.map(s => s.kind)).toEqual(['setup', 'setup', 'setup', 'setup', 'setup', 'travel', 'cut', 'cut', 'cut', 'cut', 'travel', 'end']);
  });

  it('H restarts the coordinates at the head, so U 0,0 returns to where the job began', () => {
    const run = simulateMachineCode('hpgl', ';: A L0 ECN\nU 400,0\n;:H\nU 0,0\nU 400,0\nU 0,0\n', 'mm');
    expect(run.steps[6]).toMatchObject({ mnemonic: 'H', to: [0, 0], moved: false });
    expect(run.steps.at(-1)?.to).toEqual([0, 0]);
    expect(run.bbox).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 0 });
  });

  it('relative moves after I are read as relative', () => {
    const run = simulateMachineCode('hpgl', ';:I\nU 400,0\nU -200,0\n', 'mm');
    expect(run.steps.at(-1)?.to).toEqual([5, 0]);
    expect(describeStep(run.steps[1])).toMatchObject({ caution: 'relative' });
  });

  it('lint: a generated job is clean; a missing header is info; unknown commands and negative extents are warnings; no cut is an error', () => {
    const ok = lintJob('hpgl', JOB, { unit: 'mm' });
    expect(ok).toMatchObject({ ok: true, issues: [], stats: { statements: 6, penDownMoves: 4, plot: { w: 10, h: 10 } } });
    const noHeader = lintJob('hpgl', 'U 0,0\nD 400,0\n', { unit: 'mm' });
    expect(noHeader.ok).toBe(true);
    expect(noHeader.issues.map(i => i.severity)).toEqual(['info']);
    const unknown = lintJob('hpgl', ';:ZZ9\nU 0,0\nD 400,0\n', { unit: 'mm' });
    expect(unknown.ok).toBe(false);
    expect(unknown.issues[0].message).toMatch(/Unknown DM\/PL command/);
    const negative = lintJob('hpgl', ';: A L0\nU 0,0\nD -400,0\n', { unit: 'mm' });
    expect(negative.issues.map(i => i.severity)).toEqual(['warn']);
    expect(lintJob('hpgl', ';: A L0\nU 400,0\n', { unit: 'mm' }).ok).toBe(false);
    expect(lintJob('hpgl', '   ', { unit: 'mm' }).ok).toBe(false);
  });

  it('the annotated view explains DM/PL in the same sentences, and flags H', () => {
    const { steps } = simulateMachineCode('hpgl', ';:H A L0 ECN\nU 400,800\nD 800,800\nBP60\n@', 'mm');
    expect(describeStep(steps[1])).toEqual({ key: 'Set the origin at the current blade position (H).', params: {}, caution: 'origin-here' });
    expect(describeStep(steps[2])).toMatchObject({ key: 'Absolute coordinates from here on.' });
    expect(describeStep(steps[6])).toEqual({ key: 'Cut to ({x}, {y}) {unit} · {d} {unit} of blade-down.', params: { x: '20.00', y: '20.00', unit: 'mm', d: '10.00' }, caution: undefined });
    expect(describeStep(steps[7])).toMatchObject({ key: 'Set blade pressure to {n}.', params: { n: '60' } });
    expect(describeStep(steps[8])).toMatchObject({ key: 'End of program / page.' });
  });
});

describe('dry run', () => {
  const o = { penUpZ: -1, travelRate: 3000, unit: 'mm' as const };

  it('lifts every D and walks the bounding rectangle right after the header', () => {
    const dry = buildDryRun('hpgl', JOB, o);
    const lines = dry.split('\n');
    expect(lines.slice(0, 6)).toEqual([';:H A L0 ECN', 'U 0,0', 'U 400,0', 'U 400,400', 'U 0,400', 'U 0,0']);
    expect(dry).not.toMatch(/(?<!\S)D(?=[\s,;+\-\d])/);
    expect(dry.endsWith('U 0,0\n@')).toBe(true);
    expect(payloadMarks('hpgl', dry, 'mm')).toBe(false);
  });

  it('refuses a D it could not rewrite', () => {
    expect(() => buildDryRun('hpgl', ';: A L0 ECN\n;D 400,0\n', o)).toThrow(DryRunUnsafeError);
    expect(payloadMarks('hpgl', JOB, 'mm')).toBe(true);
  });
});

describe('virtual plotter', () => {
  const sim = () => new PlotterSimulator({ format: 'hpgl' });

  it('cuts a DM/PL job fed in link-sized chunks, and ends at the origin with the blade up', () => {
    const s = sim();
    const out: string[] = [];
    for (let i = 0; i < JOB.length; i += 7) out.push(...s.write(JOB.slice(i, i + 7)));
    out.push(...s.flush());
    expect(out).toEqual([]); // these boards answer nothing
    runAll(s);
    expect(s.stats).toEqual({ cutLengthMm: 40, travelLengthMm: 0, penDownMoves: 4 });
    expect(s.position).toEqual({ x: 0, y: 0, penDown: false });
    expect(s.segments.filter(seg => seg.penDown).map(seg => seg.points.length)).toEqual([5]);
  });

  it(';:H makes the head the origin; I makes the next moves relative', () => {
    const s = sim();
    s.write(';: A L0 ECN\nU 400,800\n');
    runAll(s);
    expect(s.position).toMatchObject({ x: 10, y: 20 });
    s.write(';:H\nU 0,0\nU 400,0\n');
    runAll(s);
    expect(s.position).toEqual({ x: 10, y: 0, penDown: false });
    s.write(';:I\nU 120,0\n;:A\n');
    runAll(s);
    expect(s.position).toEqual({ x: 13, y: 0, penDown: false });
    s.write('U 0,0\n');
    runAll(s);
    expect(s.position).toEqual({ x: 0, y: 0, penDown: false });
  });

  it('a bare U (the abort snippet) lifts the blade; BP and V are taken; HP-GL sent by mistake is ignored in silence', () => {
    const s = sim();
    s.write(';: A L0 ECN\nU 400,0\nD 800,0\n');
    runAll(s);
    expect(s.position.penDown).toBe(true);
    s.write(buildAbortSnippet('dmpl'));
    s.advance(0.1);
    expect(s.position.penDown).toBe(false);
    s.write('BP60\nV20\nPU;\nIN;\n');
    expect([s.force, s.speed]).toEqual([60, 20]);
  });
});

describe('snippets and quick commands in DM/PL', () => {
  it('jog, nudge, move-to, set origin, abort, force/speed', () => {
    expect(buildJog('dmpl', 3, 0, 'mm')).toBe(';:I\nU 120,0\n;:A');
    expect(buildJog('dmpl', 1, 0, 'in')).toBe(';:I\nU 1016,0\n;:A');
    expect(buildNudge('dmpl', 'mm')).toBe(';:A\nU 0,0\nU 120,0\nU 0,0');
    expect(buildMoveTo('dmpl', 10, 20, 'mm')).toBe(';:A\nU 400,800');
    expect(buildSetOrigin('dmpl')).toBe(';:H');
    expect(buildAbortSnippet('dmpl')).toBe('U\n');
    expect(buildForceSpeed(60, 20, 'dmpl')).toBe('');
    expect(buildForceSpeed(60, 20)).toBe('FS60;VS20;');
  });

  it('corner tour: absolute, four corners, a D tap in the centre, back to the origin', () => {
    const tour = buildCornerTour('dmpl', 100, 100).split('\n');
    expect(tour[0]).toBe(';:A');
    expect(tour.slice(1, 5)).toEqual(['U 400,400', 'U 3600,400', 'U 3600,3600', 'U 400,3600']);
    expect(tour.slice(5)).toEqual(['U 2000,2000', 'D 2000,2000', 'U 0,0']);
    expect(simulateMachineCode('hpgl', buildCornerTour('dmpl'), 'mm').cuts).toHaveLength(1);
  });

  it('the console offers the DM/PL set and no HP-GL for a DM/PL machine', () => {
    expect(quickCommandsFor('dmpl').map(c => c.id)).toEqual(['dmpl-origin', 'dmpl-pen-up', 'dmpl-end']);
    expect(quickCommandsFor('hpgl').some(c => c.id.startsWith('dmpl-'))).toBe(false);
    expect(quickCommandsFor('hpgl').some(c => c.id === 'init')).toBe(true);
    expect(quickCommandsFor('gcode').every(c => c.formats?.includes('gcode'))).toBe(true);
  });

  it('the DM/PL boards profile: DM-PL, panel-only, header as the connect init', () => {
    const p = getMachineProfile('dmpl-boards');
    expect(p).toMatchObject({ dialect: 'dmpl', baud: 9600, flowControl: 'none', panelOnly: true, statusQueries: false });
    expect(profileConnectInit(p, 60, 20)).toBe(';:H A L0 ECN');
    expect(profileForceSpeed(p, 60, 20)).toBe('');
  });
});
