import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrinterManagerDialog } from '../PrinterManagerDialog';
import { useEditor, type CutPath } from '../../store/editor';
import { showConfirm } from '../../lib/confirm';
import { listPrinterProfiles, loadPrinterPrefs, newPrinterProfileDraft, savePrinterPrefs, savePrinterProfile, type PrinterProfileDraft } from '../../lib/printerProfiles';
import { saveMachine } from '../../lib/plotterRecords';
import { defaultPlotterOptions } from '../../lib/plotter';
import { listPrintJobs, recordPrintJob, type PrintJobInput } from '../../lib/printJobs';
import type { PrintOptions } from '../../lib/printPage';

/**
 * The Printer manager dialog (the libraries are covered by the
 * printerProfiles / printJobs tests): cards are created, edited, saved and
 * deleted through the confirm host; margin presets and page sizes land in
 * the draft; the queue tab lists the print log and hands a sheet on to the
 * plotter or the Print dialog. showConfirm is scripted — the host itself
 * has its own tests.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/confirm', () => ({ showConfirm: vi.fn(() => Promise.resolve(true)) }));

let host: HTMLDivElement;
let roots: Root[];

async function mount(): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    useEditor.setState({ showPrinterManager: true });
    root.render(<PrinterManagerDialog />);
  });
  return container;
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click target missing');
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Click, then let the handler's promise chain (confirm → act) settle. */
async function clickAsync(el: Element | null | undefined): Promise<void> {
  if (!el) throw new Error('click target missing');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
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

const byText = <T extends HTMLElement = HTMLElement>(scope: ParentNode, selector: string, text: string) =>
  Array.from(scope.querySelectorAll<T>(selector)).find((el) => el.textContent?.trim() === text);
const button = (c: HTMLElement, text: string) => byText<HTMLButtonElement>(c, 'button', text)!;
const footer = (c: HTMLElement, text: string) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('[data-printer-manager-action]')).find((b) => b.textContent?.trim() === text)!;
const input = (c: HTMLElement, label: string) => c.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const select = (c: HTMLElement, label: string) => c.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
/** The checkbox inside the <label> whose text is exactly `text`. */
const labelledCheckbox = (c: HTMLElement, text: string) =>
  Array.from(c.querySelectorAll<HTMLLabelElement>('label')).find((l) => l.textContent?.trim() === text)!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
/** Reopen after an action closed the dialog (its status fetch settles in the act). */
async function reopen(): Promise<void> {
  await act(async () => { useEditor.setState({ showPrint: false, showPrinterManager: true }); });
}
const queueTab = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[role="tab"][data-tab="queue"]')!;

const cut: CutPath = { id: 'c1', points: [[0, 0], [10, 0], [10, 10]], closed: true, kind: 'outline' };

function jobInput(extra: Partial<PrintJobInput> = {}): PrintJobInput {
  return {
    label: 'stickers',
    profileId: '',
    profileName: '',
    printerName: '',
    opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 },
    prep: { bleedMm: 0, cropMarks: false, registrationMarks: true, pageInfo: false, regMarkStyle: 'graphtec-arms' },
    sheet: { w: 260, h: 347 },
    viewBox: { x: 0, y: 0, w: 800, h: 600 },
    scale: 0.2625,
    marks: { style: 'graphtec-arms', armMm: 20, strokeMm: 0.7, rect: { x: 25, y: 25, w: 210, h: 297 } },
    linkInfo: 'SHOP01',
    status: 'submitted',
    cutSnapshot: [cut],
    cutCount: 1,
    ...extra,
  };
}

function savedPrinter(extra: Partial<PrinterProfileDraft> = {}): string {
  return savePrinterProfile({ ...newPrinterProfileDraft({ name: 'Epson SC-F5006' }), systemPrinter: 'EPSON_SCF5006', ...extra }).id;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  vi.mocked(showConfirm).mockReset();
  vi.mocked(showConfirm).mockResolvedValue(true);
  useEditor.setState({ showPrinterManager: false, showPrint: false, showPlotter: false, plotterPrintJobId: null, cutPaths: [] });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
});

describe('PrinterManagerDialog cards', () => {
  it('shows the empty state, then the saved card once one is added', async () => {
    const c = await mount();
    expect(c.textContent).toContain('No printers saved yet.');
    expect(c.textContent).toContain('Select a printer on the left, or add one.');

    click(button(c, 'Add printer'));
    expect(c.textContent).toContain('New printer — not saved yet.');
    const name = input(c, 'Printer name');
    expect(name.value).toBe(''); // no installed queue to pre-fill from on the web
    setValue(name, '  Big Epson  ');
    click(footer(c, 'Save'));

    const profiles = listPrinterProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].name).toBe('Big Epson');
    expect(c.querySelector('[data-printer-card]')!.textContent).toContain('Big Epson');
    expect(c.textContent).not.toContain('New printer — not saved yet.');
    // a saved card is selected, so Duplicate / Delete / Print… are offered
    for (const label of ['Duplicate', 'Delete', 'Print…']) expect(footer(c, label)).toBeDefined();
    expect(footer(c, 'Save').disabled).toBe(true); // nothing left to save
  });

  it('a nameless card is refused and stays unsaved', async () => {
    const c = await mount();
    click(button(c, 'Add printer'));
    click(footer(c, 'Save'));
    expect(listPrinterProfiles()).toEqual([]);
    expect(c.textContent).toContain('New printer — not saved yet.');
  });

  it('margin presets and hand-edited sides flow into the saved card', async () => {
    savedPrinter();
    const c = await mount();
    expect(input(c, 'Left margin (mm)').value).toBe('3');
    click(byText(c, 'button', 'Laser 4.2 mm'));
    for (const side of ['Left', 'Top', 'Right', 'Bottom']) expect(input(c, `${side} margin (mm)`).value).toBe('4.2');
    setValue(input(c, 'Top margin (mm)'), '8');
    expect(byText(c, 'button', 'Laser 4.2 mm')!.getAttribute('aria-pressed')).toBe('false');
    click(footer(c, 'Save'));
    expect(listPrinterProfiles()[0].margins).toEqual({ left: 4.2, top: 8, right: 4.2, bottom: 4.2 });
  });

  it('adds custom page sizes, and offers roll widths only to a roll printer', async () => {
    savedPrinter();
    const c = await mount();
    setValue(input(c, 'New page size name'), 'A3+');
    setValue(input(c, 'New page width (mm)'), '329');
    setValue(input(c, 'New page height (mm)'), '483');
    click(button(c, 'Add'));
    expect(c.querySelector('[data-paper-size]')!.textContent).toContain('329 × 483 mm');

    expect(c.querySelector('[aria-label="Common roll widths"]')).toBeNull();
    const media = c.querySelectorAll('[aria-label="Media"] button');
    click(media[1]); // Roll
    const rolls = c.querySelector('[aria-label="Common roll widths"]')!;
    click(byText(rolls, 'button', '610'));
    expect(Array.from(c.querySelectorAll('[data-paper-size]')).map((li) => li.textContent)).toEqual([
      expect.stringContaining('329 × 483 mm'), expect.stringContaining('610 mm roll'),
    ]);
    // a width already on the list cannot be added twice
    expect(byText<HTMLButtonElement>(rolls, 'button', '610')!.disabled).toBe(true);
    click(footer(c, 'Save'));
    expect(listPrinterProfiles()[0]).toMatchObject({ media: 'roll' });
    expect(listPrinterProfiles()[0].paperSizes.map((s) => [s.name, s.w, s.h])).toEqual([['A3+', 329, 483], ['610 mm roll', 610, 1000]]);
  });

  it('links a saved cutter and captures the current Print dialog settings as the default', async () => {
    const machine = saveMachine({
      name: 'CE7000', profileId: 'graphtec-ce', format: 'hpgl', opts: defaultPlotterOptions,
      materialId: 'printable-vinyl', baud: 19200, flowControl: 'software', portPath: 'COM4', notes: '',
    });
    const a3: PrintOptions = { pageSize: 'A3', orientation: 'landscape', fit: 'fill', marginMm: 5 };
    savePrinterPrefs({ opts: a3, prep: { bleedMm: 1, cropMarks: true, registrationMarks: false, pageInfo: true } });
    savedPrinter();
    const c = await mount();
    const cutter = select(c, 'Cutter for printed sheets');
    expect(Array.from(cutter.options).map((o) => o.textContent)).toEqual(['None — pick in the plotter dialog', 'CE7000']);
    setValue(cutter, machine.id, 'change');
    click(labelledCheckbox(c, 'Print then cut on by default'));
    setValue(select(c, 'Registration mark style'), 'roland', 'change');

    expect(c.textContent).toContain('Default page: A4 · Fit to page');
    click(button(c, 'Use the current Print dialog settings as this printer’s default'));
    expect(c.textContent).toContain('Default page: A3 · Fill page');
    click(footer(c, 'Save'));
    const [p] = listPrinterProfiles();
    expect(p.cutterMachineId).toBe(machine.id);
    expect(p.printThenCut).toBe(true);
    expect(p.regMarkStyle).toBe('roland');
    // the captured prep comes back sanitised, exactly as the dialog would load it
    expect(p.defaults).toEqual({ opts: a3, prep: loadPrinterPrefs().prep });
    expect(p.defaults.prep).toMatchObject({ bleedMm: 1, cropMarks: true, registrationMarks: false, pageInfo: true });
  });

  it('duplicates, and deletes only once the confirm host agrees', async () => {
    savedPrinter();
    const c = await mount();
    click(footer(c, 'Duplicate'));
    expect(listPrinterProfiles().map((p) => p.name)).toEqual(['Epson SC-F5006', 'Epson SC-F5006 (2)']);
    expect(c.querySelector('[data-printer-card][aria-current="true"]')!.textContent).toContain('(2)');

    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    await clickAsync(footer(c, 'Delete'));
    expect(listPrinterProfiles()).toHaveLength(2);

    await clickAsync(footer(c, 'Delete'));
    expect(showConfirm).toHaveBeenLastCalledWith(expect.objectContaining({ danger: true, confirmLabel: 'Delete' }));
    expect(listPrinterProfiles().map((p) => p.name)).toEqual(['Epson SC-F5006']);
  });

  it('a deletion takes the card off the default printer', async () => {
    const id = savedPrinter();
    savePrinterProfile({ ...newPrinterProfileDraft({ name: 'Other' }) });
    const c = await mount();
    click(footer(c, 'Print…')); // makes it the default…
    expect(loadPrinterPrefs().profileId).toBe(id);
    await reopen();
    await clickAsync(footer(c, 'Delete'));
    expect(listPrinterProfiles().map((p) => p.name)).toEqual(['Other']);
    expect(loadPrinterPrefs().profileId).toBe('');
  });
});

describe('PrinterManagerDialog queue', () => {
  it('lists the print log, newest first, with each sheet’s cut state, and hands one to the plotter', async () => {
    const pending = recordPrintJob(jobInput({ label: 'to cut' }));
    recordPrintJob(jobInput({ label: 'print only', cutCount: 0, cutSnapshot: undefined, marks: undefined }));
    const c = await mount();
    click(queueTab(c));
    const rows = Array.from(c.querySelectorAll('[data-print-job]'));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('print only');
    expect(rows[0].getAttribute('data-cut')).toBe('skipped');
    expect(rows[0].textContent).toContain('Print only');
    expect(rows[1].textContent).toContain('to cut');
    expect(rows[1].textContent).toContain('A4 210×297mm');
    expect(rows[1].textContent).toContain('Submitted');
    expect(rows[1].textContent).toContain('To cut');
    expect(c.textContent).toContain('2 jobs · 1 waiting for the plotter');

    click(byText(rows[1], 'button', 'Send to plotter'));
    expect(useEditor.getState()).toMatchObject({ plotterPrintJobId: pending.id, showPlotter: true, showPrinterManager: false });
  });

  it('skips a cut, removes a job, and reopens one in the Print dialog with its settings', async () => {
    recordPrintJob(jobInput({ profileId: 'printer-x', profileName: 'Roland', opts: { pageSize: 'A3', orientation: 'landscape', fit: 'fill', marginMm: 0 } }));
    const c = await mount();
    click(queueTab(c));
    const row = () => c.querySelector('[data-print-job]')!;

    click(byText(row(), 'button', 'Skip cut'));
    expect(listPrintJobs()[0].cut).toBe('skipped');
    expect(row().getAttribute('data-cut')).toBe('skipped');
    expect(byText(row(), 'button', 'Send to plotter')).toBeUndefined();

    click(byText(row(), 'button', 'Print again'));
    expect(useEditor.getState()).toMatchObject({ showPrint: true, showPrinterManager: false });
    const prefs = loadPrinterPrefs();
    expect(prefs.profileId).toBe('printer-x');
    expect(prefs.opts).toEqual({ pageSize: 'A3', orientation: 'landscape', fit: 'fill', marginMm: 0 });
    expect(prefs.printThenCut).toBe(true);

    await reopen();
    click(queueTab(c));
    click(row().querySelector('button[aria-label="Remove job"]'));
    expect(listPrintJobs()).toEqual([]);
    expect(c.textContent).toContain('No print jobs logged yet.');
  });

  it('clears the whole log once confirmed', async () => {
    recordPrintJob(jobInput());
    const c = await mount();
    click(queueTab(c));
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    await clickAsync(button(c, 'Clear log'));
    expect(listPrintJobs()).toHaveLength(1);
    await clickAsync(button(c, 'Clear log'));
    expect(listPrintJobs()).toEqual([]);
    expect(button(c, 'Clear log').disabled).toBe(true);
  });

  it('Print… on a card opens the Print dialog with that printer, saving edits first', async () => {
    const id = savedPrinter();
    const c = await mount();
    click(footer(c, 'Print…'));
    expect(loadPrinterPrefs().profileId).toBe(id);
    expect(useEditor.getState()).toMatchObject({ showPrint: true, showPrinterManager: false });

    await reopen();
    setValue(input(c, 'Printer name'), 'Renamed');
    click(footer(c, 'Print…'));
    expect(listPrinterProfiles()[0].name).toBe('Renamed');
    expect(useEditor.getState().showPrint).toBe(true);
  });

  it('arrow keys move between the two sections', async () => {
    const c = await mount();
    const printers = c.querySelector<HTMLButtonElement>('[role="tab"][data-tab="printers"]')!;
    expect(printers.getAttribute('aria-selected')).toBe('true');
    act(() => {
      printers.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(queueTab(c).getAttribute('aria-selected')).toBe('true');
    expect(c.textContent).toContain('No print jobs logged yet.');
  });
});
