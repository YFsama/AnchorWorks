/**
 * Connecting a cutter — the decisions (plotterConnect.ts) and the session
 * that drives the link with them (plotterConnectSession.ts).
 *
 * The situation these exist for: a Chinese HP-GL clone behind a CH340
 * adapter opens at any baud, accepts every write, and answers nothing. The
 * session must call that "open, unverified" — never "connected" — and offer
 * the one test that always works: make the head move and ask.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HPGL_DEFAULT_BAUD,
  GRBL_DEFAULT_BAUD,
  baudsToTry,
  buildNudge,
  chooseConnectPort,
  classifyReply,
  connectReducer,
  initialBaud,
  initialConnectState,
  linkVerified,
  suggestProfileForPort,
  type ConnectState,
} from '../plotterConnect';
import {
  CONNECT_OPEN_TIMEOUT_MS,
  CONNECT_PROBE_MS,
  connectCutter,
  confirmNudge,
  disconnectCutter,
  nudgeCutter,
  OPEN_TIMEOUT_MESSAGE,
  plotterConnectSession,
  reconnectAtBaud,
  resetConnectSession,
} from '../plotterConnectSession';
import { PlotterLink, getSharedPlotterLink, LinkOpenError, toLinkOpenError, type LinkOpenOptions } from '../plotterLink';
import { resetAutoProbeMemory } from '../plotterScan';

/** Whether the session believes it runs inside the desktop app. */
let nativeShell = true;
vi.mock('../runtime', () => ({ isTauri: () => nativeShell, callNative: vi.fn(async () => undefined) }));

const CH340 = { vid: 0x1a86, pid: 0x7523 };
const FTDI = { vid: 0x0403, pid: 0x6001 };
const port = (path: string, chip = FTDI, kind: 'usb' | 'bluetooth' | 'pci' | 'unknown' = 'usb') => ({ path, kind, ...chip });

/** A port that opens and never says a word — the clone on the far side. */
const silentPort = (link: PlotterLink) =>
  vi.spyOn(link, 'open').mockImplementation(async (opts: LinkOpenOptions) => {
    link.status = 'connected';
    link.baud = opts.baud;
    link.detail = `${opts.portPath ?? 'COM3'} @ ${opts.baud}`;
  });
const silentSend = (link: PlotterLink) => vi.spyOn(link, 'send').mockResolvedValue(undefined);

beforeEach(() => {
  nativeShell = true;
  localStorage.clear();
  resetConnectSession();
  resetAutoProbeMemory();
});
afterEach(async () => {
  await getSharedPlotterLink().close().catch(() => {});
  vi.restoreAllMocks();
});

describe('baud defaults', () => {
  it('HP-GL cutters start at 9600, grbl at 115200, a profile at its own rate', () => {
    expect(HPGL_DEFAULT_BAUD).toBe(9600);
    expect(GRBL_DEFAULT_BAUD).toBe(115200);
    expect(initialBaud(undefined, { format: 'hpgl' })).toBe(9600);
    expect(initialBaud(undefined, { format: 'gcode' })).toBe(115200);
    expect(initialBaud(undefined, { format: 'hpgl', profileId: 'china-clone' })).toBe(9600);
    expect(initialBaud(undefined, { format: 'hpgl', profileId: 'graphtec-fc' })).toBe(19200);
  });

  it('the 115200 an older build saved for an HP-GL machine is read as the old default, not a choice', () => {
    expect(initialBaud(115200, { format: 'hpgl' })).toBe(9600);
    expect(initialBaud(115200, { format: 'hpgl' })).toBe(HPGL_DEFAULT_BAUD);
  });

  it('a rate the operator picked is never second-guessed', () => {
    expect(initialBaud(115200, { format: 'hpgl', manual: true })).toBe(115200);
    expect(initialBaud(38400, { format: 'hpgl', manual: true })).toBe(38400);
  });

  it('any other saved rate is honoured', () => {
    expect(initialBaud(19200, { format: 'hpgl' })).toBe(19200);
    expect(initialBaud(115200, { format: 'gcode' })).toBe(115200);
  });

  it('the ladder starts at the current rate and never repeats', () => {
    expect(baudsToTry(9600)[0]).toBe(9600);
    expect(new Set(baudsToTry(38400)).size).toBe(baudsToTry(38400).length);
    expect(baudsToTry(38400)).toContain(9600);
  });
});

describe('which port "Connect" opens', () => {
  it('the port that worked last time, whatever else is plugged in', () => {
    const ports = [port('COM3', CH340), { path: 'COM7', kind: 'usb' as const }, port('COM9', CH340)];
    expect(chooseConnectPort(ports, 'COM7')).toEqual({ path: 'COM7', reason: 'last-used', chip: null });
  });

  it('a cutter-typical adapter beats everything else', () => {
    const ports = [port('COM3'), port('COM5', CH340)];
    expect(chooseConnectPort(ports, null)).toMatchObject({ path: 'COM5', reason: 'cutter-adapter' });
    expect(chooseConnectPort(ports, 'COM99')).toMatchObject({ path: 'COM5', reason: 'cutter-adapter' });
  });

  it('several cutter adapters: the first by path, stably', () => {
    const ports = [port('COM9', CH340), port('COM3', CH340)];
    expect(chooseConnectPort(ports, null)?.path).toBe('COM3');
  });

  it('one USB port, or one port of any kind', () => {
    expect(chooseConnectPort([port('COM4'), port('COM5', FTDI, 'bluetooth')], null)).toMatchObject({ path: 'COM4', reason: 'only-usb' });
    expect(chooseConnectPort([port('COM4', FTDI, 'pci')], null)).toMatchObject({ path: 'COM4', reason: 'only-port' });
  });

  it('nothing to go on: no guess', () => {
    expect(chooseConnectPort([], null)).toBeNull();
    expect(chooseConnectPort([port('COM3'), port('COM4')], null)).toBeNull();
    expect(chooseConnectPort([port('COM3'), port('COM4')], 'COM99')).toBeNull();
  });

  it('a cutter adapter suggests the Roland-compatible clone profile; anything else suggests nothing', () => {
    expect(suggestProfileForPort(CH340)).toBe('china-clone');
    expect(suggestProfileForPort(FTDI)).toBeNull();
    expect(suggestProfileForPort(undefined)).toBeNull();
  });
});

describe('the nudge', () => {
  it('HP-GL: pen up, 3 mm right from the origin, 3 mm back — PU/PA only, absolute, never negative', () => {
    expect(buildNudge('hpgl', 'mm')).toBe('PU;PA0,0;PA120,0;PA0,0;');
    expect(buildNudge('hpgl', 'in')).toBe(`PU;PA0,0;PA${Math.round((3 / 25.4) * 1016)},0;PA0,0;`);
    // Some Chinese boards ignore `PR`, others reject negative coordinates: neither may appear.
    expect(buildNudge('hpgl', 'mm')).not.toMatch(/PR|-/);
  });

  it('G-code: two relative jogs that cancel', () => {
    expect(buildNudge('gcode', 'mm')).toBe('$J=G91 G21 X3.00 F3000\n$J=G91 G21 X-3.00 F3000');
  });

  it('the virtual plotter executes it and ends at the same place', async () => {
    const link = new PlotterLink();
    await link.open({ simulate: true, baud: 115200, format: 'hpgl', unit: 'mm', paperHeightMm: 210 });
    await link.send(buildNudge('hpgl', 'mm'));
    expect(await link.whenSimSettled(4000)).toBe(true);
    const [x, y] = (await link.query('OA;', 1500)).trim().split(',').map(Number);
    expect(Math.abs(x)).toBeLessThanOrEqual(1);
    expect(Math.abs(y)).toBeLessThanOrEqual(1);
  });
});

describe('reading the probe reply', () => {
  it('silence is silence', () => {
    expect(classifyReply('', 'hpgl')).toBe('none');
    expect(classifyReply('  \r\n', 'hpgl')).toBe('none');
  });

  it('a clean HP-GL working-area answer', () => {
    expect(classifyReply('-150,-900,7950,6300\r\n', 'hpgl')).toBe('clean');
    expect(classifyReply('OH;0,0,4000,4000\r\n', 'hpgl')).toBe('clean');
  });

  it('bytes that are no answer — the face of a wrong baud', () => {
    expect(classifyReply('···\u0000··', 'hpgl')).toBe('unclear');
    expect(classifyReply('garbage', 'hpgl')).toBe('unclear');
  });

  it('grbl: the setting line is the answer, a bare ok is not', () => {
    expect(classifyReply('[130:400.000]\r\nok\r\n', 'gcode')).toBe('clean');
    expect(classifyReply('ok\r\n', 'gcode')).toBe('unclear');
  });
});

describe('connection state machine', () => {
  const opened = (over: Partial<ConnectState> = {}): ConnectState =>
    connectReducer(connectReducer(initialConnectState, { type: 'connecting', port: 'COM3', baud: 9600, auto: false }), { type: 'opened', port: 'COM3', baud: 9600, simulated: false, ...over });

  it('a port that merely opened is NOT verified', () => {
    const s = opened();
    expect(s.phase).toBe('open');
    expect(linkVerified(s)).toBe(false);
  });

  it('an answer verifies; silence stays open; both keep the port', () => {
    const clean = connectReducer(opened(), { type: 'probed', reply: 'clean' });
    expect(clean.phase).toBe('verified');
    expect(linkVerified(clean)).toBe(true);
    const silent = connectReducer(opened(), { type: 'probed', reply: 'none' });
    expect(silent.phase).toBe('open');
    expect(silent.port).toBe('COM3');
    expect(silent.baud).toBe(9600);
  });

  it('the nudge verifies only once the operator says the head moved', () => {
    const sent = connectReducer(opened(), { type: 'nudge-sent' });
    expect(sent.phase).toBe('open');
    expect(sent.nudge).toBe('sent');
    const confirmed = connectReducer(sent, { type: 'nudge-confirmed' });
    expect(confirmed.phase).toBe('verified');
    expect(confirmed.nudge).toBe('confirmed');
    const failed = connectReducer(sent, { type: 'nudge-failed' });
    expect(failed.phase).toBe('open');
    expect(failed.nudge).toBe('failed');
  });

  it('"it moved" without a nudge on the line changes nothing', () => {
    expect(connectReducer(opened(), { type: 'nudge-confirmed' }).phase).toBe('open');
  });

  it('a new connection starts clean — no verdict survives the line going down', () => {
    const verified = connectReducer(opened(), { type: 'probed', reply: 'clean' });
    const again = connectReducer(connectReducer(verified, { type: 'closed' }), { type: 'connecting', port: 'COM3', baud: 9600, auto: true });
    expect(again.phase).toBe('connecting');
    expect(again.auto).toBe(true);
    const reopened = connectReducer(again, { type: 'opened', port: 'COM3', baud: 9600, simulated: false });
    expect(reopened.phase).toBe('open');
    expect(reopened.reply).toBe('none');
  });

  it('a failed open keeps the reason and the port it tried', () => {
    const s = connectReducer(opened(), { type: 'failed', detail: 'Access denied' });
    expect(s.phase).toBe('error');
    expect(s.detail).toBe('Access denied');
    expect(s.port).toBe('COM3');
  });

  it('a probe that lands after the line closed is ignored', () => {
    const s = connectReducer(connectReducer(opened(), { type: 'closed' }), { type: 'probed', reply: 'clean' });
    expect(s.phase).toBe('idle');
  });
});

/* ---- The session over the real virtual plotter ---- */

describe('connectCutter', () => {
  it('opens the virtual plotter, asks once, and is verified by the answer', async () => {
    const out = await connectCutter({ format: 'hpgl', baud: 115200, simulate: true, unit: 'mm', paperHeightMm: 297 });
    expect(out.ok).toBe(true);
    expect(out.state.phase).toBe('verified');
    expect(out.state.simulated).toBe(true);
    expect(plotterConnectSession.getSnapshot().phase).toBe('verified');
  });

  it('nothing that changes the machine goes out on connect — no IN;, no force', async () => {
    const shared = getSharedPlotterLink();
    const spy = vi.spyOn(shared, 'send');
    await connectCutter({ format: 'hpgl', baud: 9600, simulate: true, unit: 'mm' });
    const asked = spy.mock.calls.map(c => String(c[0]));
    expect(asked).toEqual(['OH;']);
    expect(asked.join('')).not.toMatch(/\bIN;/);
    expect(asked.join('')).not.toMatch(/\b(FS|VS)\d/);
    spy.mockRestore();
  });

  it('a port that will not open: the outcome says why, the state says error', async () => {
    const link = getSharedPlotterLink();
    const open = vi.spyOn(link, 'open').mockRejectedValue(new LinkOpenError('open-failed', 'Port is busy'));
    const out = await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBe('open-failed');
    expect(out.state.phase).toBe('error');
    expect(out.state.detail).toBe('Port is busy');
    open.mockRestore();
  });

  it('a chooser the operator dismissed is not an error on the bar — back to "not connected"', async () => {
    const link = getSharedPlotterLink();
    const open = vi.spyOn(link, 'open').mockRejectedValue(new LinkOpenError('cancelled', 'No port selected by the user.'));
    const out = await connectCutter({ format: 'hpgl', baud: 9600 });
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBe('cancelled'); // the caller still explains it in a toast
    expect(out.state.phase).toBe('idle');
    open.mockRestore();
  });

  it('a silent machine ends "open, unverified" — and the nudge verifies it once confirmed', async () => {
    const link = getSharedPlotterLink();
    const open = silentPort(link);
    const send = silentSend(link);
    await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3', flowControl: 'none' });
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'open', port: 'COM3', baud: 9600, reply: 'none' });
    await nudgeCutter('hpgl', 'mm');
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'open', nudge: 'sent' });
    expect(send.mock.calls.map(c => String(c[0]))).toContain('PU;PA0,0;PA120,0;PA0,0;');
    confirmNudge(true);
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'verified', nudge: 'confirmed' });
    open.mockRestore();
    send.mockRestore();
  });

  it('"it did not move" keeps the link open and says so — the next step is the baud', async () => {
    const link = getSharedPlotterLink();
    const open = silentPort(link);
    const send = silentSend(link);
    await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
    await nudgeCutter('hpgl', 'mm');
    confirmNudge(false);
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'open', nudge: 'failed' });
    open.mockRestore();
    send.mockRestore();
  });

  it('reconnect at another baud re-probes and nudges by itself', async () => {
    const link = getSharedPlotterLink();
    const opened: number[] = [];
    const open = vi.spyOn(link, 'open').mockImplementation(async (opts: LinkOpenOptions) => {
      opened.push(opts.baud);
      link.status = 'connected';
      link.baud = opts.baud;
      link.detail = `COM3 @ ${opts.baud}`;
    });
    const send = silentSend(link);
    await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
    await reconnectAtBaud(19200, { format: 'hpgl', baud: 9600, portPath: 'COM3', unit: 'mm' });
    expect(opened).toEqual([9600, 19200]);
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'open', baud: 19200, nudge: 'sent' });
    open.mockRestore();
    send.mockRestore();
  });

  it('a real link is remembered for the next session; a rehearsal is not', async () => {
    const link = getSharedPlotterLink();
    const open = silentPort(link);
    const send = silentSend(link);
    await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM7' });
    expect(JSON.parse(localStorage.getItem('vector.plotter.lastLink') ?? 'null')).toEqual({ port: 'COM7', baud: 9600 });
    open.mockRestore();
    send.mockRestore();
    resetConnectSession();
    await disconnectCutter();
    await connectCutter({ format: 'hpgl', baud: 115200, simulate: true, unit: 'mm' });
    expect(JSON.parse(localStorage.getItem('vector.plotter.lastLink') ?? 'null')).toEqual({ port: 'COM7', baud: 9600 });
  });

  it('connecting a real port ends a rehearsal that is up — the machine is asked, not "already open"', async () => {
    const link = getSharedPlotterLink();
    await connectCutter({ format: 'hpgl', baud: 115200, simulate: true, unit: 'mm' });
    expect(plotterConnectSession.getSnapshot().phase).toBe('verified');
    const open = silentPort(link);
    const send = silentSend(link);
    await connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
    expect(open).toHaveBeenCalledTimes(1);
    expect(plotterConnectSession.getSnapshot()).toMatchObject({ phase: 'open', port: 'COM3', baud: 9600, simulated: false });
    open.mockRestore();
    send.mockRestore();
  });

  it('the line going down resets the session', async () => {
    await connectCutter({ format: 'hpgl', baud: 115200, simulate: true, unit: 'mm' });
    expect(plotterConnectSession.getSnapshot().phase).toBe('verified');
    await disconnectCutter();
    expect(plotterConnectSession.getSnapshot().phase).toBe('idle');
  });

  it('backing out while connecting settles the bar — it never says "Connecting…" for good', async () => {
    const link = getSharedPlotterLink();
    let release!: () => void;
    const open = vi.spyOn(link, 'open').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
    expect(plotterConnectSession.getSnapshot().phase).toBe('connecting');
    await disconnectCutter();
    expect(plotterConnectSession.getSnapshot().phase).toBe('idle');
    release(); // the port comes up after all — a spent attempt reports nothing
    const out = await pending;
    expect(out.ok).toBe(true);
    expect(plotterConnectSession.getSnapshot().phase).toBe('idle');
    open.mockRestore();
  });

  it('a port that never finishes opening (a driver sitting on it) ends in an honest error with a way back', async () => {
    vi.useFakeTimers();
    try {
      const link = getSharedPlotterLink();
      let release!: () => void;
      const open = vi.spyOn(link, 'open').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
      const close = vi.spyOn(link, 'close');
      const pending = connectCutter({ format: 'hpgl', baud: 9600, portPath: 'COM3' });
      await vi.advanceTimersByTimeAsync(CONNECT_OPEN_TIMEOUT_MS - 500);
      expect(plotterConnectSession.getSnapshot().phase).toBe('connecting'); // still inside the wait
      await vi.advanceTimersByTimeAsync(1000);
      const out = await pending;
      expect(out.ok).toBe(false);
      expect(out.error?.code).toBe('open-failed');
      expect(out.state).toMatchObject({ phase: 'error', port: 'COM3', detail: OPEN_TIMEOUT_MESSAGE });
      // A link left half-open is not there for the next attempt to mistake for an open one.
      expect(close).toHaveBeenCalledTimes(1);
      expect(link.status).toBe('idle');
      release();
      await Promise.resolve();
      expect(plotterConnectSession.getSnapshot().phase).toBe('error'); // the late port is nobody's
      open.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('in the browser the wait for the port is not timed — the chooser may stay up as long as the operator likes', async () => {
    nativeShell = false;
    vi.useFakeTimers();
    try {
      const link = getSharedPlotterLink();
      let release!: () => void;
      const open = vi.spyOn(link, 'open').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
      const pending = connectCutter({ format: 'hpgl', baud: 9600 });
      await vi.advanceTimersByTimeAsync(CONNECT_OPEN_TIMEOUT_MS * 3);
      expect(plotterConnectSession.getSnapshot().phase).toBe('connecting');
      await disconnectCutter();
      release();
      expect((await pending).ok).toBe(true);
      expect(plotterConnectSession.getSnapshot().phase).toBe('idle');
      open.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('toLinkOpenError classifies a dismissed chooser as a cancellation, not a fault', () => {
    const cancelled = Object.assign(new Error('No port selected'), { name: 'NotFoundError' });
    expect(toLinkOpenError(cancelled, 'web').code).toBe('cancelled');
    expect(toLinkOpenError(new Error('boom'), 'web').code).toBe('open-failed');
  });

  it('the probe waits about a second for an answer', () => {
    expect(CONNECT_PROBE_MS).toBeGreaterThanOrEqual(800);
    expect(CONNECT_PROBE_MS).toBeLessThanOrEqual(1500);
  });
});
