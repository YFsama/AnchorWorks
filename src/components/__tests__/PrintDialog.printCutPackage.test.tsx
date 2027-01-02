import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PrintDialog } from '../PrintDialog';
import { useEditor, type PrintPreset } from '../../store/editor';
import { PACKAGE_SHEET_PAGE_ID } from '../../lib/printPage';
import { defaultPrintPrep } from '../../lib/printPrep';

/**
 * The print-cut package importer hands the Print dialog the package's sheet
 * through the store (`printPreset`) and opens the dialog on it. The dialog
 * applies it once — on open, or when it is already open — and clears it:
 * the sheet's page, 1:1, no margins, no prep, prep section unfolded.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let roots: Root[];

function mount(preset: PrintPreset | null): HTMLDivElement {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    useEditor.setState({ showPrint: true, openPrintPrep: false, printPreset: preset });
    root.render(<PrintDialog />);
  });
  return container;
}

const fitButton = (c: HTMLElement, mode: string) => c.querySelector<HTMLButtonElement>(`button[data-value="${mode}"]`)!;
const marginInput = (c: HTMLElement) => c.querySelector<HTMLInputElement>('input[type="number"]')!;
const summaryText = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('span')).find(s => s.textContent?.includes('Ready to print'))?.parentElement?.textContent ?? '';
const activePageRow = (c: HTMLElement) =>
  Array.from(c.querySelectorAll<HTMLButtonElement>('[data-page-size-option]')).find(b => b.getAttribute('aria-selected') === 'true');

const SHEET: PrintPreset = { opts: { pageSize: 'A4', orientation: 'portrait', fit: 'actual', marginMm: 0 }, prep: { ...defaultPrintPrep }, openPrep: true };

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  useEditor.setState({ showPrint: false, openPrintPrep: false, printPreset: null });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
});

describe('PrintDialog — print-cut package preset', () => {
  it('starts from the saved settings when no preset is handed over', () => {
    const c = mount(null);
    expect(fitButton(c, 'fit').getAttribute('aria-pressed')).toBe('true');
    expect(marginInput(c).value).toBe('10');
    expect(c.querySelector('#print-prep-body')).toBeNull();
  });

  it('opens on the package sheet: actual size, no margin, no prep, prep unfolded', () => {
    const c = mount(SHEET);
    // Consumed — a later open must not replay it.
    expect(useEditor.getState().printPreset).toBeNull();
    expect(fitButton(c, 'actual').getAttribute('aria-pressed')).toBe('true');
    expect(marginInput(c).value).toBe('0');
    expect(summaryText(c)).toContain('Actual size');
    expect(summaryText(c)).toContain('Margin 0mm');
    expect(summaryText(c)).toContain('· None');
    expect(c.querySelector('#print-prep-body')).not.toBeNull();
    expect(activePageRow(c)?.textContent).toContain('A4');
  });

  it('applies a preset that arrives while the dialog is open', () => {
    const c = mount(null);
    expect(fitButton(c, 'fit').getAttribute('aria-pressed')).toBe('true');
    act(() => { useEditor.setState({ printPreset: SHEET }); });
    expect(useEditor.getState().printPreset).toBeNull();
    expect(fitButton(c, 'actual').getAttribute('aria-pressed')).toBe('true');
    expect(marginInput(c).value).toBe('0');
  });

  it('lists a sheet that is none of the built-ins as a page row of its own', () => {
    const c = mount({ opts: { pageSize: PACKAGE_SHEET_PAGE_ID, pageMm: [190, 277], orientation: 'portrait', fit: 'actual', marginMm: 0 }, prep: { ...defaultPrintPrep } });
    const row = activePageRow(c);
    expect(row?.textContent).toContain('190 × 277 mm');
    expect(row?.textContent).toContain('package sheet');
    expect(summaryText(c)).toContain('190 × 277 mm');
  });
});
