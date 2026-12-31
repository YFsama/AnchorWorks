import { beforeEach, describe, expect, it, vi } from 'vitest';

// The shared print pipeline is the one thing these tests must never run
// for real: stub it for the whole file, keep everything else from printer.ts.
vi.mock('../printer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../printer')>();
  return { ...actual, printHtmlDocument: vi.fn() };
});

import {
  describePrintEnvironment, runPrintSelfTest, testPagePayload, printTestPage, TEST_PAGE_KINDS, describeSpoolerBits, describeJobBits,
  isBlockingSpoolerBits, mix, SPOOLER_BIT_NAMES, JOB_FLAG_NAMES, transportLabel, shellLabel,
  type PrintSelfTestDeps,
} from '../printDebug';
import { PRINTER_STATUS_BITS, PRINTER_ATTRIBUTE_BITS, JOB_STATUS_BITS } from '../printerErrors';
import { getVirtualPrinter, resetVirtualPrinter, VIRTUAL_PRINTER_ID } from '../printerSimulator';
import { buildPrintDocumentHtml, printHtmlDocument } from '../printer';

beforeEach(() => { resetVirtualPrinter(); });

describe('test pages', () => {
  it('exposes five kinds with label and hint', () => {
    expect(TEST_PAGE_KINDS.map(k => k.id)).toEqual(['nozzle', 'alignment', 'colorbars', 'ruler', 'registration']);
    for (const k of TEST_PAGE_KINDS) expect(k.hint.length).toBeGreaterThan(0);
  });

  it('builds an A4 payload in millimetres for every kind', () => {
    for (const k of TEST_PAGE_KINDS) {
      const p = testPagePayload(k.id);
      expect(p.css).toContain('@page { size: 210mm 297mm; margin: 10mm; }');
      expect(p.body).toContain('<svg');
      expect(p.body).toContain('mm');
      expect(p.title).toContain('Anchorworks – ');
      // The standalone document the iframe transport writes is well-formed.
      const html = buildPrintDocumentHtml(p);
      expect(html.startsWith('<!doctype html>')).toBe(true);
      expect(html).toContain('window.print()');
    }
  });

  it('draws six inks on the nozzle check and the rulers on the true-size page', () => {
    const nozzle = testPagePayload('nozzle').body;
    for (const ink of ['K', 'C', 'M', 'Y', 'LC', 'LM']) expect(nozzle).toContain(`>${ink}</text>`);
    expect(nozzle.match(/<circle/g)?.length).toBeGreaterThan(2000);
    const ruler = testPagePayload('ruler').body;
    expect(ruler).toContain('100 mm ruler');
    expect(ruler).toContain('25.4');
    expect(ruler).toContain('150 mm line');
    expect(ruler).toContain('50 mm');
    const reg = testPagePayload('registration').body;
    expect(reg).toContain('150 × 100 mm box');
    expect(reg).toContain('<circle');
    const bars = testPagePayload('colorbars').body;
    expect(bars).toContain('rgb(');
    expect(bars).toContain('21-step grey ramp');
    const align = testPagePayload('alignment').body;
    expect(align).toContain('7'); // seven blocks
    expect(align).toContain('one straight line');
  });

  it('mixes colours linearly for the tint ramps', () => {
    expect(mix('#000000', '#ffffff', 0)).toBe('rgb(0,0,0)');
    expect(mix('#000000', '#ffffff', 1)).toBe('rgb(255,255,255)');
    expect(mix('#000000', '#ffffff', 0.5)).toBe('rgb(128,128,128)');
    expect(mix('#00aeef', '#ffffff', 0.9)).toBe('rgb(230,247,253)');
  });
});

describe('environment', () => {
  it('describes the shell and the transport the app will pick', () => {
    const tauri = describePrintEnvironment({ shell: 'tauri', defaultPrinter: 'EPSON ET-2800', queueCount: 3 });
    expect(tauri.find(r => r.id === 'shell')!.value).toBe('Desktop app (Tauri)');
    expect(tauri.find(r => r.id === 'transport')!.value).toBe(transportLabel('native'));
    expect(tauri.find(r => r.id === 'default')!.value).toBe('EPSON ET-2800');
    expect(tauri.find(r => r.id === 'queues')!.value).toBe('3');
    const web = describePrintEnvironment({ shell: 'web' });
    expect(web.find(r => r.id === 'transport')!.value).toBe(transportLabel('iframe'));
    expect(web.find(r => r.id === 'window')!.value).toMatch(/\d+×\d+ px · [\d.]+× DPR/);
    expect(web.find(r => r.id === 'print-api')!.value).toBe('Available');
    expect(web.some(r => r.id === 'default')).toBe(false);
    expect(shellLabel('electron')).toBe('Electron');
  });

  it('names set bits', () => {
    expect(describeSpoolerBits(PRINTER_STATUS_BITS.PAPER_JAM | PRINTER_STATUS_BITS.ERROR, PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE | PRINTER_ATTRIBUTE_BITS.DEFAULT))
      .toEqual(['Error', 'Paper jam', 'Default printer', 'Use Printer Offline']);
    expect(describeJobBits(JOB_STATUS_BITS.OFFLINE | JOB_STATUS_BITS.PAUSED)).toEqual(['Paused', 'Waiting — printer offline']);
    expect(describeSpoolerBits(0, 0)).toEqual([]);
    expect(SPOOLER_BIT_NAMES.every(([, where]) => where === 'status' || where === 'attributes')).toBe(true);
    expect(JOB_FLAG_NAMES.length).toBe(12);
  });

  it('tells blocking flags from informational ones', () => {
    expect(isBlockingSpoolerBits(PRINTER_STATUS_BITS.PAUSED, 0)).toBe(true);
    expect(isBlockingSpoolerBits(0, PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE)).toBe(true);
    expect(isBlockingSpoolerBits(PRINTER_STATUS_BITS.PAPER_OUT, 0)).toBe(true);
    expect(isBlockingSpoolerBits(PRINTER_STATUS_BITS.PRINTING | PRINTER_STATUS_BITS.POWER_SAVE, PRINTER_ATTRIBUTE_BITS.DEFAULT)).toBe(false);
  });
});

function deps(over: Partial<PrintSelfTestDeps> = {}): PrintSelfTestDeps {
  let t = 0;
  return {
    printer: VIRTUAL_PRINTER_ID, virtual: true, transport: 'virtual', shell: 'web',
    listPrinters: async () => ({ printers: [], error: '' }),
    spoolerStatus: async () => null,
    spoolerJobs: async () => [],
    rawTransact: async (_p, hex) => getVirtualPrinter().write(hexToBytes(hex)),
    now: () => (t += 100),
    ...over,
  };
}

const hexToBytes = (hex: string): Uint8Array => {
  const clean = hex.replace(/\s+/g, '');
  return Uint8Array.from(clean.match(/.{2}/g)!.map(b => parseInt(b, 16)));
};

describe('runPrintSelfTest', () => {
  it('runs every step on the virtual printer and fails nothing', async () => {
    const steps = await runPrintSelfTest(deps());
    expect(steps.map(s => s.label)).toEqual([
      'Runtime', 'Printer', 'Queue list', 'Raw channel (@EJL ID probe)', 'Status query (ST2)', 'Queue', 'Test page',
    ]);
    expect(steps.every(s => s.status !== 'fail')).toBe(true);
    const id = steps.find(s => s.label.startsWith('Raw channel'))!;
    expect(id.status).toBe('pass');
    expect(id.detail).toContain('MFG:EPSON');
    expect(id.ms).toBeGreaterThan(0);
    const st = steps.find(s => s.label === 'Status query (ST2)')!;
    expect(st.status).toBe('pass');
    expect(st.detail).toContain('Black 78%');
  });

  it('reads queue flags and bidirectional support on the spooler path', async () => {
    const steps = await runPrintSelfTest(deps({
      virtual: false, shell: 'tauri',
      listPrinters: async () => ({ printers: [{ name: 'EPSON ET-2800 Series', port: 'USB003', driver: 'EPSON', isDefault: true, isNetwork: false, status: 'idle', isEpson: true }], error: '' }),
      spoolerStatus: async () => ({ name: 'EPSON ET-2800 Series', port: 'USB003', driver: 'EPSON', status: PRINTER_STATUS_BITS.PAUSED, attributes: 0, jobCount: 0, averagePpm: 0 }),
      rawTransact: async () => new Uint8Array(0),
    }));
    const flags = steps.find(s => s.label === 'Queue flags')!;
    expect(flags.status).toBe('fail');
    expect(flags.detail).toBe('Paused');
    expect(steps.find(s => s.label === 'Bidirectional support')!.status).toBe('info');
    expect(steps.find(s => s.label === 'Queue list')!.detail).toBe('1 queue installed.');
    // Silence is info, never a failure.
    expect(steps.find(s => s.label.startsWith('Raw channel'))!.status).toBe('info');
    expect(steps.find(s => s.label === 'Status query (ST2)')!.detail).toContain('1284.4');
  });

  it('fails on link errors, missing printers and stuck jobs, without stopping', async () => {
    const steps = await runPrintSelfTest(deps({
      virtual: false, shell: 'tauri',
      listPrinters: async () => ({ printers: [], error: 'EnumPrinters failed' }),
      spoolerStatus: async () => { throw new Error('OpenPrinter failed (Windows error 1722)'); },
      rawTransact: async () => { throw new Error('WritePrinter failed.'); },
      spoolerJobs: async () => [{ id: 4, document: 'old', user: '', machine: '', dataType: 'RAW', status: 0, statusText: '', position: 1, totalPages: 1, pagesPrinted: 0, submittedMs: Date.now() - 60 * 60_000 }],
      now: () => Date.now(),
    }));
    const by = Object.fromEntries(steps.map(s => [s.label, s]));
    expect(by['Queue list']).toMatchObject({ status: 'fail', detail: 'EnumPrinters failed' });
    expect(by['Queue flags']).toMatchObject({ status: 'fail', detail: 'OpenPrinter failed (Windows error 1722)' });
    expect(by['Raw channel (@EJL ID probe)']).toMatchObject({ status: 'fail', detail: 'WritePrinter failed.' });
    expect(by['Status query (ST2)'].status).toBe('fail');
    expect(by['Queue']).toMatchObject({ status: 'fail' });
    expect(by['Queue'].detail).toContain('waiting for over 10 min');
    expect(by['Runtime'].status).toBe('pass');
  });

  it('stops at the printer step when nothing is selected', async () => {
    const steps = await runPrintSelfTest(deps({ printer: null, virtual: false }));
    expect(steps).toHaveLength(2);
    expect(steps[1]).toMatchObject({ label: 'Printer', status: 'fail' });
  });

  it('reports an empty spooler-side queue as pass and moving jobs as info', async () => {
    const job = { id: 9, document: 'now', user: '', machine: '', dataType: 'RAW', status: JOB_STATUS_BITS.PRINTING, statusText: '', position: 1, totalPages: 2, pagesPrinted: 1, submittedMs: Date.now() };
    const steps = await runPrintSelfTest(deps({ virtual: false, shell: 'tauri', spoolerJobs: async () => [job] }));
    expect(steps.find(s => s.label === 'Queue')).toMatchObject({ status: 'info', detail: '1 job in the queue, all moving.' });
  });

  it('jobs behind an offline or paused queue wait on the queue — they are not moving', async () => {
    const job = { id: 9, document: 'now', user: '', machine: '', dataType: 'RAW', status: 0, statusText: '', position: 1, totalPages: 1, pagesPrinted: 0, submittedMs: Date.now() };
    const flags = (status: number, jobCount: number) => async () => ({ name: 'EPSON ET-2800 Series', port: 'USB003', driver: 'EPSON', status, attributes: 0, jobCount, averagePpm: 0 });
    const offline = await runPrintSelfTest(deps({ virtual: false, shell: 'tauri', spoolerJobs: async () => [job], spoolerStatus: flags(PRINTER_STATUS_BITS.OFFLINE, 1) }));
    expect(offline.find(s => s.label === 'Queue')).toMatchObject({ status: 'fail', detail: '1 job waiting — the queue is Offline.' });
    const paused = await runPrintSelfTest(deps({ virtual: false, shell: 'tauri', spoolerJobs: async () => [job, { ...job, id: 10 }], spoolerStatus: flags(PRINTER_STATUS_BITS.PAUSED, 2) }));
    expect(paused.find(s => s.label === 'Queue')).toMatchObject({ status: 'fail', detail: '2 jobs waiting — the queue is Paused.' });
  });

  it('prints a test page through the shared pipeline only when asked', () => {
    expect(printHtmlDocument).not.toHaveBeenCalled();
    printTestPage('ruler');
    expect(printHtmlDocument).toHaveBeenCalledTimes(1);
    expect(vi.mocked(printHtmlDocument).mock.calls[0]![0]).toMatchObject({ title: 'Anchorworks – True-size ruler' });
  });
});
