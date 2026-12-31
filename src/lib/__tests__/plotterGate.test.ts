import { describe, it, expect } from 'vitest';
import { describeLinkGate, openFailureHint, openFailureKind, readableOpenFailure, type PlotterLinkGate } from '../plotterGate';
import { zhDict } from '../i18n-zh';

describe('openFailureKind', () => {
  it('reads the Windows error number, whatever language the message is in', () => {
    expect(openFailureKind('拒绝访问。 (os error 5)')).toBe('in-use');
    expect(openFailureKind('Access is denied. (os error 5)')).toBe('in-use');
    expect(openFailureKind('The process cannot access the file because it is being used by another process. (os error 32)')).toBe('in-use');
    expect(openFailureKind('系统找不到指定的文件。 (os error 2)')).toBe('gone');
    expect(openFailureKind('The system cannot find the file specified. (os error 2)')).toBe('gone');
    expect(openFailureKind('参数错误。 (os error 87)')).toBe('driver');
    expect(openFailureKind('A device which does not exist was specified. (os error 433)')).toBe('driver');
    expect(openFailureKind('A device attached to the system is not functioning. (os error 31)')).toBe('driver');
  });

  it('the number wins over the words: "does not exist" with code 433 is a driver, not a vanished port', () => {
    expect(openFailureKind('A device which does not exist was specified. (os error 433)')).toBe('driver');
    expect(openFailureKind('A device which does not exist was specified.')).toBe('gone');
  });

  it('falls back to the English and Chinese message text', () => {
    expect(openFailureKind('NetworkError: Permission denied.')).toBe('in-use');
    expect(openFailureKind('NotFoundError: Port not found.')).toBe('gone');
    // The chooser's dismissal text ("No port selected") names no situation — it is classified as 'cancelled' upstream.
    expect(openFailureKind('NotFoundError: No port selected by the user.')).toBe('unknown');
    expect(openFailureKind('The parameter is incorrect.')).toBe('driver');
    expect(openFailureKind('找不到指定的文件。')).toBe('gone');
    expect(openFailureKind('Something odd happened')).toBe('unknown');
    expect(openFailureKind('')).toBe('unknown');
  });
});

describe('readableOpenFailure', () => {
  it('each situation gets its own next step', () => {
    expect(readableOpenFailure('拒绝访问。 (os error 5)')).toBe('Another program is using this port — the cutter’s own software or a serial monitor. Close it and try again.');
    expect(readableOpenFailure('系统找不到指定的文件。 (os error 2)')).toBe('The port is no longer there. Unplug the cutter, plug it back in and try again.');
    expect(readableOpenFailure('参数错误。 (os error 87)')).toBe('The port’s driver refused to open it — the usual sign of a counterfeit or outdated USB-serial driver (PL2303, CH340). Reinstall the chip maker’s driver, or try another cable.');
    expect(readableOpenFailure('SecurityError: The serial port is blocked by policy.')).toBe('The browser blocked the serial port — it needs HTTPS or localhost, and its permission.');
  });

  it('anything else keeps its text minus the error-name prefix; nothing gets the generic line', () => {
    expect(readableOpenFailure('NotFoundError: Port not found.')).toBe('The port is no longer there. Unplug the cutter, plug it back in and try again.');
    expect(readableOpenFailure('NotFoundError: No port selected by the user.')).toBe('No port selected by the user.');
    expect(readableOpenFailure('InvalidStateError: The port is already open.')).toContain('Another program is using this port');
    expect(readableOpenFailure('SomeCustomError: odd text')).toBe('odd text');
    expect(readableOpenFailure('')).toBe('Nothing was sent. Check the cable and power, then try again.');
  });
});

describe('openFailureHint', () => {
  it('adds a step only where the readable sentence left one out', () => {
    expect(openFailureHint('The port did not open in time — the USB adapter’s driver is not answering. Unplug the cutter, plug it back in and try again.'))
      .toBe('Another program using the port (the cutter’s own software, a serial monitor) keeps it busy — close those first.');
    expect(openFailureHint(readableOpenFailure('参数错误。 (os error 87)')))
      .toBe('Counterfeit PL2303 and old CH340 cables do this — the quickest test is a different cable.');
    expect(openFailureHint(readableOpenFailure('拒绝访问。 (os error 5)'))).toBeNull();
    expect(openFailureHint(readableOpenFailure('系统找不到指定的文件。 (os error 2)'))).toBeNull();
  });
});

describe('describeLinkGate', () => {
  const gates: PlotterLinkGate[] = ['cancelled', 'no-port', 'pick-port', 'unavailable', 'open-failed', 'busy'];

  it("says 'printer' mode when no port is listed — a cutter in that USB mode never shows a COM port", () => {
    const hint = describeLinkGate('no-port');
    expect(hint.kind).toBe('warn');
    expect(hint.message).toContain('printer” mode');
  });

  it('explains a named failure over the generic one when several ports exist', () => {
    expect(describeLinkGate('pick-port', 'Ports: COM3, COM7').message).toBe('Ports: COM3, COM7');
    expect(describeLinkGate('pick-port').message).toBe('Pick the plotter’s port first.');
  });

  it('every sentence it can produce has a Chinese translation — they reach t() through a variable, so the source scan cannot see them', () => {
    // Raw unknown text passes through untranslated on purpose — only the gate's own sentences are checked.
    const details = ['', '拒绝访问。 (os error 5)', '系统找不到指定的文件。 (os error 2)', '参数错误。 (os error 87)', 'SecurityError: blocked by policy'];
    const strings = new Set<string>();
    for (const gate of gates) for (const d of gate === 'open-failed' ? details : ['']) {
      const hint = describeLinkGate(gate, d);
      strings.add(hint.title); strings.add(hint.message);
    }
    const missing = [...strings].filter(s => !(s in zhDict));
    expect(missing).toEqual([]);
  });
});
