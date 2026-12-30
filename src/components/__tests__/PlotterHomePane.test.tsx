import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlotterDialog } from '../PlotterDialog';
import { CutPreviewBadge } from '../CutPathLayer';
import { useEditor, type CutPath } from '../../store/editor';
import { isCanvasPreviewWanted, setCanvasPreviewWanted } from '../../lib/cutPreview';
import { getSharedPlotterLink } from '../../lib/plotterLink';
import { resetConnectSession } from '../../lib/plotterConnectSession';
import { forgetJob } from '../../lib/plotterLastJob';
import { plotterJobMonitor } from '../../lib/plotterJobMonitor';
import { toast } from '../../lib/toast';

/**
 * The Cut tab — the main line of the Send-to-Plotter dialog since 0.21:
 * see where it will cut, pick the few settings an ordinary job needs, start.
 * Each control here writes the same PlotterOptions the advanced tabs edit,
 * and the placement picture is drawn from the generator's own mapping, so
 * what it shows is what the blade does.
 */

vi.mock('../../lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/toast')>();
  return { ...actual, toast: { ...actual.toast, success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let roots: Root[];
/** The fake Web Serial port of the current test (see installSerial). */
let fakePort: ReturnType<typeof makeFakePort> | null = null;

function mount(node: React.ReactNode): HTMLDivElement {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => { root.render(node); });
  return container;
}

function mountDialog(): HTMLDivElement {
  useEditor.setState({ showPlotter: true });
  return mount(<PlotterDialog />);
}

function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Click and let the async handler run for `ms` of real time inside one act. */
async function clickAsync(el: Element, ms = 20): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  });
}

const setValue = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

/** A 100 × 60 mm closed rectangle cut path (CutPath coords are mm). */
function rectPath(id: string): CutPath {
  return { id, points: [[10, 10], [110, 10], [110, 70], [10, 70], [10, 10]], closed: true, kind: 'outline' };
}

function makeFakePort() {
  const written: number[] = [];
  const readable = new ReadableStream<Uint8Array>();
  const writable = new WritableStream<Uint8Array>({ write(chunk) { written.push(...chunk); } });
  return {
    open: vi.fn(async (_o: unknown) => {}),
    close: vi.fn(async () => {}),
    readable,
    writable,
    written,
    text: () => new TextDecoder().decode(new Uint8Array(written)),
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  useEditor.setState({ cutPaths: [], showPlotter: false, showCutContour: false, canvasCutPreview: null });
  setCanvasPreviewWanted(false);
  resetConnectSession();
  forgetJob();
  plotterJobMonitor.dismiss();
  getSharedPlotterLink().status = 'idle';
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warn).mockClear();
  vi.mocked(toast.info).mockClear();
});

afterEach(async () => {
  await act(async () => {
    await getSharedPlotterLink().close();
    for (const root of roots) root.unmount();
  });
  host.remove();
  delete (window.navigator as { serial?: unknown }).serial;
  useEditor.setState({ canvasCutPreview: null, showCutContour: false });
  setCanvasPreviewWanted(false);
});

const placement = (c: HTMLElement) => c.querySelector<SVGElement>('[data-testid="plotter-placement"]')!;

describe('PlotterDialog — the Cut tab', () => {
  it('nothing to cut yet is no dead end: the empty state opens the Cut Contour dialog in this one’s place', () => {
    installSerial();
    useEditor.setState({ cutPaths: [] });
    const c = mountDialog();
    expect(c.querySelector('[data-testid="plotter-home-empty"]')).not.toBeNull();
    expect((c.querySelector('[data-testid="plotter-start-cut"]') as HTMLButtonElement).disabled).toBe(true);

    click(c.querySelector('[data-testid="plotter-home-contour"]')!);

    expect(useEditor.getState().showPlotter).toBe(false);
    expect(useEditor.getState().showCutContour).toBe(true);
  });

  it('with nothing to cut Start is off (never a dead click) — and the test cut does not need a design', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [] });
    const c = mountDialog();
    const start = c.querySelector('[data-testid="plotter-start-cut"]') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    await clickAsync(start);
    expect(toast.info).not.toHaveBeenCalled();
    expect(getSharedPlotterLink().status).toBe('idle');
    // Checking the blade on scrap needs no artwork at all — it connects by itself.
    await clickAsync(c.querySelector('[data-testid="plotter-home-test-cut"]')!, 1400);
    expect(getSharedPlotterLink().status).toBe('connected');
    expect(fakePort!.text()).toMatch(/PD/);
  });

  it('the placement picture follows the start-point choice: job at the blade by default, or at its page position', () => {
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(placement(c).getAttribute('data-placement-mode')).toBe('job');
    expect(c.querySelector('[data-testid="plotter-home-placement-job"]')!.getAttribute('aria-checked')).toBe('true');
    // The default says what to do with the machine.
    expect(c.querySelector('[data-testid="plotter-placement-hint"]')!.textContent).toContain('press Origin / Set on the machine’s panel');
    expect(c.querySelector('[data-testid="plotter-placement-note"]')!.textContent).toContain('bottom-left corner starts here');

    click(c.querySelector('[data-testid="plotter-home-placement-page"]')!);

    expect(placement(c).getAttribute('data-placement-mode')).toBe('page');
    expect(c.querySelector('[data-testid="plotter-home-placement-page"]')!.getAttribute('aria-checked')).toBe('true');
    expect(c.querySelector('[data-testid="plotter-placement-hint"]')).toBeNull();
    expect(c.querySelector('[data-testid="plotter-placement-note"]')!.textContent).toContain('bottom-left corner is here');
  });

  it('copies: a row of faint copies to the right, and the job ships with every one of them', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(placement(c).querySelectorAll('polyline[stroke-dasharray="3 3"]')).toHaveLength(0);
    expect(placement(c).querySelector('[data-testid="plotter-placement-size"]')!.textContent).toBe('100 × 60 mm');

    setValue(c.querySelector<HTMLInputElement>('[data-testid="plotter-home-copies"]')!, '3');

    expect(placement(c).querySelectorAll('polyline[stroke-dasharray="3 3"]')).toHaveLength(2); // copies 2 and 3
    expect(placement(c).querySelector('[data-testid="plotter-placement-size"]')!.textContent).toContain('3 ×');

    const port = fakePort!;
    await clickAsync(c.querySelector('[data-testid="plotter-start-cut"]')!, 1400);
    // Three pen-down runs in the stream: the job, and its two copies.
    expect(port.text().match(/PD/g)?.length).toBe(3);
  });

  it('a material width narrower than the job is flagged before anything is sent', () => {
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(placement(c).getAttribute('data-placement-outside')).toBeNull();

    setValue(c.querySelector<HTMLInputElement>('[data-testid="plotter-home-material-width"]')!, '50');

    expect(placement(c).getAttribute('data-placement-outside')).toBe('1');
    expect(c.querySelector('[data-testid="plotter-placement-note"]')!.textContent).toContain('1 path outside the material');
  });

  it('"Show on canvas" stays after the dialog closes, and the canvas’s own badge takes it off — the dialog agrees', () => {
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    click(c.querySelector('[data-testid="plotter-home-show-on-canvas"]')!);
    const preview = useEditor.getState().canvasCutPreview;
    expect(preview).not.toBeNull();
    expect(preview!.placement).toBe('job'); // the overlay draws the start point where the picture does

    // Closing the dialog leaves it on: the canvas is only visible now.
    act(() => { for (const root of roots) root.unmount(); });
    roots = [];
    expect(useEditor.getState().canvasCutPreview).not.toBeNull();
    expect(isCanvasPreviewWanted()).toBe(true);

    const badge = mount(<CutPreviewBadge />);
    expect(badge.querySelector('[data-testid="cut-preview-badge"]')!.textContent).toContain('from the start point ⊕');
    click(badge.querySelector('[data-testid="cut-preview-hide"]')!);
    expect(useEditor.getState().canvasCutPreview).toBeNull();
    expect(badge.querySelector('[data-testid="cut-preview-badge"]')).toBeNull();

    // The dialog reopens with the switch off — it does not put the overlay back.
    const again = mountDialog();
    expect(again.querySelector('[data-testid="plotter-home-show-on-canvas"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(useEditor.getState().canvasCutPreview).toBeNull();
  });

  it('after a job: "Cut again" sends the same bytes again, without touching a setting', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(c.querySelector('[data-testid="plotter-home-again"]')).toBeNull(); // nothing sent yet

    await clickAsync(c.querySelector('[data-testid="plotter-start-cut"]')!, 1400);
    const first = fakePort!.text();
    expect(first.length).toBeGreaterThan(0);
    expect(c.querySelector('[data-testid="plotter-home-again"]')).not.toBeNull();

    const before = fakePort!.written.length;
    await clickAsync(c.querySelector('[data-testid="plotter-home-again"]')!, 1500); // one chunk at 9600 baud
    const again = new TextDecoder().decode(new Uint8Array(fakePort!.written.slice(before)));
    // The link was already up: exactly the job, no probe in between.
    expect(again.length).toBeGreaterThan(0);
    expect(first.endsWith(again)).toBe(true);
  });

  it('"Cut again" respects "nothing to output": a colour muted since does not come back with the old job', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [{ ...rectPath('r1'), color: '#ff0000' }] });
    const c = mountDialog();
    await clickAsync(c.querySelector('[data-testid="plotter-start-cut"]')!, 1400);
    const sent = fakePort!.written.length;
    expect(sent).toBeGreaterThan(0);

    // Every colour muted since: Start cut is disabled and says why — Cut
    // again must not sneak the old job (muted colour and all) past that.
    click(c.querySelector('#plotter-tab-output')!);
    const noColors = [...c.querySelectorAll('button[data-value="none"]')].find((b) => b.textContent?.trim() === 'No colors');
    expect(noColors).toBeDefined();
    click(noColors!);
    click(c.querySelector('#plotter-tab-home')!);
    expect((c.querySelector('[data-testid="plotter-start-cut"]') as HTMLButtonElement).disabled).toBe(true);
    vi.mocked(toast.warn).mockClear();
    await clickAsync(c.querySelector('[data-testid="plotter-home-again"]')!, 600);
    expect(fakePort!.written.length).toBe(sent); // nothing new on the wire
    expect(toast.warn).toHaveBeenCalledWith(expect.stringContaining('No active cut paths'), expect.anything());
  });
});

function installSerial(): void {
  fakePort = makeFakePort();
  Object.defineProperty(window.navigator, 'serial', {
    value: { getPorts: async () => [], requestPort: async () => fakePort },
    configurable: true,
  });
}
