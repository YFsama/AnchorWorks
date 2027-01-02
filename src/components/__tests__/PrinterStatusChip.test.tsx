import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrinterStatusChip, CHIP_POLL_MS } from '../PrinterStatusChip';
import { useEditor } from '../../store/editor';
import {
  consumePendingPrinterStatusTab, getPrinterSnapshot, pollPrinterStatus, rememberPrinterSnapshot, setPrinterSnapshot, toCachedSnapshot,
  type PrinterSnapshot, type StatusPrinterList, type WatchedPoll,
} from '../../lib/printerStatus';
import { getVirtualPrinter, resetVirtualPrinter, VIRTUAL_PRINTER_2_ID, VIRTUAL_PRINTER_ID, type PrinterSimScenario } from '../../lib/printerSimulator';

/**
 * The status-bar printer chip (the monitor itself is covered by the
 * printerStatus tests): it mirrors the shared snapshot — health dot, ink
 * bars, alert count — carries the last cached reading over a cold start,
 * re-reads the spooler tier of every queue on its own timer, watches several
 * printers at once (worst health, alerts summed, one line per queue to pick
 * from), and hands off to the dialog on the tab the operator needs.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A stand-in for the chip's round of polling (one test needs an empty queue list). */
const watcher = vi.hoisted(() => ({ poll: null as null | (() => Promise<WatchedPoll>) }));
vi.mock('../../lib/printerStatus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/printerStatus')>();
  return {
    ...actual,
    pollWatchedSpoolerTier: (...args: Parameters<typeof actual.pollWatchedSpoolerTier>) =>
      (watcher.poll ? watcher.poll() : actual.pollWatchedSpoolerTier(...args)),
  };
});

let host: HTMLDivElement;
let roots: Root[];
const originalVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');

async function mount(): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(<PrinterStatusChip />);
  });
  return container;
}

/** Let the chip's first poll (a promise chain) settle inside the act. */
async function settle(ms = 30): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click target missing');
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

const byText = (scope: ParentNode, text: string) =>
  Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text);

async function snapshot(scenario: PrinterSimScenario = 'healthy'): Promise<PrinterSnapshot> {
  getVirtualPrinter().loadScenario(scenario);
  return pollPrinterStatus({ printer: VIRTUAL_PRINTER_ID, transport: 'virtual', shell: 'web' });
}

beforeEach(() => {
  localStorage.clear();
  resetVirtualPrinter();
  setPrinterSnapshot(null);
  watcher.poll = null;
  useEditor.setState({ showPrinterStatus: false });
  // jsdom reports the document hidden unless it pretends to be visual; the
  // chip pauses its timer while hidden.
  Object.defineProperty(Document.prototype, 'visibilityState', { value: 'visible', configurable: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  if (originalVisibility) Object.defineProperty(Document.prototype, 'visibilityState', originalVisibility);
  else delete (Document.prototype as { visibilityState?: unknown }).visibilityState;
});

describe('PrinterStatusChip', () => {
  it('has no data when no queue exists and points at the tool', async () => {
    watcher.poll = async () => ({ list: { printers: [], error: '' }, focus: '', snapshots: [] });
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('unknown');
    const button = chip.querySelector('button')!;
    // The visible text is the accessible name; the health is spoken only.
    expect(button.textContent).toContain('Printer');
    expect(button.textContent).toContain('No data');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(c.querySelector('[data-printer-popover]')).toBeNull();

    click(button);
    const popover = c.querySelector('[data-printer-popover]')!;
    expect(popover).not.toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(popover.textContent).toContain('No data');
    expect(popover.textContent).toContain('Open the printer status tool to read ink levels and errors.');
    expect(popover.querySelector('[data-ink]')).toBeNull();
    expect(popover.querySelector('[data-printer-alerts]')).toBeNull();
    expect(popover.querySelector('[data-printer-list]')).toBeNull();
    // Nothing picked yet: the refresh has nothing to read.
    expect(byText(popover, 'Refresh')!.disabled).toBe(true);
  });

  it('mirrors the shared snapshot: health, label, ink bars and the ink table', async () => {
    setPrinterSnapshot(await snapshot());
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('ok');
    const button = chip.querySelector('button')!;
    expect(button.textContent).toContain('Virtual printer (demo)');
    // Three virtual queues are watched; the other two are counted, not named.
    expect(chip.querySelector('[data-printer-others]')!.textContent).toBe(' +2');
    expect(c.querySelector('[data-printer-alerts]')).toBeNull();

    click(button);
    const popover = c.querySelector('[data-printer-popover]')!;
    expect(popover.textContent).toContain('Ready');
    expect(popover.textContent).toContain('Virtual printer (demo)');
    expect(popover.textContent).toContain('Updated');
    const inks = Array.from(popover.querySelectorAll('[data-ink]'));
    expect(inks.map(i => [i.getAttribute('data-ink'), i.getAttribute('data-ink-level')])).toEqual([
      ['Black', '78'], ['Cyan', '64'], ['Magenta', '71'], ['Yellow', '90'],
    ]);
    expect(popover.textContent).toContain('78%');
    // Every queue has a line; the focused one is marked.
    const options = Array.from(popover.querySelectorAll('[data-printer-option]'));
    expect(options.map(o => [o.getAttribute('data-printer-option'), o.getAttribute('data-printer-option-health'), o.getAttribute('aria-selected')])).toEqual([
      ['virtual:printer', 'ok', 'true'], ['virtual:printer-2', 'ok', 'false'], ['virtual:laser', 'ok', 'false'],
    ]);
    expect(options[0]!.textContent).toContain('Idle');
    // A clean printer has nothing to fix: no Fix… jump.
    expect(byText(popover, 'Fix…')).toBeUndefined();
    expect(byText(popover, 'Refresh')!.disabled).toBe(false);
  });

  it('counts alerts, lists the top issues and Fix… opens the dialog on the errors tab', async () => {
    setPrinterSnapshot(await snapshot('waste-overflow'));
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('error');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('4');

    click(chip.querySelector('button'));
    const popover = c.querySelector('[data-printer-popover]')!;
    // Severity-sorted, at most three in the popover.
    expect(Array.from(popover.querySelectorAll('button')).map(b => b.textContent?.trim()).filter(t => /Maintenance box|Waste ink pad|Windows reports/.test(t ?? ''))).toHaveLength(3);
    expect(popover.textContent).toContain('Maintenance box is full');
    expect(popover.textContent).toContain('Waste ink pad counter overflow');

    click(byText(popover, 'Fix…'));
    expect(useEditor.getState().showPrinterStatus).toBe(true);
    expect(consumePendingPrinterStatusTab()).toBe('errors');
    // The hand-off closes the popover.
    expect(c.querySelector('[data-printer-popover]')).toBeNull();
  });

  it('the status link opens the dialog on the status tab', async () => {
    setPrinterSnapshot(await snapshot());
    const c = await mount();
    click(c.querySelector('[data-printer-chip] button'));
    click(byText(c.querySelector('[data-printer-popover]')!, 'Printer status…'));
    expect(useEditor.getState().showPrinterStatus).toBe(true);
    expect(consumePendingPrinterStatusTab()).toBe('status');
  });

  it('watches several printers: the dot is the worst one, the badge sums the alerts, a line picks the printer', async () => {
    // Printer 1 is healthy, printer 2 is jammed: Windows alone already says
    // so (jam bit, error bit, the job in error).
    getVirtualPrinter(VIRTUAL_PRINTER_2_ID).loadScenario('paper-jam');
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('error');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('3');
    // Nothing was ever picked: the first queue of the list is the focus.
    expect(chip.querySelector('button')!.textContent).toContain('Virtual printer (demo)');
    expect(getPrinterSnapshot()!.printer).toBe(VIRTUAL_PRINTER_ID);

    click(chip.querySelector('button'));
    const popover = c.querySelector('[data-printer-popover]')!;
    const options = Array.from(popover.querySelectorAll<HTMLElement>('[data-printer-option]'));
    expect(options.map(o => [o.getAttribute('data-printer-option'), o.getAttribute('data-printer-option-health'), o.getAttribute('data-printer-option-alerts'), o.getAttribute('aria-selected')])).toEqual([
      ['virtual:printer', 'ok', '0', 'true'], ['virtual:printer-2', 'error', '3', 'false'], ['virtual:laser', 'ok', '0', 'false'],
    ]);
    expect(options[1]!.textContent).toContain('Virtual printer 2 (demo)');
    expect(options[1]!.textContent).toContain('Paper jam');
    // The issue list is the focused printer's — the jam is only the row's status word.
    expect(popover.textContent).not.toContain('spooler.paper-jam');
    expect(popover.querySelector('[data-printer-option="virtual:printer-2"]')!.textContent).toContain('Paper jam');

    // A click moves the focus to printer 2, here and in the dialog's picker.
    click(options[1]);
    await settle();
    expect(chip.querySelector('button')!.textContent).toContain('Virtual printer 2 (demo)');
    expect(chip.querySelector('[data-printer-others]')!.textContent).toBe(' +2');
    expect(popover.querySelector('[data-printer-option][aria-selected="true"]')!.getAttribute('data-printer-option')).toBe(VIRTUAL_PRINTER_2_ID);
    expect(JSON.parse(localStorage.getItem('vector.printer.status.prefs')!).printer).toBe(VIRTUAL_PRINTER_2_ID);
    expect(getPrinterSnapshot()!.printer).toBe(VIRTUAL_PRINTER_2_ID);
    expect(getPrinterSnapshot()!.issues.map(i => i.id)).toContain('spooler.paper-jam');
    expect(popover.textContent).toContain('Paper jam');
    // The alerts are the fleet's either way.
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('3');
  });

  it('a reading the dialog took of another printer (ink, low-ink warnings) reaches the chip', async () => {
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('ok');
    // The dialog's strip reads the second virtual queue with the protocol tier.
    rememberPrinterSnapshot(await pollPrinterStatus({ printer: VIRTUAL_PRINTER_2_ID, transport: 'virtual', shell: 'web' }));
    await settle();
    expect(chip.getAttribute('data-printer-chip')).toBe('warn');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('1');
    click(chip.querySelector('button'));
    const row = c.querySelector('[data-printer-option="virtual:printer-2"]')!;
    expect(row.getAttribute('data-printer-option-health')).toBe('warn');
    expect(row.textContent).toContain('Virtual printer 2 (demo)');
    expect(row.getAttribute('data-printer-option-alerts')).toBe('1');
  });

  // PDF is the Windows default but prints to a file; the LaserJet is the first paper queue.
  const realQueues: StatusPrinterList = { error: '', printers: [
    { name: 'Microsoft Print to PDF', port: 'PORTPROMPT:', driver: 'Microsoft Print To PDF', isDefault: true, isNetwork: false, status: 'idle', isEpson: false },
    { name: 'HP LaserJet', port: 'USB001', driver: 'HP Universal', isDefault: false, isNetwork: false, status: 'idle', isEpson: false },
  ] };
  const pollOf = (list: StatusPrinterList) => async () => {
    const actual = await import('../../lib/printerStatus');
    const focus = actual.defaultFocusPrinter(list);
    return { list, focus, snapshots: await Promise.all([focus, ...list.printers.map(p => p.name)].map(n => actual.pollSpoolerTier(n, Date.now(), list))) };
  };

  it('a cold start with nothing picked focuses the default paper queue, not the demo printer', async () => {
    watcher.poll = pollOf(realQueues);
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.querySelector('button')!.textContent).toContain('HP LaserJet');
    expect(chip.querySelector('[data-printer-others]')!.textContent).toBe(' +1');
    expect(getPrinterSnapshot()!.printer).toBe('HP LaserJet');
    // The focus is remembered, so the next cold start opens on it.
    expect(JSON.parse(localStorage.getItem('vector.printer.status.prefs')!).printer).toBe('HP LaserJet');
  });

  it('shows no demo queue beside real printers — a saved demo pick gives way to the default focus', async () => {
    localStorage.setItem('vector.printer.status.prefs', JSON.stringify({ printer: VIRTUAL_PRINTER_ID }));
    watcher.poll = pollOf(realQueues);
    const c = await mount();
    await settle();
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.querySelector('button')!.textContent).toContain('HP LaserJet');
    click(chip.querySelector('button'));
    await settle();
    const options = Array.from(c.querySelectorAll('[data-printer-option]')).map(o => o.getAttribute('data-printer-option'));
    expect(options).toEqual(['Microsoft Print to PDF', 'HP LaserJet']);
    expect(JSON.parse(localStorage.getItem('vector.printer.status.prefs')!).printer).toBe('HP LaserJet');
  });

  it('carries the last cached reading over a cold start, and the first poll keeps it', async () => {
    getVirtualPrinter(VIRTUAL_PRINTER_2_ID).loadScenario('ink-low');
    const cached = toCachedSnapshot(await pollPrinterStatus({ printer: VIRTUAL_PRINTER_2_ID, transport: 'virtual', shell: 'web' }));
    localStorage.setItem('vector.printer.status.last', JSON.stringify({ [VIRTUAL_PRINTER_2_ID]: cached }));
    const c = await mount();
    const chip = c.querySelector('[data-printer-chip]')!;
    // Before any poll: the newest cached printer is the focus, from the cache.
    expect(chip.getAttribute('data-printer-chip')).toBe('warn');
    expect(chip.querySelector('button')!.textContent).toContain('Virtual printer 2 (demo)');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('1');
    await settle();
    // The live spooler tier merges onto the cached reading, so the ink and
    // the low-ink warnings stay (the chip never re-queries the protocol).
    expect(getPrinterSnapshot()!.printer).toBe(VIRTUAL_PRINTER_2_ID);
    expect(getPrinterSnapshot()!.issues.map(i => i.id)).toEqual(['epson-st2.ink-low']);
    expect(chip.getAttribute('data-printer-chip')).toBe('warn');
    expect(chip.querySelector('[data-printer-others]')!.textContent).toBe(' +2');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('1');
  });

  it('re-reads the spooler tier on its timer — without a protocol poll', async () => {
    vi.useFakeTimers();
    // The chip picks the saved printer, here the virtual one.
    localStorage.setItem('vector.printer.status.prefs', JSON.stringify({ printer: VIRTUAL_PRINTER_ID }));
    const c = await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(c.querySelector('[data-printer-chip]')!.getAttribute('data-printer-chip')).toBe('ok');

    // A paused queue is a spooler word (its blocked job too): the next tick
    // sees both, no job sent.
    getVirtualPrinter().loadScenario('paused');
    await act(async () => { await vi.advanceTimersByTimeAsync(CHIP_POLL_MS + 10); });
    const chip = c.querySelector('[data-printer-chip]')!;
    expect(chip.getAttribute('data-printer-chip')).toBe('error');
    expect(chip.querySelector('[data-printer-alerts]')!.textContent).toBe('2');
    const s = getPrinterSnapshot()!;
    expect(s.issues.map(i => i.id)).toEqual(['spooler-job.blocked', 'spooler.paused']);
    // Spooler tier only: the ST2 block of the first read is kept, not re-queried.
    expect(s.queried).toBe(false);
  });

  it('closes the popover on Escape and on an outside click', async () => {
    setPrinterSnapshot(await snapshot());
    const c = await mount();
    const button = c.querySelector('[data-printer-chip] button')!;
    click(button);
    expect(c.querySelector('[data-printer-popover]')).not.toBeNull();

    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(c.querySelector('[data-printer-popover]')).toBeNull();

    click(button);
    expect(c.querySelector('[data-printer-popover]')).not.toBeNull();
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(c.querySelector('[data-printer-popover]')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});
