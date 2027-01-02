import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlotterDialog } from '../PlotterDialog';
import { useEditor, type CutPath } from '../../store/editor';
import { listCutRecords } from '../../lib/plotterRecords';
import { resumeFromPath } from '../../lib/plotterResume';
import { getSharedPlotterLink } from '../../lib/plotterLink';
import { resetConnectSession } from '../../lib/plotterConnectSession';
import { forgetJob } from '../../lib/plotterLastJob';
import { plotterJobMonitor } from '../../lib/plotterJobMonitor';
import { toast } from '../../lib/toast';

/**
 * What 0.22 took from AIDCut, driven on the built dialog over a fake serial
 * line: cut records with their bytes (再刻 / 继续 / 删除), resuming a job
 * from a path, "Fill the material", the page edges in the placement picture,
 * and the marks' stand-off from the artwork. The libraries under them have
 * their own suites (plotterRecords, plotterResume, cutPreview.fitArray,
 * cutPrepActions.marks).
 */

vi.mock('../../lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/toast')>();
  return { ...actual, toast: { ...actual.toast, success: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let roots: Root[];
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

/** Let real time pass inside one act until `cond` holds (or `ms` ran out). */
async function waitFor(cond: () => boolean, ms = 4000): Promise<void> {
  await act(async () => {
    const t0 = Date.now();
    while (!cond() && Date.now() - t0 < ms) await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
  });
}

const setValue = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

const q = <T extends Element>(c: ParentNode, testId: string): T => c.querySelector<T>(`[data-testid="${testId}"]`)!;
const text = (c: ParentNode, testId: string): string => q<HTMLElement>(c, testId).textContent ?? '';
const buttonNamed = (c: ParentNode, label: string): HTMLButtonElement =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === label)!;

/** A 100 × 60 mm closed rectangle cut path (CutPath coords are mm). */
function rectPath(id: string): CutPath {
  return { id, points: [[10, 10], [110, 10], [110, 70], [10, 70], [10, 10]], closed: true, kind: 'outline' };
}

/** An 80-point zigzag, 200 mm long — a kilobyte of HP-GL on one cut line,
 *  and no simplifier can shrink it: every point turns. */
function zigzagPath(): CutPath {
  const points: Array<[number, number]> = [];
  for (let i = 0; i < 80; i++) points.push([i * 2.5, 100 + (i % 2) * 8]);
  return { id: 'zigzag', points, closed: false, kind: 'outline' };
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
    since: (mark: number) => new TextDecoder().decode(new Uint8Array(written.slice(mark))),
  };
}

function installSerial(): void {
  fakePort = makeFakePort();
  Object.defineProperty(window.navigator, 'serial', {
    value: { getPorts: async () => [], requestPort: async () => fakePort },
    configurable: true,
  });
}

function openPlotterTab(c: HTMLElement, id: 'home' | 'machine' | 'cut' | 'output'): void {
  const btn = c.querySelector<HTMLButtonElement>(`#plotter-tab-${id}`)!;
  if (btn.getAttribute('aria-selected') !== 'true') click(btn);
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  document.title = '';
  useEditor.setState({ cutPaths: [], showPlotter: false, showCutContour: false, canvasCutPreview: null });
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
  document.title = '';
});

describe('PlotterDialog — cut records', () => {
  it('a send becomes a record — name, quantity, size, bytes — listed on the Cutting tab, and cut again from there', async () => {
    installSerial();
    document.title = '● sticker — Anchorworks';
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(text(c, 'plotter-records-toggle')).toBe('Cut records (0)');

    await clickAsync(q(c, 'plotter-start-cut'), 1400);
    const recs = listCutRecords();
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ name: 'sticker', kind: 'job', lang: 'hpgl', copies: 1, rows: 1, paths: 1, result: 'ok', stoppedAt: null });
    expect(recs[0].widthMm).toBeCloseTo(100, 0);
    expect(recs[0].heightMm).toBeCloseTo(60, 0);
    expect(recs[0].bytes).toBeGreaterThan(0);
    // The bytes on the wire end with exactly the payload that was recorded.
    expect(fakePort!.text()).toContain(recs[0].payload);

    click(q(c, 'plotter-records-toggle'));
    expect(text(c, 'plotter-records-toggle')).toBe('Cut records (1)');
    const row = q(c, 'plotter-record');
    expect(row.getAttribute('data-result')).toBe('ok');
    expect(row.textContent).toContain('sticker');
    expect(row.textContent).toContain('Job');
    expect(row.textContent).toContain('1 × 1');
    expect(row.textContent).toContain('100 × 60 mm');
    expect(row.textContent).toContain('1 paths');
    expect(row.textContent).not.toContain('Stopped at path');

    const mark = fakePort!.written.length;
    await clickAsync(q(c, 'plotter-record-again'), 1500);
    expect(fakePort!.since(mark)).toContain(recs[0].payload); // the link asks its questions after the job: the bytes are in, not at the end
    // The re-cut is a record of its own, with the same name and bytes.
    expect(listCutRecords()).toHaveLength(2);
    expect(listCutRecords()[0]).toMatchObject({ payload: recs[0].payload, name: 'sticker', result: 'ok' });

    // Delete one, clear the rest.
    click(q(c, 'plotter-records-list').querySelectorAll('[data-testid="plotter-record-delete"]')[1]);
    expect(listCutRecords()).toHaveLength(1);
    click(q(c, 'plotter-records-clear'));
    expect(listCutRecords()).toHaveLength(0);
    expect(q(c, 'plotter-records-empty').textContent).toContain('No cut records yet');
  });

  it('an unnamed design is listed as Untitled', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    await clickAsync(q(c, 'plotter-start-cut'), 1400);
    click(q(c, 'plotter-records-toggle'));
    expect(q(c, 'plotter-record').textContent).toContain('Untitled');
  });

  it('resume from a record sends the paths from the chosen one on; "Cut again" still means the whole job', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1'), rectPath('r2'), rectPath('r3')] });
    const c = mountDialog();
    await clickAsync(q(c, 'plotter-start-cut'), 1400);
    const whole = listCutRecords()[0].payload;
    expect(whole.match(/^PD/gm)).toHaveLength(3);

    click(q(c, 'plotter-records-toggle'));
    click(q(c, 'plotter-record-resume'));
    const input = q<HTMLInputElement>(c, 'plotter-record-resume-from');
    expect(input.value).toBe('1'); // the job went out whole: from the start unless told otherwise
    setValue(input, '2');
    const mark = fakePort!.written.length;
    await clickAsync(q(c, 'plotter-record-resume-send'), 1500);
    const sent = fakePort!.since(mark);
    expect(sent).toContain(resumeFromPath(whole, 'hpgl', 2)!);
    expect(sent.match(/^PD/gm)).toHaveLength(2);
    expect(listCutRecords()[0]).toMatchObject({ paths: 2, result: 'ok', name: '' });

    // Cut again: the whole design, not the half that was left.
    const mark2 = fakePort!.written.length;
    await clickAsync(q(c, 'plotter-home-again'), 1500);
    expect(fakePort!.since(mark2)).toContain(whole);
  });

  it('a job stopped part-way is recorded with the path it stopped at; the card offers to resume from there', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1'), zigzagPath(), rectPath('r3')] });
    const c = mountDialog();
    await clickAsync(q(c, 'plotter-start-cut'), 20);
    await waitFor(() => fakePort!.written.length >= 256); // the first chunk (256 bytes) is on the wire
    click(buttonNamed(c, 'Stop job'));
    await waitFor(() => listCutRecords()[0]?.result === 'aborted');
    const rec = listCutRecords()[0];
    expect(rec.paths).toBe(3);
    expect((rec.stoppedAt as number)).toBeGreaterThanOrEqual(1);
    expect((rec.stoppedAt as number)).toBeLessThan(3);
    await waitFor(() => q(c, 'plotter-job-resume') !== null);
    expect(q<HTMLInputElement>(c, 'plotter-job-resume-from').value).toBe(String((rec.stoppedAt as number)));
    expect(c.querySelector('[data-plotter-job]')!.textContent).toContain(`Stopped at path ${(rec.stoppedAt as number)} of 3.`);

    // Resumed from the card: the paths after the stop, and nothing before.
    const mark = fakePort!.written.length;
    await clickAsync(q(c, 'plotter-job-resume-send'), 1500);
    const sent = fakePort!.since(mark);
    expect(sent).toContain(resumeFromPath(rec.payload, 'hpgl', (rec.stoppedAt as number))!);
    expect(listCutRecords()[0]).toMatchObject({ paths: 3 - (rec.stoppedAt as number) + 1, result: 'ok' });

    click(q(c, 'plotter-records-toggle'));
    const stoppedRow = c.querySelector('[data-testid="plotter-record"][data-result="aborted"]')!;
    expect(stoppedRow.textContent).toContain(`Stopped at path ${(rec.stoppedAt as number)} of 3`);
  });

  it('a DM-PL record re-sends as DM-PL whatever the dialog is set to now', async () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    openPlotterTab(c, 'machine');
    click(c.querySelector<HTMLButtonElement>('div[aria-label="Cutter dialect"] button[data-value="dmpl"]')!);
    openPlotterTab(c, 'home');
    await clickAsync(q(c, 'plotter-start-cut'), 1400);
    const dmpl = listCutRecords()[0];
    expect(dmpl.lang).toBe('dmpl');
    expect(dmpl.payload).toContain(';:H A L0 ECN');

    // Back to Roland for today's work — the old record still goes out as it was written.
    openPlotterTab(c, 'machine');
    click(c.querySelector<HTMLButtonElement>('div[aria-label="Cutter dialect"] button[data-value="roland-camm"]')!);
    openPlotterTab(c, 'home');
    click(q(c, 'plotter-records-toggle'));
    const mark = fakePort!.written.length;
    await clickAsync(q(c, 'plotter-record-again'), 1500);
    expect(fakePort!.since(mark)).toContain(dmpl.payload);
    expect(listCutRecords()[0].lang).toBe('dmpl');
  });
});

describe('PlotterDialog — fill the material, page edges, the marks’ gap', () => {
  it('"Fill the material" names the array and sets copies and rows to it', () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] });
    const c = mountDialog();
    expect(text(c, 'plotter-home-fill-note')).toContain('Tell the material width first');
    expect(q<HTMLButtonElement>(c, 'plotter-home-fill').disabled).toBe(true);

    setValue(q<HTMLInputElement>(c, 'plotter-home-material-width'), '300');
    setValue(q<HTMLInputElement>(c, 'plotter-home-material-length'), '500');
    expect(text(c, 'plotter-home-fill-note')).toBe('2 across × 7 rows = 14 pieces on 300 × 500 mm');
    expect(q<HTMLInputElement>(c, 'plotter-home-copies').value).toBe('1'); // nothing set until asked

    click(q(c, 'plotter-home-fill'));
    expect(q<HTMLInputElement>(c, 'plotter-home-copies').value).toBe('2');
    expect(q<HTMLInputElement>(c, 'plotter-home-rows').value).toBe('7');
    expect(q<HTMLButtonElement>(c, 'plotter-home-fill').disabled).toBe(true); // already there
    // The picture counts the array the note named.
    expect(text(c, 'plotter-placement-size')).toContain('2 × 7');
  });

  it('page placement says how far the design sits from the page’s right and bottom edges', () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] }); // 10..110 × 10..70 mm
    const c = mountDialog();
    expect(q(c, 'plotter-placement-edges')).toBeNull();
    click(q(c, 'plotter-home-placement-page'));
    // The default document is 800 × 600 px at 96 dpi: 211.7 × 158.8 mm.
    expect(text(c, 'plotter-placement-edges')).toBe('Right edge 102 mm · Bottom edge 89 mm');
  });

  it('the marks stand off the artwork by the gap typed next to their size', () => {
    installSerial();
    useEditor.setState({ cutPaths: [rectPath('r1')] }); // box 10..110 × 10..70 mm
    const c = mountDialog();
    openPlotterTab(c, 'output');
    setValue(q<HTMLInputElement>(c, 'plotter-mark-gap-x'), '8');
    setValue(q<HTMLInputElement>(c, 'plotter-mark-gap-y'), '4');
    click(buttonNamed(c, 'Add positioning marks'));
    const marks = useEditor.getState().cutPaths.filter(p => p.kind === 'regmark');
    expect(marks).toHaveLength(4);
    const xs = marks.flatMap(p => p.points.map(([x]) => x));
    const ys = marks.flatMap(p => p.points.map(([, y]) => y));
    expect(Math.min(...xs)).toBe(2);
    expect(Math.max(...xs)).toBe(118);
    expect(Math.min(...ys)).toBe(6);
    expect(Math.max(...ys)).toBe(74);
  });
});
