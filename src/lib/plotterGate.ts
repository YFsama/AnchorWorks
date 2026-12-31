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

/** What a port that would not open is suffering from. */
export type OpenFailureKind =
  /** Another program holds the port. */
  | 'in-use'
  /** The port is gone (unplugged, wrong name). */
  | 'gone'
  /** The port is listed but its driver will not serve it — the usual face
   *  of a counterfeit or outdated USB-serial driver. */
  | 'driver'
  | 'unknown';

/**
 * Read a failed open the way the operator should act on it. Windows codes
 * come first because the OS message is in the system language: on a Chinese
 * Windows "拒绝访问 (os error 5)" carries no English word to match, but the
 * number is the same everywhere. (serialport reports them as
 * "<message> (os error N)".)
 */
export function openFailureKind(message: string): OpenFailureKind {
  const text = message.trim();
  const code = Number(/\(os error (\d+)\)/.exec(text)?.[1]);
  if (code === 5 || code === 32) return 'in-use';            // access denied / sharing violation
  if (code === 2 || code === 3) return 'gone';               // file / path not found
  if (code === 31 || code === 87 || code === 433) return 'driver'; // device not functioning / parameter incorrect / no such device
  if (/already open|access is denied|permission denied|拒绝访问/i.test(text)) return 'in-use';
  if (/parameter is incorrect|not functioning|参数错误/i.test(text)) return 'driver';
  if (/not found|no such|does not exist|cannot find|找不到|不存在/i.test(text)) return 'gone';
  return 'unknown';
}

/** A port that would not open, in words. Each situation gets the sentence
 *  that says what to DO; anything else keeps its text minus the "XxxError:"
 *  prefix. English source strings: the callers wrap the result in t(). */
export function readableOpenFailure(message: string): string {
  switch (openFailureKind(message)) {
    case 'in-use':
      return 'Another program is using this port — the cutter’s own software or a serial monitor. Close it and try again.';
    case 'gone':
      return 'The port is no longer there. Unplug the cutter, plug it back in and try again.';
    case 'driver':
      return 'The port’s driver refused to open it — the usual sign of a counterfeit or outdated USB-serial driver (PL2303, CH340). Reinstall the chip maker’s driver, or try another cable.';
    default: {
      if (/SecurityError|blocked by policy/i.test(message)) {
        return 'The browser blocked the serial port — it needs HTTPS or localhost, and its permission.';
      }
      const plain = message.trim().replace(/^[A-Za-z]*Error:\s*/, '');
      return plain || 'Nothing was sent. Check the cable and power, then try again.';
    }
  }
}

/** The next step beyond what a readable open failure already says — or null
 *  when the sentence was complete. The troubleshoot panel prints the detail
 *  and then this; one fixed "another program is using the port" line under
 *  every failure alike misled whenever it was a driver that had refused. */
export function openFailureHint(detail: string): string | null {
  if (/did not open in time/i.test(detail)) {
    return 'Another program using the port (the cutter’s own software, a serial monitor) keeps it busy — close those first.';
  }
  if (/driver refused/i.test(detail)) {
    return 'Counterfeit PL2303 and old CH340 cables do this — the quickest test is a different cable.';
  }
  return null;
}

/** Operator-facing hint for a failed link gate. `detail` is the transport's
 *  own readable reason and is only used where it helps (several ports / an
 *  open failure); a dismissed chooser never echoes the browser's raw text. */
export function describeLinkGate(gate: PlotterLinkGate, detail = ''): LinkGateHint {
  switch (gate) {
    case 'cancelled':
      return { kind: 'info', title: 'Port selection cancelled', message: 'Nothing was sent. Pick the cutter’s serial port here, or use Save File instead.' };
    case 'no-port':
      return { kind: 'warn', title: 'No serial ports detected', message: 'Nothing was sent. Connect the cutter with a USB cable, power it on, then rescan and try again. A cutter whose USB is in “printer” mode shows up as a printer instead of a port — switch its USB mode to serial (virtual COM) on the panel.' };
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
