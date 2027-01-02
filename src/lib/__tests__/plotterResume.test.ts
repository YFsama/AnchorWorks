import { describe, expect, it } from 'vitest';
import { defaultPlotterOptions, generateHPGL, generateGCode, buildTestCut, type PlotterOptions } from '../plotter';
import { pathOffsets, pathReached, resumeFromPath, utf8Length } from '../plotterResume';
import { simulateMachineCode } from '../hpglDebug';

/**
 * Resuming a stopped job from a path (plotterResume): the byte offsets that
 * say which path a transfer had reached, and the payload with everything
 * before the chosen path left out — header kept (minus what would move the
 * origin), footer kept, the paths' own coordinates untouched.
 */

const opts = (over: Partial<PlotterOptions> = {}): PlotterOptions => ({ ...defaultPlotterOptions, unit: 'mm', ...over });

type Polyline = { points: Array<[number, number]>; closed: boolean };
const square: Polyline[] = [
  { points: [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]], closed: true },
  { points: [[30, 0], [50, 0], [50, 20], [30, 20], [30, 0]], closed: true },
  { points: [[60, 0], [80, 0], [80, 20], [60, 20], [60, 0]], closed: true },
];

describe('utf8Length', () => {
  it('counts bytes like TextEncoder does — ASCII, Latin, symbols, astral', () => {
    const enc = new TextEncoder();
    for (const s of ['', 'PU;PA400,800;', 'é', '€', '😀', 'aé€😀z']) {
      expect(utf8Length(s)).toBe(enc.encode(s).length);
    }
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
    expect(utf8Length('😀')).toBe(4);
  });
});

describe('pathOffsets', () => {
  it('is the byte offset of every pen-down line, in cut order', () => {
    const payload = generateHPGL(square, opts());
    const offsets = pathOffsets(payload, 'hpgl');
    expect(offsets).toHaveLength(3);
    for (const at of offsets) expect(payload.slice(at, at + 2)).toBe('PD');
    expect(new TextEncoder().encode(payload.slice(0, offsets[1])).length).toBe(offsets[1]);
  });

  it('counts DM/PL D-lines the same way, and G-code not at all', () => {
    const dmpl = generateHPGL(square, opts({ dialect: 'dmpl' }));
    const offsets = pathOffsets(dmpl, 'dmpl');
    expect(offsets).toHaveLength(3);
    for (const at of offsets) expect(dmpl.slice(at, at + 2)).toBe('D ');
    expect(pathOffsets(generateGCode(square, opts()), 'gcode')).toEqual([]);
  });

  it('pathReached: how many paths a byte count has got to', () => {
    const payload = generateHPGL(square, opts());
    const offsets = pathOffsets(payload, 'hpgl');
    expect(pathReached(offsets, 0)).toBe(0);
    expect(pathReached(offsets, offsets[0])).toBe(1);
    expect(pathReached(offsets, offsets[0] + 1)).toBe(1);
    expect(pathReached(offsets, offsets[2] + 3)).toBe(3);
    expect(pathReached([], 500)).toBe(0);
  });
});

describe('resumeFromPath', () => {
  it('keeps the header (without IN;) and the footer, and sends exactly paths n..last', () => {
    const payload = generateHPGL(square, opts());
    const resumed = resumeFromPath(payload, 'hpgl', 2)!;
    const lines = resumed.split('\n');
    // Header: SP1; — IN; (which resets P1/P2) is out; the first travel's
    // PA puts the machine back in absolute mode by itself.
    expect(lines.slice(0, 2)).toEqual(['SP1;', 'PU;PA1200,0;']);
    expect(resumed).not.toContain('IN;');
    // Footer: back to the origin, pen away.
    expect(lines.slice(-2)).toEqual(['PU;PA0,0;', 'SP0;']);
    // Exactly two pen-down lines: paths 2 and 3, at their own coordinates.
    expect(resumed.match(/^PD/gm)).toHaveLength(2);
    const whole = simulateMachineCode('hpgl', payload, 'mm').cuts;
    const part = simulateMachineCode('hpgl', resumed, 'mm').cuts;
    expect(part).toEqual(whole.slice(1));
    expect(part).toHaveLength(2);
  });

  it('from path 1 is the whole job minus IN;', () => {
    const payload = generateHPGL(square, opts());
    const resumed = resumeFromPath(payload, 'hpgl', 1)!;
    expect(resumed).toBe(payload.replace('IN;\n', ''));
    expect(simulateMachineCode('hpgl', resumed, 'mm').cuts).toHaveLength(3);
  });

  it('from the last path is one path with its travel', () => {
    const payload = generateHPGL(square, opts());
    const resumed = resumeFromPath(payload, 'hpgl', 3)!;
    expect(resumed.match(/^PD/gm)).toHaveLength(1);
    expect(resumed).toContain('PU;PA2400,0;');
    expect(resumed.endsWith('PU;PA0,0;\nSP0;')).toBe(true);
  });

  it('keeps a setup line set between paths (a per-group force)', () => {
    const payload = ['IN;', 'SP1;', 'PU;PA0,0;', 'PD400,0;', 'FS80;', 'PU;PA800,0;', 'PD1200,0;', 'PU;PA0,0;', 'SP0;'].join('\n');
    expect(resumeFromPath(payload, 'hpgl', 2)).toBe('SP1;\nFS80;\nPU;PA800,0;\nPD1200,0;\nPU;PA0,0;\nSP0;');
  });

  it('keeps the Roland header and its page feed: TB, page size, CT, PA, FS, VS, !PG', () => {
    const payload = generateHPGL(square, opts({ dialect: 'roland-camm', graphtecForce: 80, graphtecSpeed: 30 }));
    const resumed = resumeFromPath(payload, 'hpgl', 3)!;
    const lines = resumed.split('\n');
    expect(lines[0]).toMatch(/^TB\d+;/);
    expect(lines[1]).toMatch(/^\d+,\d+;$/);
    expect(lines.slice(2, 5)).toEqual(['CT1;', 'PA;', 'FS80;']);
    expect(lines).toContain('VS30;');
    expect(resumed).not.toContain('IN;');
    expect(resumed.endsWith('!PG;')).toBe(true);
    expect(simulateMachineCode('hpgl', resumed, 'mm').cuts).toHaveLength(1);
  });

  it('a job written without IN; (a test cut, a calibration pattern) resumes the same way', () => {
    const payload = buildTestCut('hpgl', opts());
    expect(resumeFromPath(payload, 'hpgl', 2)!.match(/^PD/gm)).toHaveLength(1);
    expect(simulateMachineCode('hpgl', resumeFromPath(payload, 'hpgl', 2)!, 'mm').cuts).toHaveLength(1);
  });

  it('DM/PL: the header loses its H — the head is parked mid-design, and H would make that the origin', () => {
    const payload = generateHPGL(square, opts({ dialect: 'dmpl' }));
    expect(payload.split('\n')[0]).toBe(';:H A L0 ECN');
    const resumed = resumeFromPath(payload, 'dmpl', 2)!;
    const lines = resumed.split('\n');
    expect(lines[0]).toBe(';: A L0 ECN');
    expect(lines.slice(-2)).toEqual(['U 0,0', '@']);
    // One D line per point: two squares of four, each behind its own U.
    expect(resumed.match(/^D /gm)).toHaveLength(8);
    expect(resumed.match(/^U /gm)).toHaveLength(3);
    expect(simulateMachineCode('hpgl', resumed, 'mm').cuts).toEqual(simulateMachineCode('hpgl', payload, 'mm').cuts.slice(1));
    // A header that never had the H (page placement) is left as it was.
    const page = generateHPGL(square, opts({ dialect: 'dmpl', placement: 'page' }));
    expect(resumeFromPath(page, 'dmpl', 1)!.split('\n')[0]).toBe(';: A L0 ECN');
  });

  it('refuses what it cannot split: a path off either end, or G-code', () => {
    const payload = generateHPGL(square, opts());
    expect(resumeFromPath(payload, 'hpgl', 0)).toBeNull();
    expect(resumeFromPath(payload, 'hpgl', 4)).toBeNull();
    expect(resumeFromPath(payload, 'hpgl', 2.7)).toBe(resumeFromPath(payload, 'hpgl', 2)); // a count, floored
    expect(resumeFromPath(generateGCode(square, opts()), 'gcode', 2)).toBeNull();
    expect(resumeFromPath('', 'hpgl', 1)).toBeNull();
  });
});
