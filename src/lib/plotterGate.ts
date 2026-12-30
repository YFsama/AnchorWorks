/**
 * The link gate — one place decides, in the operator's words, why nothing
 * went out while the cutter was not linked. Mirrors `LinkOpenErrorCode`
 * (plotterLink.ts) plus `busy`. Pure: no React, no I/O — the callers wrap
 * both strings in t(). Shared by the dialog (ensureLink) and the status-bar
 * chip so the two never explain the same failure differently.
 */

export type PlotterLinkGate =
  | 'cancelled' | 'no-port' | 'pick-port' | 'unavailable' | 'open-failed' | 'busy';

export interface LinkGateHint {
  kind: 'info' | 'warn' | 'error';
  /** Toast title. */
  title: string;
  /** Toast body — the next step, in plain words (never a raw DOMException). */
  message: string;
}

/** A port that would not open, in words. The browser's and Windows' own
 *  messages cover a handful of real situations — each gets the sentence that
 *  says what to DO; anything else keeps its text minus the "XxxError:"
 *  prefix. English source strings: the callers wrap the result in t(). */
export function readableOpenFailure(message: string): string {
  const text = message.trim();
  if (/already open|access is denied|permission denied/i.test(text)) {
    return 'Another program is using this port — the cutter’s own software or a serial monitor. Close it and try again.';
  }
  if (/not found|no such|does not exist|cannot find/i.test(text)) {
    return 'The port is no longer there. Unplug the cutter, plug it back in and try again.';
  }
  if (/SecurityError|blocked by policy/i.test(text)) {
    return 'The browser blocked the serial port — it needs HTTPS or localhost, and its permission.';
  }
  const plain = text.replace(/^[A-Za-z]*Error:\s*/, '');
  return plain || 'Nothing was sent. Check the cable and power, then try again.';
}

/** Operator-facing hint for a failed link gate. `detail` is the transport's
 *  own readable reason and is only used where it helps (several ports / an
 *  open failure); a dismissed chooser never echoes the browser's raw text. */
export function describeLinkGate(gate: PlotterLinkGate, detail = ''): LinkGateHint {
  switch (gate) {
    case 'cancelled':
      return { kind: 'info', title: 'Port selection cancelled', message: 'Nothing was sent. Pick the cutter’s serial port here, or use Save File instead.' };
    case 'no-port':
      return { kind: 'warn', title: 'No serial ports detected', message: 'Nothing was sent. Connect the plotter with a USB cable, power it on, then rescan and try again.' };
    case 'pick-port':
      return { kind: 'warn', title: 'Multiple serial ports detected', message: detail || 'Pick the plotter’s port first.' };
    case 'unavailable':
      return { kind: 'warn', title: 'Direct USB sending unavailable', message: 'Direct USB sending needs the desktop app or Chrome/Edge over HTTPS / localhost. Use Save File instead.' };
    case 'busy':
      return { kind: 'info', title: 'Connecting…', message: 'A connection attempt is already running — wait for it to finish, then try again.' };
    default:
      return { kind: 'error', title: 'Could not open the serial port', message: detail ? readableOpenFailure(detail) : 'Nothing was sent. Check the cable and power, then try again.' };
  }
}
