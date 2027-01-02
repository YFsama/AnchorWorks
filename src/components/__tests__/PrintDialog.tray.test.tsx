import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrintDialog } from '../PrintDialog';
import { useEditor } from '../../store/editor';
import { toast } from '../../lib/toast';
import { newPrinterProfileDraft, loadPrinterPrefs, savePrinterProfile } from '../../lib/printerProfiles';
import type { PrintOptions } from '../../lib/printPage';
import type { PrintPrep } from '../../lib/printPrep';
import { printLayout, type PrintPlacement } from '../../lib/printLayout';

/**
 * The Paper tray picker of the Print dialog (printerTrays.ts is covered in
 * src/lib/__tests__/printerTrays.test.ts): the driver's trays of the picked
 * profile's queue are listed, a picked tray is written into the queue's
 * per-user preference right before the print, and put back once the print
 * dialog has closed — through the print payload's `onDone` hook.
 */

const io = vi.hoisted(() => ({
  tauri: true,
  calls: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
  setFails: false,
  restoreFails: false,
  printCanvas: vi.fn<(opts: PrintOptions, prep?: PrintPrep, hooks?: { onDone?: () => void }) => PrintPlacement | null>(),
  hooks: null as { onDone?: () => void } | null | undefined,
}));

vi.mock('../../lib/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => io.tauri,
    callNative: async <T,>(cmd: string, args: Record<string, unknown>, webFallback: () => Promise<T> | T): Promise<T> => {
      if (!io.tauri) return await webFallback();
      io.calls.push({ cmd, args });
      if (cmd === 'printers_list') return [] as T;
      if (cmd === 'printer_trays_list') {
        return {
          trays: [{ source: 257, name: 'Tray 1' }, { source: 258, name: 'Tray 2' }, { source: 259, name: 'Bypass Tray' }],
          defaultSource: 257, defaultName: 'Tray 1', defaultPaper: 9,
        } as T;
      }
      if (cmd === 'printer_trays_set') {
        if (io.setFails) throw new Error('Access is denied. (Windows error 5)');
        return { previous: '01000000', source: args.source, name: 'Tray 2' } as T;
      }
      if (cmd === 'printer_trays_restore') {
        if (io.restoreFails) throw new Error('Access is denied. (Windows error 5)');
        return undefined as T;
      }
      throw new Error(`unexpected command ${cmd}`);
    },
  };
});

vi.mock('../../lib/printer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/printer')>();
  return { ...actual, printCanvas: io.printCanvas };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const QUEUE = 'KONICA MINOLTA C360iSeriesPCL';

let host: HTMLDivElement;
let roots: Root[];

async function mountDialog(): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    useEditor.setState({ showPrint: true, openPrintPrep: false, cutPaths: [] });
    root.render(<PrintDialog />);
  });
  return container;
}

async function settle(): Promise<void> {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string, event = 'input'): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  });
}

const printerSelect = (c: HTMLElement) => c.querySelector<HTMLSelectElement>('select[aria-label="Printer"]')!;
const traySelect = (c: HTMLElement) => c.querySelector<HTMLSelectElement>('select[data-print-tray]');
const printButton = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLButtonElement>('[data-print-output-action]')).find((b) => b.textContent?.trim() === 'Print')!;

function place(opts: PrintOptions, prep?: PrintPrep): PrintPlacement {
  const viewBox = { x: 0, y: 0, w: 800, h: 600 };
  return { viewBox, layout: printLayout(viewBox.w, viewBox.h, opts, prep)! };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  io.calls = [];
  io.setFails = false;
  io.restoreFails = false;
  io.hooks = null;
  io.printCanvas.mockReset();
  io.printCanvas.mockImplementation((opts, prep, hooks) => { io.hooks = hooks; return place(opts, prep); });
  useEditor.setState({ cutPaths: [], showPrint: false, openPrintPrep: false, showPlotter: false, showPrinterManager: false, plotterPrintJobId: null });
  savePrinterProfile({ ...newPrinterProfileDraft({ name: 'bizhub C360i', systemPrinter: QUEUE }) });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
});

const commands = (name: string) => io.calls.filter(c => c.cmd === name).map(c => c.args);

describe('PrintDialog paper tray', () => {
  it('lists the driver’s trays of the picked profile’s queue, printer default first', async () => {
    const c = await mountDialog();
    expect(traySelect(c)).toBeNull(); // nothing picked yet
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    const tray = traySelect(c)!;
    expect(tray).not.toBeNull();
    expect(Array.from(tray.options).map(o => o.textContent)).toEqual(['Printer default', 'Tray 1', 'Tray 2', 'Bypass Tray']);
    expect(tray.value).toBe(''); // "Printer default": the print dialog opens on whatever the queue's preference is
    expect(commands('printer_trays_list')).toEqual([{ printer: QUEUE }]);
  });

  it('stages the picked tray before the print and puts the preference back once the print is over', async () => {
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    setValue(traySelect(c)!, '258', 'change');
    click(printButton(c));
    await settle();
    expect(io.printCanvas).toHaveBeenCalledTimes(1);
    const setCalls = commands('printer_trays_set');
    expect(setCalls).toEqual([{ printer: QUEUE, source: 258 }]);
    // The dialog is still open in the OS: nothing restored yet.
    expect(commands('printer_trays_restore')).toEqual([]);
    act(() => { io.hooks!.onDone!(); });
    await settle();
    expect(commands('printer_trays_restore')).toEqual([{ printer: QUEUE, previous: '01000000' }]);
    // The pick round-trips with the settings.
    expect(loadPrinterPrefs().traySource).toBe(258);
  });

  it('leaves the queue alone on Printer default', async () => {
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    click(printButton(c));
    await settle();
    expect(io.printCanvas).toHaveBeenCalledTimes(1);
    expect(commands('printer_trays_set')).toEqual([]);
    expect(io.hooks).toBeUndefined();
  });

  it('a saved tray the driver no longer lists falls back to Printer default', async () => {
    const { savePrinterPrefs } = await import('../../lib/printerProfiles');
    savePrinterPrefs({ traySource: 999 });
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    expect(traySelect(c)!.value).toBe('');
  });

  it('does not print when the tray cannot be staged, and restores when the print pipeline throws', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('toast');
    io.setFails = true;
    let c = await mountDialog();
    let select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    setValue(traySelect(c)!, '258', 'change');
    click(printButton(c));
    await settle();
    expect(error).toHaveBeenCalledWith('Access is denied. (Windows error 5)', { title: 'Paper tray' });
    expect(io.printCanvas).not.toHaveBeenCalled();
    expect(useEditor.getState().showPrint).toBe(true);

    // staged, then the print throws: the preference goes back at once
    io.setFails = false;
    io.printCanvas.mockImplementation(() => { throw new Error('no transport'); });
    act(() => { useEditor.setState({ showPrint: false }); });
    c = await mountDialog();
    select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    setValue(traySelect(c)!, '258', 'change');
    click(printButton(c));
    await settle();
    expect(error).toHaveBeenCalledWith('no transport', { title: 'Print failed' });
    expect(commands('printer_trays_restore')).toEqual([{ printer: QUEUE, previous: '01000000' }]);
    expect(useEditor.getState().showPrint).toBe(true);
  });

  it('reports a restore that failed — the operator should know their preference stayed changed', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('toast');
    io.restoreFails = true;
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    setValue(traySelect(c)!, '258', 'change');
    click(printButton(c));
    await settle();
    act(() => { io.hooks!.onDone!(); });
    await settle();
    expect(error).toHaveBeenCalledWith('The paper tray could not be put back: Access is denied. (Windows error 5)', { title: 'Paper tray' });
  });

  it('shows no picker off the desktop app', async () => {
    io.tauri = false;
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    await settle();
    expect(traySelect(c)).toBeNull();
    expect(commands('printer_trays_list')).toEqual([]);
  });
});
