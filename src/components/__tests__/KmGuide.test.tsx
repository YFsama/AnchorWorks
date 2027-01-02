import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { KmGuide } from '../KmGuide';
import { KM_GUIDE, isKonicaMinolta } from '../../lib/printerKm';

/**
 * The bizhub guide of the Tools tab: every section of the KM guide is listed
 * closed with its source, a click unfolds the steps and the caution, and the
 * printer's web page opens from a bare address only.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const opened = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('../../lib/errorLog', () => ({
  openExternal: async (url: string): Promise<void> => { opened.urls.push(url); },
}));

let host: HTMLDivElement;
let roots: Root[];

async function mount(hostAddress: string | null): Promise<HTMLElement> {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(<KmGuide host={hostAddress} />);
  });
  return container;
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click target missing');
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

const section = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-km-guide-section="${id}"]`)!;

beforeEach(() => {
  opened.urls = [];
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

describe('KmGuide', () => {
  it('lists every section closed with its source, and unfolds one on click', async () => {
    const c = await mount('192.0.2.60');
    expect(c.querySelector('[data-km-guide]')!.textContent).toContain('bizhub guide');
    expect(c.querySelectorAll('[data-km-guide-section]')).toHaveLength(KM_GUIDE.length);
    for (const s of KM_GUIDE) {
      const el = section(c, s.id);
      expect(el.getAttribute('data-open'), s.id).toBe('false');
      expect(el.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
      expect(el.textContent, s.id).toContain(s.source === 'konica-minolta' ? 'Konica Minolta manual' : 'Repair community / service documentation');
    }
    // The note on provenance is always in view.
    expect(c.textContent).toContain('Not verified by this app on a real C360i');
    expect(section(c, 'banner').textContent).not.toContain('Banner Printing');
    click(section(c, 'banner').querySelector('button'));
    expect(section(c, 'banner').getAttribute('data-open')).toBe('true');
    expect(section(c, 'banner').querySelectorAll('li')).toHaveLength(4);
    expect(section(c, 'banner').textContent).toContain('Banner Printing');
    expect(section(c, 'banner').textContent).toContain('457.3–1200 mm');
    // The other sections stay folded.
    expect(section(c, 'service-mode').getAttribute('data-open')).toBe('false');
    click(section(c, 'service-mode').querySelector('button'));
    expect(section(c, 'service-mode').textContent).toContain('Stop → 0 → 0 → Stop → 0 → 1');
    expect(section(c, 'service-mode').textContent).toContain('Exit does not undo');
    click(section(c, 'banner').querySelector('button'));
    expect(section(c, 'banner').getAttribute('data-open')).toBe('false');
  });

  it('opens the printer’s web page from a bare address, and offers none without one', async () => {
    const c = await mount('192.0.2.60');
    const button = c.querySelector<HTMLButtonElement>('[data-printer-webpage]')!;
    expect(button.textContent).toContain('Web Connection');
    expect(button.getAttribute('data-printer-webpage')).toBe('http://192.0.2.60/');
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(opened.urls).toEqual(['http://192.0.2.60/']);
    for (const bad of ['http://192.0.2.60/', 'BRN30055C6F1D4C_P1@SMB', '', null]) {
      const other = await mount(bad);
      expect(other.querySelector('[data-printer-webpage]'), String(bad)).toBeNull();
    }
  });

  it('knows a Konica Minolta by vendor family or by name', () => {
    expect(isKonicaMinolta('konica-minolta', null)).toBe(true);
    expect(isKonicaMinolta(undefined, 'KONICA MINOLTA C360iSeriesPCL')).toBe(true);
    expect(isKonicaMinolta(undefined, 'bizhub C300i')).toBe(true);
    expect(isKonicaMinolta('epson', 'EPSON L3250 Series')).toBe(false);
    expect(isKonicaMinolta(undefined, 'HP LaserJet M232dw')).toBe(false);
    // Every guide section has at least two steps and the service-mode one carries its caution.
    expect(KM_GUIDE.every(s => s.lines.length >= 2)).toBe(true);
    expect(KM_GUIDE.find(s => s.id === 'service-mode')!.caution).toBeDefined();
    expect(KM_GUIDE.find(s => s.id === 'life-counters')!.caution).toBeDefined();
  });
});
