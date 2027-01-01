import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlotterDialog } from '../PlotterDialog';
import { useEditor, type CutPath } from '../../store/editor';
import { toast } from '../../lib/toast';
import { getSharedPlotterLink } from '../../lib/plotterLink';
import { listPrintJobs, recordPrintJob, type PrintJobInput } from '../../lib/printJobs';

/**
 * Print → cut hand-off in the plotter dialog (the geometry is covered by
 * src/lib/__tests__/printCutHandoff.test.ts and the log by printJobs):
 *
 *  - a sheet the Print dialog / print queue asked for by id is loaded on
 *    mount — its cut paths stand in for the canvas's, the machine is lined
 *    up on the marks (bottom-left origin one mark-rectangle up, ARMS block
 *    with the printed rectangle) and the one-shot request is let go;
 *  - with nothing requested, the next printed sheet owing a cut is offered
 *    and adopting it does the same; detaching goes back to the canvas paths;
 *  - a job sent with a sheet loaded takes that sheet off the to-cut queue.
 *
 * Mounting follows the dialogMigrate conventions: real component on a fresh
 * root, store state driven through useEditor.setState. The serial link is
 * the real singleton with its send stubbed — status 'connected' is the
 * dialog's own precondition for streaming, nothing else is faked.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let roots: Root[];

async function mountDialog(): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    useEditor.setState({ showPlotter: true });
    root.render(<PlotterDialog />);
  });
  return container;
}

function openPlotterTab(c: HTMLElement, id: 'home' | 'machine' | 'cut' | 'output'): void {
  const btn = c.querySelector<HTMLButtonElement>(`#plotter-tab-${id}`)!;
  if (btn.getAttribute('aria-selected') !== 'true') click(btn);
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click target missing');
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

const byText = (scope: ParentNode, selector: string, text: string) =>
  Array.from(scope.querySelectorAll<HTMLElement>(selector)).find((el) => el.textContent?.trim() === text);
const summaryText = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('span')).find((s) => s.textContent?.includes('Ready to output'))?.parentElement?.textContent ?? '';
const inputByAriaLabel = (c: HTMLElement, label: string) => c.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const dialectButton = (c: HTMLElement, value: string) =>
  c.querySelector<HTMLButtonElement>(`div[aria-label="Cutter dialect"] button[data-value="${value}"]`)!;
const armsCheckbox = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find((cb) => cb.closest('label')?.textContent?.includes('ARMS registration'))!;
/** The Machine tab's material-length field — since 0.22 the page height is
 *  the material length, and it follows the document until told otherwise; a
 *  loaded sheet tells it. */
const paperHeightInput = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[aria-label="Material length"]')!;
const placementButton = (c: HTMLElement, mode: 'job' | 'page') =>
  c.querySelector<HTMLButtonElement>(`[data-testid="plotter-home-placement-${mode}"]`)!;
const originButton = (c: HTMLElement, value: 'top-left' | 'bottom-left') =>
  c.querySelector<HTMLButtonElement>(`div[aria-label="Origin"] button[data-value="${value}"]`)!;
const loadedCard = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-print-sheet="loaded"]');
const pendingCard = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-print-sheet="pending"]');

/** A 100 × 60 mm rectangle on the canvas — one path, to tell from a sheet's two. */
function canvasRect(): CutPath {
  return { id: 'canvas-rect', points: [[10, 10], [110, 10], [110, 70], [10, 70], [10, 10]], closed: true, kind: 'outline' };
}

/** A logged A4 print-then-cut sheet: Graphtec marks on a 210 × 297 mm
 *  rectangle (the trim box), the sheet grown to 260 × 347 for the 25 mm
 *  margin the marks and scale check need, two cut paths in the snapshot. */
function jobInput(extra: Partial<PrintJobInput> = {}): PrintJobInput {
  return {
    label: 'stickers',
    profileId: '',
    profileName: '',
    printerName: '',
    opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 },
    prep: { bleedMm: 0, cropMarks: false, registrationMarks: true, pageInfo: false, regMarkStyle: 'graphtec-arms', scaleCheck: true },
    sheet: { w: 260, h: 347 },
    viewBox: { x: 0, y: 0, w: 800, h: 600 },
    scale: 0.2625,
    marks: { style: 'graphtec-arms', armMm: 20, strokeMm: 0.7, rect: { x: 25, y: 25, w: 210, h: 297 } },
    linkInfo: '',
    status: 'submitted',
    cutSnapshot: [
      { id: 'a', points: [[20, 20], [60, 20], [60, 50]], closed: true, kind: 'outline' },
      { id: 'b', points: [[100, 100], [140, 100], [140, 130], [100, 130]], closed: true, kind: 'kiss' },
    ],
    cutCount: 2,
    ...extra,
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  Object.defineProperty(navigator, 'serial', { value: {}, configurable: true });
  useEditor.setState({ cutPaths: [], showPlotter: false, plotterPrintJobId: null });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
  const link = getSharedPlotterLink();
  link.status = 'idle';
  delete (navigator as { serial?: unknown }).serial;
  vi.restoreAllMocks();
});

describe('PlotterDialog printed sheet', () => {
  it('loads the sheet asked for by id, lines the machine up on its marks and lets go of the request', async () => {
    const job = recordPrintJob(jobInput());
    useEditor.setState({ plotterPrintJobId: job.id, cutPaths: [canvasRect()] });
    const info = vi.spyOn(toast, 'info');
    const c = await mountDialog();
    expect(useEditor.getState().plotterPrintJobId).toBeNull();

    openPlotterTab(c, 'output');
    const card = loadedCard(c)!;
    expect(card.textContent).toContain('Cutting the printed sheet “stickers”');
    expect(card.textContent).toContain('2 paths lined up on a 210 × 297 mm mark rectangle');
    expect(card.textContent).toContain('ARMS 4-mark');
    expect(c.textContent).toContain('2 cut paths'); // the sheet's, not the canvas's one rectangle
    expect(pendingCard(c)).toBeNull();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('ARMS is armed'), expect.objectContaining({ title: 'Print then cut' }));

    // Machine: bottom-left origin one mark-rectangle up — (0, 0) is the lower-left mark.
    openPlotterTab(c, 'machine');
    expect(paperHeightInput(c).value).toBe('297');
    expect(originButton(c, 'bottom-left').getAttribute('aria-pressed')).toBe('true');
    // The sheet's paths cut where they were printed: page position, never at
    // the blade (0.22 put the job at the blade by default).
    openPlotterTab(c, 'home');
    expect(placementButton(c, 'page').getAttribute('aria-checked')).toBe('true');
    openPlotterTab(c, 'machine');
    // The dialect is never switched for the operator; under Graphtec the
    // ARMS block carries the printed rectangle.
    expect(dialectButton(c, 'graphtec-fc').getAttribute('aria-pressed')).toBe('false');
    click(dialectButton(c, 'graphtec-fc'));
    openPlotterTab(c, 'cut');
    expect(armsCheckbox(c).checked).toBe(true);
    expect(inputByAriaLabel(c, 'ARMS arm length (mm)').value).toBe('20');
    expect(inputByAriaLabel(c, 'ARMS rectangle width (mm)').value).toBe('210');
    expect(inputByAriaLabel(c, 'ARMS rectangle height (mm)').value).toBe('297');
    expect(summaryText(c)).toContain('ARMS 4-mark');

    // Letting go of the sheet gives the operator their own placement and
    // document-following length back — the next ordinary job is at the blade again.
    openPlotterTab(c, 'output');
    click(byText(loadedCard(c)!, 'button', 'Use canvas cut paths instead'));
    openPlotterTab(c, 'home');
    expect(placementButton(c, 'job').getAttribute('aria-checked')).toBe('true');
  });

  it('a sheet the log no longer has is refused with a notice and the canvas paths stay', async () => {
    useEditor.setState({ plotterPrintJobId: 'print-gone', cutPaths: [canvasRect()] });
    const warn = vi.spyOn(toast, 'warn');
    const c = await mountDialog();
    expect(warn).toHaveBeenCalledWith('That printed sheet is no longer in the print log.', expect.objectContaining({ title: 'Print then cut' }));
    expect(useEditor.getState().plotterPrintJobId).toBeNull();
    openPlotterTab(c, 'output');
    expect(loadedCard(c)).toBeNull();
    expect(c.textContent).toContain('1 cut paths');
    openPlotterTab(c, 'machine');
    expect(paperHeightInput(c).value).not.toBe('297');
  });

  it('offers the next sheet waiting for a cut, and adopting it swaps in that sheet’s paths', async () => {
    recordPrintJob(jobInput({ label: 'first sheet' }));
    recordPrintJob(jobInput({ label: 'second sheet' }));
    useEditor.setState({ cutPaths: [canvasRect()] });
    const c = await mountDialog();
    expect(loadedCard(c)).toBeNull();
    openPlotterTab(c, 'output');
    expect(c.textContent).toContain('1 cut paths');

    const offer = pendingCard(c)!;
    expect(offer.textContent).toContain('A printed sheet is waiting to be cut');
    expect(offer.textContent).toContain('second sheet · 1 more in Printer Manager');
    click(byText(offer, 'button', 'Cut this sheet'));

    const card = loadedCard(c)!;
    expect(card.textContent).toContain('Cutting the printed sheet “second sheet”');
    expect(c.textContent).toContain('2 cut paths');
    expect(pendingCard(c)).toBeNull();
    openPlotterTab(c, 'machine');
    expect(paperHeightInput(c).value).toBe('297');
    expect(originButton(c, 'bottom-left').getAttribute('aria-pressed')).toBe('true');

    openPlotterTab(c, 'output');
    // (the pane remounted — re-query the card)
    click(byText(loadedCard(c)!, 'button', 'Use canvas cut paths instead'));
    expect(loadedCard(c)).toBeNull();
    expect(pendingCard(c)).not.toBeNull(); // still owing a cut
    expect(c.textContent).toContain('1 cut paths');
  });

  it('sending the job takes the loaded sheet off the to-cut queue', async () => {
    const job = recordPrintJob(jobInput());
    useEditor.setState({ plotterPrintJobId: job.id, cutPaths: [canvasRect()] });
    const link = getSharedPlotterLink();
    link.status = 'connected';
    const send = vi.spyOn(link, 'send').mockResolvedValue(undefined);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false); // a lint error would stop the send here
    const c = await mountDialog();
    openPlotterTab(c, 'machine');
    click(dialectButton(c, 'graphtec-fc'));

    const sendButton = c.querySelector<HTMLButtonElement>('button[data-value="send-usb"]')!;
    expect(sendButton.disabled).toBe(false);
    await act(async () => {
      sendButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    const payload = String(send.mock.calls[0][0]);
    expect(payload).toContain('TB'); // the ARMS block, lined up on the printed marks
    expect(listPrintJobs()).toMatchObject([{ id: job.id, cut: 'sent' }]);
    expect(listPrintJobs()[0].cutSentAt).toBeGreaterThan(0);
    openPlotterTab(c, 'output');
    expect(loadedCard(c)).not.toBeNull(); // still the loaded sheet…
    expect(pendingCard(c)).toBeNull(); // …but no longer waiting
  });
});
