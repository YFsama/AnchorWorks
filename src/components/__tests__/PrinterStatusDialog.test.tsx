import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PrinterStatusDialog from '../PrinterStatusDialog';
import { useEditor } from '../../store/editor';
import { showConfirm } from '../../lib/confirm';
import { getVirtualPrinter, resetVirtualPrinter } from '../../lib/printerSimulator';
import { VIRTUAL_LASER_ID, VIRTUAL_LASER_NAME } from '../../lib/virtualLaser';
import { setPrinterSnapshot } from '../../lib/printerStatus';

/**
 * The Printer status dialog on the built-in virtual printer (the libraries
 * are covered by the printerStatus / printerErrors / printDebug tests): the
 * first poll runs as soon as a queue is picked, scenarios re-diagnose live,
 * the lookup resolves panel codes, the reset tools go through the confirm
 * host, the self-test runs, and Escape closes. showConfirm is scripted — the
 * host itself has its own tests.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/confirm', () => ({ showConfirm: vi.fn(() => Promise.resolve(false)) }));

const confirm = vi.mocked(showConfirm);

let host: HTMLDivElement;
let roots: Root[];

async function mount(): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    useEditor.setState({ showPrinterStatus: true });
    root.render(<PrinterStatusDialog />);
  });
  return container;
}

/** Let timers and the simulator's reply delays settle inside the act. */
async function settle(ms = 250): Promise<void> {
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

/** Click, then let the handler's promise chain settle. */
async function clickAsync(el: Element | null | undefined, ms = 250): Promise<void> {
  if (!el) throw new Error('click target missing');
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string, event: 'input' | 'change' = 'input'): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event(event, { bubbles: true }));
  });
}

const tab = (c: HTMLElement, id: string) => c.querySelector<HTMLButtonElement>(`#printer-status-tab-${id}`)!;
const pane = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-printer-pane="${id}"]`)!;
const tool = (c: HTMLElement, id: string) => c.querySelector<HTMLButtonElement>(`[data-printer-tool="${id}"]`)!;

beforeEach(() => {
  localStorage.clear();
  resetVirtualPrinter();
  setPrinterSnapshot(null);
  useEditor.setState({ showPrinterStatus: false });
  confirm.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
});

describe('PrinterStatusDialog', () => {
  it('polls the virtual printer as soon as it is picked and shows ink, health and identity', async () => {
    const c = await mount();
    expect(c.querySelector('[data-printer-dialog]')).not.toBeNull();
    // The list settles asynchronously; the first poll follows the pick.
    await settle();
    const picker = c.querySelector<HTMLSelectElement>('select[data-printer-picker]')!;
    expect(picker.value).toBe('virtual:printer');
    expect(picker.querySelector('option')!.textContent).toBe('Virtual printer (demo)');
    const health = c.querySelector('[data-printer-health]')!;
    expect(health.getAttribute('data-printer-health')).toBe('ok');
    expect(health.textContent).toContain('Ready');
    expect(health.textContent).toContain('Idle (ready)');
    const inks = Array.from(pane(c, 'status').querySelectorAll('[data-ink]'));
    expect(inks.map(i => [i.getAttribute('data-ink'), i.getAttribute('data-ink-level')])).toEqual([
      ['Black', '78'], ['Cyan', '64'], ['Magenta', '71'], ['Yellow', '90'],
    ]);
    const status = pane(c, 'status').textContent!;
    for (const text of ['ET-2800', 'V5TN072411', 'AW23K5', 'Maintenance box', 'not full']) expect(status).toContain(text);
    // A clean printer lists nothing to fix.
    expect(c.querySelector('[data-issue-id]')).toBeNull();
    // Only one pane is mounted at a time.
    expect(c.querySelectorAll('[data-printer-pane]')).toHaveLength(1);
  });

  it('re-diagnoses when the scenario changes', async () => {
    const c = await mount();
    await settle();
    setValue(c.querySelector<HTMLSelectElement>('select[data-printer-scenario]')!, 'ink-low', 'change');
    await settle();
    expect(c.querySelector('[data-printer-health]')!.getAttribute('data-printer-health')).toBe('warn');
    const card = c.querySelector('[data-issue-id="epson-st2.ink-low"]')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('Ink low');
    expect(card.textContent).toContain('Black 14%, Cyan 9%');
    expect(c.querySelector('[data-ink="Black"]')!.getAttribute('data-ink-level')).toBe('14');

    setValue(c.querySelector<HTMLSelectElement>('select[data-printer-scenario]')!, 'waste-overflow', 'change');
    await settle();
    expect(c.querySelector('[data-printer-health]')!.getAttribute('data-printer-health')).toBe('error');
    expect(c.querySelector('[data-issue-id="epson-st2.waste-overflow"]')).not.toBeNull();
    // The errors tab carries the badge of actionable issues.
    expect(tab(c, 'errors').textContent).toContain('4');
  });

  it('the strip under the picker shows every queue and a click moves the dialog to it', async () => {
    const c = await mount();
    await settle();
    const cards = () => Array.from(c.querySelectorAll<HTMLElement>('[data-printer-card]'));
    // Every virtual queue, each with what was read of it: printer 1 live
    // (protocol poll), printer 2 by the background peer read, the laser untouched.
    expect(cards().map(el => [el.getAttribute('data-printer-card'), el.getAttribute('data-printer-card-health'), el.getAttribute('data-printer-card-alerts'), el.getAttribute('aria-checked')])).toEqual([
      ['virtual:printer', 'ok', '0', 'true'], ['virtual:printer-2', 'warn', '1', 'false'], ['virtual:laser', 'ok', '0', 'false'],
    ]);
    expect(cards()[1]!.textContent).toContain('Virtual printer 2 (demo)');
    expect(cards()[1]!.textContent).toContain('1');
    expect(c.querySelector('[data-printer-strip] [role="radiogroup"]')).not.toBeNull();

    click(cards()[1]);
    await settle();
    expect(c.querySelector<HTMLSelectElement>('select[data-printer-picker]')!.value).toBe('virtual:printer-2');
    expect(cards().map(el => el.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(c.querySelector('[data-printer-health]')!.getAttribute('data-printer-health')).toBe('warn');
    expect(c.querySelector('[data-ink="Black"]')!.getAttribute('data-ink-level')).toBe('14');
    expect(c.querySelector('[data-issue-id="epson-st2.ink-low"]')).not.toBeNull();
    expect(pane(c, 'status').textContent).toContain('V5TN072412');
    // The scenario select follows the picked simulator.
    expect(c.querySelector<HTMLSelectElement>('select[data-printer-scenario]')!.value).toBe('ink-low');

    // A scenario switch now lands on printer 2 only.
    setValue(c.querySelector<HTMLSelectElement>('select[data-printer-scenario]')!, 'paper-jam', 'change');
    await settle();
    expect(c.querySelector('[data-printer-health]')!.getAttribute('data-printer-health')).toBe('error');
    expect(cards()[0]!.getAttribute('data-printer-card-health')).toBe('ok');
    expect(getVirtualPrinter().scenario).toBe('healthy');
    expect(getVirtualPrinter('virtual:printer-2').scenario).toBe('paper-jam');
  });

  it('tabs switch with clicks and arrows; the lookup resolves a panel code', async () => {
    const c = await mount();
    await settle();
    expect(tab(c, 'status').getAttribute('aria-selected')).toBe('true');
    click(tab(c, 'errors'));
    expect(tab(c, 'errors').getAttribute('aria-selected')).toBe('true');
    expect(tab(c, 'errors').tabIndex).toBe(0);
    expect(tab(c, 'status').tabIndex).toBe(-1);
    expect(pane(c, 'errors')).not.toBeNull();
    expect(pane(c, 'errors').textContent).toContain('Nothing to fix');

    // Roving arrows: ← from the second tab lands on the first.
    act(() => { tab(c, 'errors').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(tab(c, 'status').getAttribute('aria-selected')).toBe('true');
    click(tab(c, 'errors'));

    const lookup = c.querySelector<HTMLInputElement>('input[data-printer-lookup]')!;
    setValue(lookup, '0x97');
    const entry = c.querySelector('[data-entry-id="epson-panel.0x97"]')!;
    expect(entry).not.toBeNull();
    expect(entry.textContent).toContain('Printer error 0x97 (hardware fault)');
    // 0x97 is a community-documented code: the entry names its source.
    expect(entry.textContent).toContain('Repair community / service documentation');
    expect(entry.querySelectorAll('ol li').length).toBeGreaterThan(0);
    setValue(lookup, 'zzzz qqqq');
    expect(c.querySelector('[data-entry-id]')).toBeNull();
    expect(pane(c, 'errors').textContent).toContain('No matching code');
  });

  it('the reset tools go through the confirm host; reading the counters does not', async () => {
    const c = await mount();
    await settle();
    click(tab(c, 'tools'));
    expect(pane(c, 'tools').textContent).toContain('Run a reset only right after servicing the pads');
    // Model and serial were filled from the status block.
    expect(c.querySelector<HTMLSelectElement>('select[data-printer-model]')!.value).toBe('ET-2800');
    expect(c.querySelector<HTMLInputElement>('input[aria-label="Serial number"]')!.value).toBe('V5TN072411');

    click(tool(c, 'temp-reset'));
    await settle(20);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toMatchObject({ title: 'Temporary reset', danger: true });
    // Declined: nothing was reset, the dialog stays open.
    expect(useEditor.getState().showPrinterStatus).toBe(true);
    expect(getVirtualPrinter().wasteReadings()[0]!.percent).toBeGreaterThan(0);

    confirm.mockClear();
    await clickAsync(tool(c, 'read-waste'));
    expect(confirm).not.toHaveBeenCalled();
    const readings = Array.from(pane(c, 'tools').querySelectorAll('[role="status"]')).find((el) => el.textContent?.includes('Main waste pad'));
    expect(readings).not.toBeNull();
    expect(readings!.textContent).toContain('Borderless waste');
  });

  it('the Print debug tab runs the self-test on the virtual printer', async () => {
    const c = await mount();
    await settle();
    click(tab(c, 'debug'));
    const debug = pane(c, 'debug');
    expect(debug.querySelector('[data-printer-env]')!.textContent).toContain('Browser (PWA)');
    expect(debug.querySelectorAll('[data-test-page]')).toHaveLength(5);
    expect(debug.querySelector('[data-printer-selftest-steps]')).toBeNull();

    await clickAsync(debug.querySelector('[data-printer-selftest]'), 400);
    const steps = Array.from(debug.querySelectorAll('[data-printer-selftest-steps] li'));
    // Runtime … queue sanity, plus the driver-tray step (unreadable off the desktop app).
    expect(steps).toHaveLength(10);
    expect(steps.map((s) => s.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Paper trays (driver)')]));
    expect(steps.map((s) => s.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Raw channel'), expect.stringContaining('MFG:EPSON'), expect.stringContaining('Black 78%')]));
    expect(debug.querySelectorAll('[data-printer-selftest-steps] [data-step-status="fail"]')).toHaveLength(0);
    // The console log carries the traffic so far.
    expect(debug.querySelector('[role="log"]')!.textContent).toContain('TX');
    expect(debug.querySelector('[role="log"]')!.textContent).toContain('RX');
  });

  it('the virtual bizhub gets the bizhub guide on the Tools tab, without a web page button of its own', async () => {
    const c = await mount();
    await settle();
    const picker = c.querySelector<HTMLSelectElement>('select[data-printer-picker]')!;
    const laser = Array.from(picker.options).find(o => o.value === VIRTUAL_LASER_NAME || o.value === VIRTUAL_LASER_ID
      || (o.textContent ?? '').toLowerCase().includes('laser'));
    expect(laser).toBeDefined();
    setValue(picker, laser!.value, 'change');
    await settle();
    click(tab(c, 'tools'));
    const guide = pane(c, 'tools').querySelector<HTMLElement>('[data-km-guide]')!;
    expect(guide).not.toBeNull();
    expect(guide.querySelectorAll('[data-km-guide-section]')).toHaveLength(6);
    // A demo address opens nothing, and the provenance note is in view.
    expect(c.querySelector('[data-printer-webpage]')).toBeNull();
    expect(guide.textContent).toContain('Not verified by this app on a real C360i');
    click(guide.querySelector('[data-km-guide-section="banner"] > button'));
    expect(guide.querySelector('[data-km-guide-section="banner"]')!.getAttribute('data-open')).toBe('true');
    expect(guide.textContent).toContain('Banner Printing');
  });

  it('Escape closes the dialog', async () => {
    const c = await mount();
    await settle();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(useEditor.getState().showPrinterStatus).toBe(false);
    expect(c.querySelector('[data-printer-dialog]')).toBeNull();
  });
});
