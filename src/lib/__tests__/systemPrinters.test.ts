import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * systemPrinters — the bridge to the Rust `printers_list` command. The
 * harness scripts ../runtime's callNative the way printer.test.ts does
 * (web default → the fallback; native → canned rows or a rejection).
 */

const native = vi.hoisted(() => ({
  tauri: false,
  rows: null as unknown,
  error: null as unknown,
  calls: 0,
}));

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => native.tauri,
    callNative: async <T>(
      _cmd: string,
      _args: Record<string, unknown> | undefined,
      webFallback: () => Promise<T> | T,
    ): Promise<T> => {
      if (!native.tauri) return await webFallback();
      native.calls += 1;
      if (native.error) throw native.error;
      return native.rows as T;
    },
  };
});

import {
  fetchSystemPrinters,
  isNetworkPort,
  printerStatusLabelKey,
  suggestProfileName,
  type SystemPrinter,
} from '../systemPrinters';

const row = (name: string, extra: Partial<SystemPrinter> = {}): SystemPrinter => ({
  name,
  port: 'USB001',
  driver: 'Generic / Text Only',
  isDefault: false,
  isNetwork: false,
  status: 'idle',
  isEpson: false,
  ...extra,
});

beforeEach(() => {
  native.tauri = false;
  native.rows = null;
  native.error = null;
  native.calls = 0;
});

describe('fetchSystemPrinters', () => {
  it('is an empty, error-free list on the web (browsers expose no queue list)', async () => {
    expect(await fetchSystemPrinters()).toEqual({ printers: [], error: '' });
    expect(native.calls).toBe(0);
  });

  it('returns the spooler rows sorted, de-duplicated and sanitised', async () => {
    native.tauri = true;
    native.rows = [
      row('XP-80', { status: 'offline' }),
      row('Microsoft Print to PDF', { status: 3 as unknown as string, port: 'PORTPROMPT:', isDefault: true }),
      { name: 'EPSON L3250', port: 'WSD-7eee1cb0', driver: 'EPSON L3250 Series', isNetwork: false, status: 'paper-out', isEpson: true, isDefault: false },
      { name: 'EPSON L3250', port: 'other' }, // a connection to the same queue
      { name: '', port: 'x' }, // nameless → dropped
      'junk',
      null,
    ];
    const { printers, error } = await fetchSystemPrinters();
    expect(error).toBe('');
    expect(printers.map((p) => p.name)).toEqual(['EPSON L3250', 'Microsoft Print to PDF', 'XP-80']);
    expect(printers[0]).toEqual({
      name: 'EPSON L3250', port: 'WSD-7eee1cb0', driver: 'EPSON L3250 Series', isDefault: false,
      isNetwork: true, // read from the WSD port — WinSpool's own flag only covers share connections
      status: 'paper-out', isEpson: true,
      // Vendor comes from the driver / queue name; the address from the port name when it carries one.
      vendor: 'epson', host: null, hostSource: null,
    });
    expect(printers[1].status).toBe('unknown'); // an unlisted status string never reaches the labels
    expect(printers[1].isDefault).toBe(true);
    expect(printers[2].status).toBe('offline');
  });

  it('reports why the list is empty when the spooler cannot be read', async () => {
    native.tauri = true;
    native.error = new Error('lpstat failed: lpstat could not be run: No such file or directory — is CUPS running?');
    expect(await fetchSystemPrinters()).toEqual({ printers: [], error: 'lpstat failed: lpstat could not be run: No such file or directory — is CUPS running?' });
    native.error = 'spooler busy';
    expect((await fetchSystemPrinters()).error).toBe('spooler busy');
    native.error = null;
    native.rows = 'not an array';
    expect(await fetchSystemPrinters()).toEqual({ printers: [], error: '' });
  });
});

describe('isNetworkPort', () => {
  it('recognises WSD, raw-IP, host-name and URI ports; USB / file / prompt ports are local', () => {
    expect(isNetworkPort('WSD-1074f7f3-f440-4754-8005-2103bab9a6ad')).toBe(true);
    expect(isNetworkPort('IP_192.168.1.50')).toBe(true);
    expect(isNetworkPort('192.168.1.50')).toBe(true);
    expect(isNetworkPort('192.168.1.50:9100')).toBe(true);
    expect(isNetworkPort('socket://192.168.1.50:9100')).toBe(true);
    expect(isNetworkPort('ipp://printer.lan/ipp/print')).toBe(true);
    expect(isNetworkPort('CNFB1')).toBe(false); // Canon USB / Bluetooth class port
    expect(isNetworkPort('USB001')).toBe(false);
    expect(isNetworkPort('PORTPROMPT:')).toBe(false);
    expect(isNetworkPort('Documents\\*.pdf')).toBe(false);
    expect(isNetworkPort('nul:')).toBe(false);
    expect(isNetworkPort('')).toBe(false);
  });
});

describe('labels', () => {
  it('maps every spooler status to a translated label key', () => {
    expect(printerStatusLabelKey('idle')).toBe('Idle');
    expect(printerStatusLabelKey('paper-out')).toBe('Out of paper');
    expect(printerStatusLabelKey('paper-jam')).toBe('Paper jam');
    expect(printerStatusLabelKey('error')).toBe('Needs attention');
    expect(printerStatusLabelKey('something-new')).toBe('Status unknown');
  });

  it('suggests the model from a "QUEUE (Model)" name', () => {
    expect(suggestProfileName(row('EPSONCAF163 (L3250 Series)'))).toBe('L3250 Series');
    expect(suggestProfileName(row('XP-80C'))).toBe('XP-80C');
    expect(suggestProfileName(row('  NPI0BA6DF (HP LaserJet MFP M232dw)  '))).toBe('HP LaserJet MFP M232dw');
  });
});
