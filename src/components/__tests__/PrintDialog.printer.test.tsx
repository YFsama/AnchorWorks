import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrintDialog } from '../PrintDialog';
import { useEditor, type CutPath } from '../../store/editor';
import { toast } from '../../lib/toast';
import {
  loadPrinterPrefs, newPaperSizePreset, newPrinterProfileDraft, savePrinterProfile, savePrinterPrefs,
  type PrinterProfileDraft,
} from '../../lib/printerProfiles';
import { listPrintJobs } from '../../lib/printJobs';
import type { PrintOptions } from '../../lib/printPage';
import type { PrintPrep } from '../../lib/printPrep';
import { printLayout, type PrintPlacement } from '../../lib/printLayout';

/**
 * Printer management in the Print dialog (the libraries are covered in
 * src/lib/__tests__/printerProfiles|printJobs|printCutHandoff.test.ts):
 *
 *  - the printer picker lists the saved cards; picking one applies its
 *    defaults (page, orientation, prep), adds its page sizes to the picker
 *    and shows the hardware-margin warning when the content sits closer to
 *    the sheet edge than the printer can print;
 *  - a profile-defined page carries its size into the options and the
 *    settings round-trip through localStorage on close;
 *  - Print then cut switches the registration marks and scale check on,
 *    reports the ARMS edge rule and fixes it with one click, and switches
 *    itself off when the marks go;
 *  - Print logs the job with the sheet's marks and cut paths and offers
 *    the plotter hand-off for a sheet that still owes a cut;
 *  - Manage… hands over to the Printer manager with the settings saved.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const io = vi.hoisted(() => ({ printCanvas: vi.fn<(opts: PrintOptions, prep?: PrintPrep) => PrintPlacement | null>() }));

vi.mock('../../lib/printer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/printer')>();
  return { ...actual, printCanvas: io.printCanvas };
});

let host: HTMLDivElement;
let roots: Root[];

async function mountDialog(openPrep = false): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    useEditor.setState({ showPrint: true, openPrintPrep: openPrep });
    root.render(<PrintDialog />);
  });
  return container;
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
const pageSizeOptions = (c: HTMLElement) => Array.from(c.querySelectorAll('[role="option"]'));
const checkbox = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find((cb) => cb.closest('label')?.textContent?.trim() === label)!;
const footerButton = (c: HTMLElement, name: string) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('[data-print-output-action]')).find((b) => b.textContent?.trim() === name)!;
const summaryText = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('span')).find((s) => s.textContent?.includes('Ready to print'))?.parentElement?.textContent ?? '';

const rect = (id: string): CutPath => ({ id, points: [[10, 10], [60, 10], [60, 40], [10, 40], [10, 10]], closed: true, kind: 'outline' });

/** The transport stands in for the real print and reports the placement the
 *  real layout computes for whatever it is handed — exactly what printCanvas
 *  does — so the job log under test is built from true numbers. */
function place(opts: PrintOptions, prep?: PrintPrep): PrintPlacement {
  const viewBox = { x: 0, y: 0, w: 800, h: 600 };
  return { viewBox, layout: printLayout(viewBox.w, viewBox.h, opts, prep)! };
}

function stickerPrinter(extra: Partial<PrinterProfileDraft> = {}): PrinterProfileDraft {
  const roll = newPaperSizePreset('Roll 610', 610, 1000);
  return {
    ...newPrinterProfileDraft({ name: 'Roland BN-20', systemPrinter: 'Roland BN-20' }),
    margins: { left: 15, top: 15, right: 15, bottom: 15 },
    paperSizes: [roll],
    defaults: { opts: { pageSize: 'A3', orientation: 'landscape', fit: 'fill', marginMm: 5 }, prep: { ...newPrinterProfileDraft().defaults.prep, cropMarks: true } },
    ...extra,
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  io.printCanvas.mockReset();
  io.printCanvas.mockImplementation((opts, prep) => place(opts, prep));
  useEditor.setState({ cutPaths: [], showPrint: false, openPrintPrep: false, showPlotter: false, showPrinterManager: false, plotterPrintJobId: null });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
});

describe('PrintDialog printer picker', () => {
  it('offers only the system dialog until a printer is saved', async () => {
    const c = await mountDialog();
    const options = Array.from(printerSelect(c).options).map((o) => o.textContent);
    expect(options).toEqual(['System print dialog']);
    expect(c.querySelector('[data-print-hardware-warning]')).toBeNull();
    expect(pageSizeOptions(c)).toHaveLength(4);
  });

  it('applies a card: its defaults, its page sizes and its hardware-margin warning', async () => {
    savePrinterProfile(stickerPrinter());
    const c = await mountDialog();
    const select = printerSelect(c);
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(['System print dialog', 'Roland BN-20']);

    setValue(select, select.options[1].value, 'change');

    // defaults: A3 landscape, fill, 5 mm margin, crop marks
    const sizes = pageSizeOptions(c);
    expect(sizes).toHaveLength(5); // four built-ins + Roll 610
    expect(sizes.find((o) => o.textContent?.startsWith('A3'))?.getAttribute('aria-selected')).toBe('true');
    expect(sizes.find((o) => o.textContent?.startsWith('Roll 610'))?.getAttribute('data-page-size-custom')).toBe('true');
    expect(c.querySelector('[aria-label="Orientation"] button[data-value="landscape"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(c.querySelector('[aria-label="Scaling"] button[data-value="fill"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(summaryText(c)).toContain('A3 420×297mm · Landscape · Fill page · Margin 5mm · Crop marks · Roland BN-20');
    // the queue name is shown as the printer's status line
    expect(c.textContent).toContain('Roland BN-20');
    // crop marks keep the content 12 mm from the sheet edge — inside this
    // printer's 15 mm unprintable band
    const warning = c.querySelector('[data-print-hardware-warning]')!;
    expect(warning.textContent).toBe('Content sits 12 mm from the sheet edge; this printer cannot print within 15 mm of it.');
    // … and the preview is told about the band
    expect(c.querySelector('[data-print-preview-unprintable]')).not.toBeNull();
  });

  it('a profile page carries its size into the options, the summary and the saved settings', async () => {
    savePrinterProfile(stickerPrinter());
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    click(pageSizeOptions(c).find((o) => o.textContent?.startsWith('Roll 610'))!);
    expect(summaryText(c)).toContain('Roll 610 1000×610mm · Landscape');
    // close → the settings round-trip
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(useEditor.getState().showPrint).toBe(false);
    const saved = loadPrinterPrefs();
    expect(saved.profileId).not.toBe('');
    expect(saved.opts.pageSize).toMatch(/^paper-/);
    expect(saved.opts).toMatchObject({ pageMm: [610, 1000], orientation: 'landscape' });
  });

  it('back to the system dialog keeps the settings as they are', async () => {
    savePrinterProfile(stickerPrinter());
    const c = await mountDialog();
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    setValue(select, '', 'change');
    expect(summaryText(c)).toContain('A3 420×297mm');
    expect(c.querySelector('[data-print-hardware-warning]')).toBeNull();
  });

  it('Manage… closes this dialog with its settings saved and opens the Printer manager', async () => {
    const c = await mountDialog();
    click(c.querySelector<HTMLButtonElement>('button[aria-label="Manage printers…"]')!);
    const store = useEditor.getState();
    expect(store.showPrint).toBe(false);
    expect(store.showPrinterManager).toBe(true);
    expect(loadPrinterPrefs().profileId).toBe('');
  });
});

describe('PrintDialog print then cut', () => {
  it('switches the registration marks and the scale check on with a vendor style', async () => {
    const c = await mountDialog(true);
    const toggle = checkbox(c, 'Print then cut');
    expect(toggle.checked).toBe(false);
    click(toggle);
    expect(toggle.checked).toBe(true);
    expect(checkbox(c, 'Registration marks').checked).toBe(true);
    expect(checkbox(c, 'Scale check').checked).toBe(true);
    expect(c.querySelector('[aria-label="Registration mark style"] button[data-value="graphtec-arms"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(summaryText(c)).toContain('· Print then cut');
  });

  it('reports the ARMS edge rule and fixes it with one click', async () => {
    const c = await mountDialog(true);
    click(checkbox(c, 'Print then cut'));
    const problem = c.querySelector<HTMLElement>('[data-arms-problem]')!;
    expect(problem.getAttribute('data-arms-problem')).toBe('ARMS marks are too close to the sheet edge');
    expect(problem.textContent).toContain('Set 50 mm mark margin');
    click(problem.querySelector('button')!);
    expect(c.querySelector('[data-arms-problem]')).toBeNull();
    // the sheet grew by the new margin: 210 + 2 × 50
    expect(summaryText(c)).toContain('A4 210×297mm');
  });

  it('the picked printer’s mark style is used when none is set', async () => {
    savePrinterProfile(stickerPrinter({ regMarkStyle: 'roland' }));
    const c = await mountDialog(true);
    const select = printerSelect(c);
    setValue(select, select.options[1].value, 'change');
    click(checkbox(c, 'Print then cut'));
    expect(c.querySelector('[aria-label="Registration mark style"] button[data-value="roland"]')!.getAttribute('aria-pressed')).toBe('true');
    // Roland marks are not ARMS-read: no ARMS rule to report
    expect(c.querySelector('[data-arms-problem]')).toBeNull();
  });

  it('switches itself off when the registration marks go, and says when there is nothing to cut', async () => {
    const c = await mountDialog(true);
    click(checkbox(c, 'Print then cut'));
    expect(c.textContent).toContain('No cut paths on the canvas — add a Cut Contour first.');
    click(checkbox(c, 'Registration marks'));
    expect(checkbox(c, 'Registration marks').checked).toBe(false);
    expect(checkbox(c, 'Print then cut').checked).toBe(false);
  });

  it('counts the canvas cut paths queued with the sheet, regmarks aside', async () => {
    act(() => { useEditor.setState({ cutPaths: [rect('a'), { ...rect('m'), kind: 'regmark' }] }); });
    const c = await mountDialog(true);
    click(checkbox(c, 'Print then cut'));
    expect(c.textContent).toContain('1 cut paths queued with this sheet');
  });
});

describe('PrintDialog job log', () => {
  it('logs the print with the sheet’s marks and cut paths, then offers the plotter', async () => {
    const show = vi.spyOn(toast, 'show').mockReturnValue('toast'); // the id show() returns
    act(() => { useEditor.setState({ cutPaths: [rect('a'), { ...rect('m'), kind: 'regmark' }] }); });
    const c = await mountDialog(true);
    click(checkbox(c, 'Print then cut'));
    click(footerButton(c, 'Print'));

    expect(io.printCanvas).toHaveBeenCalledTimes(1);
    const [job] = listPrintJobs();
    expect(job).toMatchObject({ status: 'submitted', cut: 'pending', cutCount: 1, printerName: '' });
    expect(job.cutSnapshot?.map((p) => p.id)).toEqual(['a']); // the regmark never prints, so it never cuts
    // the trim box, grown sheet included: the scale-check block that rides
    // along with print-then-cut pushes the mark margin to 25 mm
    expect(job.marks).toEqual({ style: 'graphtec-arms', armMm: 20, strokeMm: 0.7, rect: { x: 25, y: 25, w: 210, h: 297 } });
    expect(job.sheet).toEqual({ w: 260, h: 347 });
    expect(job.scale).toBeCloseTo(210 / 800);
    expect(job.jobCode).toMatch(/^A[0-9A-Z]+$/);
    expect(useEditor.getState().showPrint).toBe(false);
    expect(loadPrinterPrefs().printThenCut).toBe(true);

    expect(show).toHaveBeenCalledTimes(1);
    const toastArg = show.mock.calls[0][0];
    expect(toastArg.title).toBe('Print job submitted');
    expect(toastArg.action?.label).toBe('Send to plotter');
    toastArg.action!.onClick();
    expect(useEditor.getState()).toMatchObject({ plotterPrintJobId: job.id, showPlotter: true });
  });

  it('a print-only sheet is logged as cut-skipped and offers nothing', async () => {
    const show = vi.spyOn(toast, 'show').mockReturnValue('toast');
    const c = await mountDialog();
    click(footerButton(c, 'Print'));
    expect(listPrintJobs()).toHaveLength(1);
    expect(listPrintJobs()[0]).toMatchObject({ cut: 'skipped', cutCount: 0 });
    expect(listPrintJobs()[0].marks).toBeUndefined();
    expect(show).not.toHaveBeenCalled();
  });

  it('stays open and logs nothing when the print pipeline throws', async () => {
    const error = vi.spyOn(toast, 'error').mockReturnValue('toast');
    io.printCanvas.mockImplementation(() => { throw new Error('no transport'); });
    const c = await mountDialog();
    click(footerButton(c, 'Print'));
    expect(error).toHaveBeenCalledWith('no transport', { title: 'Print failed' });
    expect(listPrintJobs()).toEqual([]);
    expect(useEditor.getState().showPrint).toBe(true);
  });

  it('reopens on the settings it closed with', async () => {
    const c1 = await mountDialog();
    click(c1.querySelector('[aria-label="Orientation"] button[data-value="landscape"]')!);
    click(footerButton(c1, 'Cancel'));
    const c2 = await mountDialog();
    expect(c2.querySelector('[aria-label="Orientation"] button[data-value="landscape"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('restores a profile page only while its size came along', async () => {
    savePrinterPrefs({ opts: { pageSize: 'paper-gone', orientation: 'portrait', fit: 'fit', marginMm: 5 } });
    const c = await mountDialog();
    expect(pageSizeOptions(c)).toHaveLength(4);
    expect(pageSizeOptions(c)[0].getAttribute('aria-selected')).toBe('true');
  });
});
