import { beforeEach, describe, expect, it, vi } from 'vitest';
import { printCanvas, renderPrintPageSvg, type PrintPlacement } from '../printer';
import type { PrintOptions } from '../printPage';
import { defaultPrintPrep, type PrintPrep } from '../printPrep';

/**
 * renderPrintPageSvg / printCanvas — the page SVG every print sends.
 *
 * The artwork goes into an inner <svg> with an explicit x / y / width /
 * height and the document's viewBox. That is the whole fix for the prep
 * path printing the canvas unscaled at 1 px = 1 mm: the old viewBox-less
 * wrapper with preserveAspectRatio scaled nothing. A browser probe (see
 * tests/e2e/print-layout.spec.ts) pins the rendered rectangles; this file
 * pins the markup they are built from.
 *
 * ../io is scripted to return a fixed fabric export (800 × 600 px) so the
 * numbers under test are the same ones printLayout.test.ts derives.
 */

const DOC = `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="800" height="600" viewBox="0 0 800 600" xml:space="preserve"><desc>Created with Fabric.js 7.4.0</desc><defs></defs><g><rect style="fill: rgb(255,0,0);" x="0" y="0" width="800" height="600"/></g></svg>`;

vi.mock('../io', () => ({ exportSVG: () => DOC }));

const native = vi.hoisted(() => ({ tauri: false }));

vi.mock('../runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runtime')>();
  return {
    ...actual,
    isTauri: (): boolean => native.tauri,
    callNative: async <T>(_cmd: string, _args: unknown, webFallback: () => Promise<T> | T): Promise<T> => webFallback(),
  };
});

const A4: PrintOptions = { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 };
const CROP: PrintPrep = { ...defaultPrintPrep, cropMarks: true };

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

beforeEach(() => {
  native.tauri = false;
  document.body.querySelectorAll('iframe').forEach((f) => f.remove());
});

describe('renderPrintPageSvg', () => {
  it('re-roots the canvas SVG in a <g> inside an explicitly placed, sized <svg> carrying the viewBox', () => {
    const svg = renderPrintPageSvg(DOC, A4, CROP);
    expect(count(svg, '<svg')).toBe(3); // root + clipping box + artwork
    expect(svg).not.toContain('<?xml');
    expect(svg).not.toContain('<!DOCTYPE');
    // the artwork: 800 × 600 fitted into the 210 × 297 trim box → 210 × 157.5, letterboxed 69.75 mm down
    expect(svg).toContain('<svg x="0" y="69.75" width="210" height="157.5" viewBox="0 0 800 600">');
    // … and the canvas markup inside, stripped of its own <svg> element
    expect(svg).toContain('<g xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xml:space="preserve"><desc>Created with Fabric.js 7.4.0</desc>');
    // … the canvas's own <g>, then the re-rooting one, then the artwork <svg>
    // and the clipping box, with the marks following the box
    expect(svg).toContain('<rect style="fill: rgb(255,0,0);" x="0" y="0" width="800" height="600"/></g></g></svg></svg><g transform="translate(12 12)">');
  });

  it('with prep the root is the grown sheet, the clipping box is the trim box, the marks sit on it', () => {
    const svg = renderPrintPageSvg(DOC, A4, CROP);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="234mm" height="321mm" viewBox="0 0 234 321">')).toBe(true);
    expect(svg).toContain('<svg x="12" y="12" width="210" height="297" overflow="hidden">');
    // the crop marks are drawn around the trim box in trim-box coordinates
    expect(svg).toContain('<g transform="translate(12 12)">');
    expect(svg).toContain('<line x1="-8" y1="0" x2="-3" y2="0"');
  });

  it('without prep the root covers the page inside its margins and there are no marks', () => {
    const svg = renderPrintPageSvg(DOC, A4);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="190mm" height="277mm" viewBox="0 0 190 277">')).toBe(true);
    expect(svg).toContain('<svg x="0" y="0" width="190" height="277" overflow="hidden">');
    // 800 × 600 fitted into 190 × 277 → 190 × 142.5, 67.25 mm down
    expect(svg).toContain('<svg x="0" y="67.25" width="190" height="142.5" viewBox="0 0 800 600">');
    expect(svg).not.toContain('<line');
  });

  it('fill grows past the box (it clips); actual is 1:1 and centred', () => {
    const fill = renderPrintPageSvg(DOC, { ...A4, fit: 'fill' }, CROP);
    // 297 / 600 = 0.495 mm per px → 396 × 297, 93 mm off each side
    expect(fill).toContain('<svg x="-93" y="0" width="396" height="297" viewBox="0 0 800 600">');
    const actual = renderPrintPageSvg(DOC, { ...A4, fit: 'actual' }, CROP);
    // 96 px to the inch: 211.6667 × 158.75, centred in the 210 × 297 trim box
    expect(actual).toContain('<svg x="-0.8333" y="69.125" width="211.6667" height="158.75" viewBox="0 0 800 600">');
  });

  it('follows a profile-defined page', () => {
    const roll: PrintOptions = { ...A4, pageSize: 'paper-610', pageMm: [610, 1000], marginMm: 0 };
    const svg = renderPrintPageSvg(DOC, roll);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="610mm" height="1000mm" viewBox="0 0 610 1000">')).toBe(true);
    // 800 px wide is the limiting side: 610 / 800 → 610 × 457.5, centred
    expect(svg).toContain('<svg x="0" y="271.25" width="610" height="457.5" viewBox="0 0 800 600">');
  });

  it('embeds a document with no measurable size as it is', () => {
    const bare = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>';
    const svg = renderPrintPageSvg(bare, A4, CROP);
    expect(svg).toContain(bare);
    expect(count(svg, '<svg')).toBe(3);
  });
});

describe('printCanvas', () => {
  function lastIframeHtml(): string {
    const iframe = document.body.querySelector('iframe');
    expect(iframe).not.toBeNull();
    const html = iframe!.contentDocument!.documentElement.outerHTML;
    iframe!.remove();
    return html;
  }

  it('with prep: the grown sheet as @page with no margin, and what it placed', () => {
    const placed = printCanvas(A4, CROP);
    const html = lastIframeHtml();
    expect(html).toContain('@page { size: 234mm 321mm; margin: 0; marks: crop; }');
    expect(html).toContain('.page { width: 234mm; height: 321mm; }');
    // scoped to the root: no engine's CSS sizing reaches the nested viewports
    expect(html).toContain('.page > svg { display: block; width: 100%; height: 100%; }');
    expect(html).not.toMatch(/\n\s*svg \{ display/);
    expect(html).toContain('<svg x="0" y="69.75" width="210" height="157.5" viewBox="0 0 800 600">');
    const expected: PrintPlacement = {
      viewBox: { x: 0, y: 0, w: 800, h: 600 },
      layout: {
        sheet: { w: 234, h: 321 },
        box: { x: 12, y: 12, w: 210, h: 297 },
        art: { x: 12, y: 81.75, w: 210, h: 157.5 },
        scale: 210 / 800,
      },
    };
    expect(placed).toEqual(expected);
  });

  it('without prep: the page keeps its margin in @page, the artwork is placed inside the box', () => {
    const placed = printCanvas({ ...A4, marginMm: 5 });
    const html = lastIframeHtml();
    expect(html).toContain('@page { size: 210mm 297mm; margin: 5mm; }');
    expect(html).toContain('.page { width: 200mm; height: 287mm; }');
    // the page div starts at the margin, so the artwork counts from the box corner
    expect(html).toContain('<svg x="0" y="68.5" width="200" height="150" viewBox="0 0 800 600">');
    expect(placed!.layout.box).toEqual({ x: 5, y: 5, w: 200, h: 287 });
    expect(placed!.layout.art).toEqual({ x: 5, y: 73.5, w: 200, h: 150 });
  });

  it('leaves the box empty for a document with no size', () => {
    const html = renderPrintPageSvg('', A4, CROP);
    expect(html).toContain('<svg x="12" y="12" width="210" height="297" overflow="hidden"></svg>');
  });
});
