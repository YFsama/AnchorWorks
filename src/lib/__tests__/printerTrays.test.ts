import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * printerTrays — the frontend of the driver-tray commands (printer_trays.rs):
 * the names a tray reads by, the sanitising of what the bridge hands back,
 * and the set / restore pair the Print dialog stages a tray with.
 */

const native = vi.hoisted(() => ({
  tauri: false,
  list: null as unknown,
  set: null as unknown,
  error: null as unknown,
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
}));

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => native.tauri,
    callNative: async <T>(cmd: string, args: Record<string, unknown>, webFallback: () => Promise<T> | T): Promise<T> => {
      if (!native.tauri) return await webFallback();
      native.calls.push({ cmd, args });
      if (native.error) throw native.error;
      if (cmd === 'printer_trays_list') return native.list as T;
      if (cmd === 'printer_trays_set') return native.set as T;
      if (cmd === 'printer_trays_restore') return undefined as T;
      throw new Error(`unexpected command ${cmd}`);
    },
  };
});

import { listDriverTrays, restoreDriverTray, setDriverTray, standardBinName, trayDisplayName } from '../printerTrays';

beforeEach(() => {
  native.tauri = false;
  native.list = null;
  native.set = null;
  native.error = null;
  native.calls = [];
});

describe('tray names', () => {
  it('reads the standard DMBIN sources and keeps the driver’s own name first', () => {
    expect(standardBinName(1)).toBe('Tray 1 (upper)');
    expect(standardBinName(2)).toBe('Tray 2 (lower)');
    expect(standardBinName(4)).toBe('Manual feed');
    expect(standardBinName(7)).toBe('Auto');
    expect(standardBinName(15)).toBe('Form source');
    expect(standardBinName(257)).toBeNull();
    expect(trayDisplayName({ source: 257, name: 'Cassette 1' })).toBe('Cassette 1');
    expect(trayDisplayName({ source: 257, name: '  ' })).toBe('Tray 257');
    expect(trayDisplayName({ source: 4, name: 'OnlyOne' })).toBe('Manual feed');
    expect(trayDisplayName({ source: 2, name: '' })).toBe('Tray 2 (lower)');
  });
});

describe('listDriverTrays', () => {
  it('is null off the desktop app and never throws there', async () => {
    expect(await listDriverTrays('EPSON L3250')).toBeNull();
    expect(native.calls).toEqual([]);
  });

  it('returns the driver’s trays with the queue’s current default, sanitised', async () => {
    native.tauri = true;
    native.list = {
      trays: [{ source: 257, name: 'Tray 1' }, { source: 258, name: 'Tray 2' }, { source: 'x', name: 'bad' }, null, { source: 259 }],
      defaultSource: 258, defaultName: 'Tray 2', defaultPaper: 9,
    };
    expect(await listDriverTrays('KONICA MINOLTA C360iSeriesPCL')).toEqual({
      trays: [{ source: 257, name: 'Tray 1' }, { source: 258, name: 'Tray 2' }, { source: 259, name: '' }],
      defaultSource: 258, defaultName: 'Tray 2', defaultPaper: 9,
    });
    expect(native.calls).toEqual([{ cmd: 'printer_trays_list', args: { printer: 'KONICA MINOLTA C360iSeriesPCL' } }]);
  });

  it('a queue without a per-user preference has no default, and a broken reply is null', async () => {
    native.tauri = true;
    native.list = { trays: [{ source: 257, name: 'Tray 1' }], defaultSource: null, defaultName: null, defaultPaper: null };
    expect(await listDriverTrays('Q')).toEqual({ trays: [{ source: 257, name: 'Tray 1' }], defaultSource: null, defaultName: null, defaultPaper: null });
    native.list = 'junk';
    expect(await listDriverTrays('Q')).toBeNull();
    native.error = new Error('Printer not found');
    expect(await listDriverTrays('Q')).toBeNull();
  });
});

describe('set / restore', () => {
  it('hands back what it replaced, for the restore after the print', async () => {
    native.tauri = true;
    native.set = { previous: '0100000002000000', source: 258, name: 'Tray 2' };
    expect(await setDriverTray('Q', 258)).toEqual({ previous: '0100000002000000', source: 258, name: 'Tray 2' });
    await restoreDriverTray('Q', '0100000002000000');
    expect(native.calls).toEqual([
      { cmd: 'printer_trays_set', args: { printer: 'Q', source: 258 } },
      { cmd: 'printer_trays_restore', args: { printer: 'Q', previous: '0100000002000000' } },
    ]);
    // A queue that had no preference before: nothing to put back.
    native.set = { previous: null, source: 258, name: null };
    expect(await setDriverTray('Q', 258)).toEqual({ previous: null, source: 258, name: null });
  });

  it('says it needs the desktop app, and passes the bridge error through', async () => {
    await expect(setDriverTray('Q', 258)).rejects.toThrow(/Windows desktop app/);
    await expect(restoreDriverTray('Q', null)).resolves.toBeUndefined();
    native.tauri = true;
    native.error = new Error('Access is denied. (Windows error 5)');
    await expect(setDriverTray('Q', 258)).rejects.toThrow(/Windows error 5/);
  });
});
