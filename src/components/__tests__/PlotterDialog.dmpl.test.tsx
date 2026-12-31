import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlotterDialog } from '../PlotterDialog';
import { useEditor, type CutPath } from '../../store/editor';

/**
 * The DM-PL machine command type in the dialog: the fourth option, the
 * "not run on a real board yet" notice that goes with it, the summary label,
 * and the job text on the Code tab (the generator itself is covered by
 * src/lib/__tests__/dmpl.test.ts).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let roots: Root[];

function mountDialog(): HTMLDivElement {
  const container = document.createElement('div');
  host.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    useEditor.setState({ showPlotter: true });
    root.render(<PlotterDialog />);
  });
  return container;
}

function openPlotterTab(c: HTMLElement, id: 'machine' | 'cut' | 'output'): void {
  const btn = c.querySelector<HTMLButtonElement>(`#plotter-tab-${id}`)!;
  if (btn.getAttribute('aria-selected') !== 'true') click(btn);
}

/** A 100 × 60 mm rectangle cut path (CutPath coords are mm). Cut paths
 *  route the job through the cut-path branch — the canvas-SVG fallback needs
 *  DOMMatrix, which jsdom lacks. */
function rectCutPath(): CutPath {
  return {
    id: 'test-rect',
    points: [[10, 10], [110, 10], [110, 70], [10, 70], [10, 10]],
    closed: true,
    kind: 'outline',
  };
}

const dialectButton = (c: HTMLElement, value: string) =>
  c.querySelector<HTMLButtonElement>(`div[aria-label="Cutter dialect"] button[data-value="${value}"]`)!;

const notice = (c: HTMLElement) => c.querySelector('[data-testid="plotter-dmpl-notice"]')?.textContent ?? '';

const summaryText = (c: HTMLElement) =>
  Array.from(c.querySelectorAll('span')).find(s => s.textContent?.includes('Ready to output'))?.parentElement?.textContent ?? '';

function click(el: Element): void {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  roots = [];
  window.localStorage.clear();
  useEditor.setState({ cutPaths: [], showPlotter: false });
});

afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  host.remove();
});

describe('PlotterDialog — the DM-PL command type', () => {
  it('is the fourth option; choosing it shows the unverified notice and the summary says DM-PL', () => {
    const c = mountDialog();
    openPlotterTab(c, 'machine');
    expect(c.querySelectorAll('div[aria-label="Cutter dialect"] button')).toHaveLength(4);
    expect(notice(c)).toBe('');

    click(dialectButton(c, 'dmpl'));
    expect(dialectButton(c, 'dmpl').getAttribute('aria-pressed')).toBe('true');
    expect(notice(c)).toMatch(/has not run on a real board yet/);
    openPlotterTab(c, 'cut');
    expect(summaryText(c)).toContain('DM-PL');

    openPlotterTab(c, 'machine');
    click(dialectButton(c, 'roland-camm'));
    expect(notice(c)).toBe('');
  });

  it('the Code tab shows DM/PL — the header, U moves, the end — and no HP-GL statement', () => {
    useEditor.setState({ cutPaths: [rectCutPath()] });
    const c = mountDialog();
    openPlotterTab(c, 'machine');
    click(dialectButton(c, 'dmpl'));
    openPlotterTab(c, 'output');
    click(c.querySelector('#plotter-preview-tab-code')!);
    // The code lives in the output pane's raw view (no stable id on the node).
    const code = c.querySelector('[data-plotter-pane="output"]')?.textContent ?? '';
    // Job placement puts the rectangle's corner on the origin; four 0.025 mm
    // steps close it (the cut direction is the optimiser's choice).
    expect(code).toContain(';:H A L0 ECN');
    expect(code).toMatch(/;:H A L0 ECN\s*U 0,0\s*D [-\d,]+\s*D [-\d,]+\s*D [-\d,]+\s*D 0,0\s*U 0,0\s*@/);
    expect(code).toContain('4 pen-down moves');
    expect(code).not.toMatch(/IN;|PU;|PD|SP1|FS\d|VS\d/);
  });
});
