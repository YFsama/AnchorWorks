/**
 * The connection SESSION — one state for "is the cutter linked, and is that
 * proven?", read by the dialog's link strip, the console's connection card
 * and the status-bar chip.
 *
 * Before 0.22 three surfaces each opened the link their own way (the console
 * primed the machine with `IN;FS;VS;`, Send opened it silently, the chip
 * opened it raw) and every one of them called a port that merely OPENED
 * "connected". On a Chinese clone that never answers, the operator had no
 * way to tell a working line from a silent cable. Everything now goes
 * through `connectCutter`:
 *
 *   1. open the port — nothing is sent that changes the machine (no `IN;`
 *      that could throw away the origin set on the panel);
 *   2. ask the working area once (`OH;` / `$130`): an answer proves the
 *      link, silence leaves it `open` — honest, and nothing is blocked;
 *   3. from `open`, the operator can `nudgeCutter` and say whether the head
 *      moved. Seen moving = verified.
 *
 * The reasoning is in plotterConnect.ts; this module only drives the link.
 */

import { useSyncExternalStore } from 'react';
import { getSharedPlotterLink, LinkOpenError, toLinkOpenError, type FlowControl, type LinkEvent } from './plotterLink';
import { readableOpenFailure } from './plotterGate';
import { buildNudge, classifyReply, connectReducer, initialConnectState, type ConnectAction, type ConnectState } from './plotterConnect';
import { isTauri } from './runtime';
import { snippetLang, type SnippetLang } from './dmpl';
import { WEB_PORT, saveLastLink } from './plotterScan';

/** How long the working-area probe waits for an answer. */
export const CONNECT_PROBE_MS = 1000;

/** How long the desktop shell waits for a port to open. The browser's chooser
 *  may stay up as long as the operator likes, so there the wait is unbounded. */
export const CONNECT_OPEN_TIMEOUT_MS = 10_000;

/** What the bar says when it did: an adapter driver that sits on the open for
 *  good (a CH340 after sleep, a handle another program never gave back). */
export const OPEN_TIMEOUT_MESSAGE =
  'The port did not open in time — the USB adapter’s driver is not answering. Unplug the cutter, plug it back in and try again.';

let state: ConnectState = initialConnectState;
const listeners = new Set<() => void>();
let listening = false;
/** Counts connect attempts: a probe that comes back after a newer attempt is not ours to report. */
let attempt = 0;

const dispatch = (action: ConnectAction): void => {
  state = connectReducer(state, action);
  for (const l of listeners) l();
};

const portOf = (detail: string): string => (isTauri() ? detail.split('@')[0].trim() : WEB_PORT);

const listenToLink = (): void => {
  if (listening) return;
  listening = true;
  getSharedPlotterLink().subscribe((ev: LinkEvent) => {
    if (ev.type !== 'status' || ev.status === 'connected') return;
    // Down from somewhere else: the chip's Disconnect, an unplugged cable, a
    // failed open. A transport failure keeps its reason on screen.
    if (ev.status === 'error') dispatch({ type: 'failed', detail: ev.detail ?? '' });
    else dispatch({ type: 'closed' });
  });
};

export interface ConnectCutterOptions {
  format: 'gcode' | 'hpgl';
  /** HP-GL dialect — 'dmpl' makes the nudge DM/PL. */
  dialect?: 'bare' | 'roland-camm' | 'graphtec-fc' | 'dmpl';
  baud: number;
  flowControl?: FlowControl;
  /** OS port path (native). Omitted: the link picks the only USB port or asks the browser. */
  portPath?: string;
  /** Open the virtual plotter instead of a serial port (rehearsal). */
  simulate?: boolean;
  unit?: 'mm' | 'in';
  paperHeightMm?: number;
  /** Opened without the operator asking — the reconnect when the dialog opens. */
  auto?: boolean;
}

export interface ConnectOutcome {
  ok: boolean;
  error: LinkOpenError | null;
  state: ConnectState;
}

/** Open the line and find out what it is worth. See the note at the top. */
export async function connectCutter(opts: ConnectCutterOptions): Promise<ConnectOutcome> {
  listenToLink();
  const link = getSharedPlotterLink();
  const run = ++attempt;
  // A rehearsal replaces a real link, it never hides behind one: a machine
  // that happens to be connected is let go first, so nothing asked of the
  // virtual plotter can reach a blade. And the other way round: connecting a
  // real port while the rehearsal is up ends the rehearsal — before, the
  // link said "already open" and the real machine was never asked.
  if (link.status === 'connected' && link.simulated !== !!opts.simulate) await link.close().catch(() => {});
  dispatch({
    type: 'connecting',
    port: opts.simulate ? '' : (opts.portPath ?? ''),
    baud: opts.baud,
    auto: !!opts.auto,
  });
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    const opening = link.open({
      portPath: opts.simulate ? undefined : (opts.portPath || undefined),
      baud: opts.baud,
      flowControl: opts.flowControl,
      ...(opts.simulate ? { simulate: true, format: opts.format, unit: opts.unit, paperHeightMm: opts.paperHeightMm } : {}),
    });
    let timedOut = false;
    if (opts.simulate || !isTauri()) {
      await opening;
    } else {
      // In the desktop shell the wait for the port has a limit: the bar must
      // not say "Connecting…" for good, and a link left half-open must not be
      // mistaken for an open one by the next attempt.
      timedOut = await Promise.race([
        opening.then(() => false),
        new Promise<true>((resolve) => { watchdog = setTimeout(() => resolve(true), CONNECT_OPEN_TIMEOUT_MS); }),
      ]);
    }
    if (timedOut) {
      attempt += 1; // this attempt is over, whatever the driver does later
      await link.close().catch(() => {});
      dispatch({ type: 'failed', detail: OPEN_TIMEOUT_MESSAGE });
      return { ok: false, error: new LinkOpenError('open-failed', OPEN_TIMEOUT_MESSAGE), state };
    }
  } catch (e) {
    const error = toLinkOpenError(e, isTauri() ? 'native' : 'web');
    if (run === attempt) {
      // A chooser the operator dismissed, or nothing to open at all, is not
      // a machine that failed: the bar goes back to "not connected". Only a
      // port that would not open stays on screen as an error.
      const notAFailure = error.code !== 'open-failed';
      dispatch(notAFailure
        ? { type: 'aborted' }
        : { type: 'failed', detail: readableOpenFailure(error.message) });
    }
    return { ok: false, error, state };
  } finally {
    clearTimeout(watchdog);
  }
  if (run !== attempt) return { ok: true, error: null, state };
  const port = link.simulated ? '' : portOf(link.detail);
  dispatch({ type: 'opened', port, baud: link.baud, simulated: link.simulated });
  // Remember where a REAL link came up: the next session reconnects to it.
  if (!link.simulated && port) saveLastLink({ port, baud: link.baud });
  // Does the machine answer? One question; silence is normal for a clone.
  const reply = await link.query(opts.format === 'hpgl' ? 'OH;' : '$130', CONNECT_PROBE_MS).catch(() => '');
  if (run !== attempt) return { ok: true, error: null, state };
  dispatch({ type: 'probed', reply: classifyReply(reply, opts.format) });
  return { ok: true, error: null, state };
}

/** Make the head move so the operator can SEE the line works. Only from a
 *  link that is up; the state says "sent" until the operator answers. */
export async function nudgeCutter(lang: SnippetLang, unit: 'mm' | 'in'): Promise<void> {
  const link = getSharedPlotterLink();
  if (link.status !== 'connected') return;
  listenToLink();
  dispatch({ type: 'nudge-sent' });
  try {
    await link.send(buildNudge(lang, unit));
  } catch (e) {
    dispatch({ type: 'failed', detail: (e as Error).message });
  }
}

/** The operator's verdict on the nudge: the head moved, or it did not. */
export const confirmNudge = (moved: boolean): void => dispatch({ type: moved ? 'nudge-confirmed' : 'nudge-failed' });

/** Close the line (the chip's Disconnect, a baud change, a rehearsal). */
export async function disconnectCutter(): Promise<void> {
  attempt += 1; // whatever probe was in flight no longer speaks for us
  await getSharedPlotterLink().close().catch(() => {});
  // Backing out of an attempt under way spends its number, so it will never
  // report: settle it here, or "Connecting…" would be the last thing said.
  dispatch(state.phase === 'connecting' ? { type: 'aborted' } : { type: 'closed' });
}

/** Try another baud on the same port, then nudge at once — silence at one
 *  rate is the usual reason to be here, so the next answer has to be seen,
 *  not read. Resolves false when the port would not open. */
export async function reconnectAtBaud(baud: number, opts: ConnectCutterOptions): Promise<ConnectOutcome> {
  await disconnectCutter();
  const outcome = await connectCutter({ ...opts, baud, auto: false });
  if (outcome.ok && state.phase === 'open') await nudgeCutter(snippetLang(opts.format, opts.dialect), opts.unit ?? 'mm');
  return outcome;
}

/** Test hook: forget the session (the link itself is left alone). */
export const resetConnectSession = (): void => {
  state = initialConnectState;
  for (const l of listeners) l();
};

function subscribe(listener: () => void): () => void {
  listenToLink();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const plotterConnectSession = {
  subscribe,
  getSnapshot: (): ConnectState => state,
};

export function usePlotterConnect(): ConnectState {
  return useSyncExternalStore(plotterConnectSession.subscribe, plotterConnectSession.getSnapshot, plotterConnectSession.getSnapshot);
}
