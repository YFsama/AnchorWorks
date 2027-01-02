import { describe, it, expect } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  cutFrameMm, entriesFromZip, identicalPages, imageSize, jobIdFromName, lengthToMm, looksLikePrintCutPackage, parseCutKind,
  parsePrintCutPackage, readCutSvg, type PackageEntry,
  MAX_PACKAGE_PAGES, MAX_PACKAGE_UNPACKED_BYTES, PackageError, saneSheetMm, zipDeclaredSize,
} from '../printCutPackage';

/* ---- fixtures ---- */

/** A stamp-edge label outline the way the packages write it: absolute M/L/A/Z,
 *  scallops as `A0.95 0.95 0 0 0` biting into the label, 1 unit = 1 mm. */
function stampEdgeD(x0: number, y0: number, w: number, h: number, pitch = 1.9071): string {
  const corner: Array<[number, number]> = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h], [x0, y0]];
  let d = `M${x0} ${y0}`;
  for (let e = 0; e < 4; e++) {
    const [ax, ay] = corner[e];
    const [bx, by] = corner[e + 1];
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len, uy = (by - ay) / len;
    const n = Math.floor(len / pitch);
    let px = ax, py = ay;
    for (let i = 0; i < n; i++) {
      px += ux * pitch; py += uy * pitch;
      d += (i % 2 === 0 ? `L${px} ${py}` : `A0.95 0.95 0 0 0 ${px} ${py}`);
    }
    if (Math.hypot(bx - px, by - py) > 1e-9) d += `L${bx} ${by}`;
  }
  return d + 'Z';
}

function cutSvg(layer: string, label: string, paths: Array<{ d: string; id?: string; extra?: string }>, root = 'width="210mm" height="297mm" viewBox="0 0 210 297"'): string {
  const body = paths.map((p) => `<path${p.id ? ` id="${p.id}"` : ''} d="${p.d}" fill="none" stroke="#ff00ff" stroke-width="0.0762"${p.extra ?? ''}/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ${root}>`
    + `<g id="${layer}" inkscape:groupmode="layer" inkscape:label="${label}">${body}</g></svg>`;
}

const FOUR_LABELS = [
  stampEdgeD(23, 9.5, 80, 90), stampEdgeD(107, 9.5, 80, 90), stampEdgeD(23, 103.5, 80, 90), stampEdgeD(107, 103.5, 80, 90),
];

const README = '\ufeffA4  210 × 297 mm，1 页，共 4 张\n成品 80 × 90 mm，邮票边，出血 2 mm。\nPage-001 每页 4 刀，刀线外框 164.00 × 184.00 mm，左 23.00 mm，上 9.50 mm。\n';

/** A PNG header that says 2480×3508 — enough for `imageSize`; no pixels. */
function pngHeader(widthPx: number, heightPx: number, dpi?: number): Uint8Array {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, data: number[]) => [...be(data.length), ...type.split('').map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...be(widthPx), ...be(heightPx), 8, 2, 0, 0, 0]),
    ...(dpi ? chunk('pHYs', [...be(Math.round(dpi / 0.0254)), ...be(Math.round(dpi / 0.0254)), 1]) : []),
    ...chunk('IEND', []),
  ]);
}

function v1Zip(root = 'BL20270102-001-A4-80x90-邮票边-印切包/'): Uint8Array {
  return zipSync({
    [`${root}README.txt`]: strToU8(README),
    [`${root}Print.pdf`]: strToU8('%PDF-1.4'),
    [`${root}Page-001/Print.png`]: pngHeader(2480, 3508),
    [`${root}Page-001/Cut.svg`]: strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d })))),
    [`${root}Page-001/Print-Cut.svg`]: strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d })))),
    [`${root}Page-001/Cut.dxf`]: strToU8('0\nSECTION\n'),
  });
}

const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);

/* ---- tests ---- */

describe('print-cut package — zip entries', () => {
  it('reads the zip and takes a wrapping folder off', () => {
    const entries = entriesFromZip(v1Zip());
    expect(entries.map((e) => e.path)).toEqual([
      'README.txt', 'Print.pdf', 'Page-001/Print.png', 'Page-001/Cut.svg', 'Page-001/Print-Cut.svg', 'Page-001/Cut.dxf',
    ]);
  });

  it('keeps a page folder as the first segment', () => {
    const zip = zipSync({ 'Page-001/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', [{ d: stampEdgeD(0, 0, 80, 90) }])) });
    expect(entriesFromZip(zip).map((e) => e.path)).toEqual(['Page-001/Cut.svg']);
  });
});

describe('readCutSvg — the cut lines of one SVG', () => {
  it('reads the four stamp-edge labels of a CutContour layer at sheet size', () => {
    const res = readCutSvg(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d }))));
    expect(res.rule).toBe('layers');
    expect(res.cuts).toHaveLength(4);
    expect(res.sheetMm).toEqual({ w: 210, h: 297 });
    const first = res.cuts[0];
    expect(first.closed).toBe(true);
    expect(first.kind).toBe('outline');
    const xs = first.points.map((p) => p[0]);
    const ys = first.points.map((p) => p[1]);
    near(Math.min(...xs), 23); near(Math.max(...xs), 103);
    near(Math.min(...ys), 9.5); near(Math.max(...ys), 99.5);
    // The scallops survive as sampled arcs — a plain rectangle would have 5 points.
    expect(first.points.length).toBeGreaterThan(200);
    // Every scallop apex sits 0.95 mm inside the edge it bites.
    const topApex = Math.max(...first.points.filter((p) => p[1] < 11 && p[0] < 30).map((p) => p[1]));
    near(topApex, 10.45, 0.02);
  });

  it('names the kind after the layer: PerfCutContour kisses, CutContour cuts through', () => {
    const d = stampEdgeD(0, 0, 80, 90);
    expect(readCutSvg(cutSvg('PerfCutContour', 'PerfCutContour', [{ d }])).cuts[0].kind).toBe('kiss');
    expect(readCutSvg(cutSvg('CutContour', 'CutContour', [{ d }])).cuts[0].kind).toBe('outline');
    expect(readCutSvg(cutSvg('PerfCut', 'PerfCut', [{ d }])).cuts[0].kind).toBe('perf');
    // The class on the path itself counts too (Anchorworks' own export style).
    const byClass = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><path class="PerfCutContour" d="${d}" fill="none" stroke="#FF00FF"/></svg>`;
    expect(readCutSvg(byClass).cuts[0].kind).toBe('kiss');
  });

  it('lets a README or manifest turn the generic CutContour into a kiss-cut', () => {
    const svg = cutSvg('CutContour', 'CutContour', [{ d: stampEdgeD(0, 0, 80, 90) }]);
    expect(readCutSvg(svg, { throughMeans: 'kiss' }).cuts[0].kind).toBe('kiss');
    // A layer that already says kiss is not touched by the override.
    const kiss = cutSvg('PerfCutContour', 'PerfCutContour', [{ d: stampEdgeD(0, 0, 80, 90) }]);
    expect(readCutSvg(kiss, { throughMeans: 'through' }).cuts[0].kind).toBe('kiss');
  });

  it('never takes shapes out of the Print layer, with or without a cut layer', () => {
    const art = stampEdgeD(0, 0, 80, 90);
    const both = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="210mm" height="297mm" viewBox="0 0 210 297">
      <g id="Print" inkscape:groupmode="layer" inkscape:label="Print">
        <image x="0" y="0" width="210" height="297" xlink:href="data:image/png;base64,AAAA"/>
        <path d="${art}" stroke="#ff00ff" fill="none"/>
      </g>
      <g id="CutContour" inkscape:groupmode="layer" inkscape:label="CutContour"><path id="cut-1" d="${art}" fill="none" stroke="#ff00ff"/></g>
    </svg>`;
    const res = readCutSvg(both);
    expect(res.cuts).toHaveLength(1);
    expect(res.cutIds).toEqual(['cut-1']);
    // Print layer only: nothing to cut, and no fallback invents lines.
    const printOnly = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297">
      <g id="Print"><path d="${art}" stroke="#ff00ff" fill="none"/></g></svg>`;
    expect(readCutSvg(printOnly).rule).toBe('none');
    expect(readCutSvg(printOnly).cuts).toHaveLength(0);
  });

  it('falls back to the magenta strokes, then to every path, when no layer is named', () => {
    const d = stampEdgeD(0, 0, 80, 90);
    const magenta = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><rect x="1" y="1" width="5" height="5" fill="#eee"/><path d="${d}" fill="none" stroke="#FF00FF"/></svg>`;
    const byMagenta = readCutSvg(magenta);
    expect(byMagenta.rule).toBe('magenta');
    expect(byMagenta.cuts).toHaveLength(1);
    const plain = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><path d="${d}" fill="none" stroke="#000"/></svg>`;
    const byAll = readCutSvg(plain, { defaultKind: 'kiss' });
    expect(byAll.rule).toBe('all');
    expect(byAll.cuts[0].kind).toBe('kiss');
  });

  it('applies transforms on the way down and maps the viewBox onto the page', () => {
    const moved = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><g id="CutContour"><g transform="translate(10 20) scale(2)"><path d="M0 0L5 0L5 5Z" fill="none"/></g></g></svg>`;
    const pts = readCutSvg(moved).cuts[0].points;
    expect(pts).toEqual([[10, 20], [20, 20], [20, 30]]);
    // A viewBox in px on an A4 page: the far corner lands on 210 × 297.
    const pxBox = `<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 793.7 1122.5"><g id="CutContour"><path d="M0 0H793.7V1122.5H0Z" fill="none"/></g></svg>`;
    const far = readCutSvg(pxBox).cuts[0].points[2]; // after H (right edge) and V (bottom edge)
    near(far[0], 210, 0.05); near(far[1], 297, 0.05);
    // A rotated square stays 10 mm on a side.
    const rotated = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><g id="CutContour"><rect x="0" y="0" width="10" height="10" transform="rotate(45 5 5)" fill="none"/></g></svg>`;
    const r = readCutSvg(rotated).cuts[0];
    near(r.points[0][0], 5); near(r.points[0][1], 5 - Math.SQRT2 * 5, 0.02);
    expect(r.closed).toBe(true);
  });

  it('reads the basic shapes, rounded corners included', () => {
    const shapes = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 297"><g id="CutContour">
      <polygon points="0,0 10,0 10,10"/><polyline points="20,0 30,0"/><line x1="40" y1="0" x2="50" y2="0"/>
      <circle cx="70" cy="5" r="5"/><ellipse cx="90" cy="5" rx="6" ry="4"/><rect x="100" y="0" width="20" height="10" rx="2"/>
    </g></svg>`;
    const res = readCutSvg(shapes);
    expect(res.cuts).toHaveLength(6);
    expect(res.cuts.map((c) => c.closed)).toEqual([true, false, false, true, true, true]);
    near(res.cuts[3].points[0][0], 65); // circle: leftmost point
    const round = res.cuts[5].points;
    near(Math.min(...round.map((p) => p[0])), 100); near(Math.max(...round.map((p) => p[1])), 10);
    // the sharp corner is cut away: the 2 mm arc passes ~0.59 mm from it, nothing comes within 0.5
    expect(round.some((p) => Math.hypot(p[0] - 100, p[1]) < 0.5)).toBe(false);
  });

  it('rejects what is not SVG', () => {
    expect(() => readCutSvg('<html><body>nope</body></html>')).toThrow();
    expect(() => readCutSvg('this is <not xml')).toThrow();
  });
});

describe('lengthToMm / parseCutKind / jobIdFromName / imageSize', () => {
  it('converts every unit to mm', () => {
    near(lengthToMm('210mm')!, 210);
    near(lengthToMm('21cm')!, 210);
    near(lengthToMm('8.2677in')!, 210, 0.01);
    near(lengthToMm('595.28pt')!, 210, 0.01);
    near(lengthToMm('793.7')!, 210, 0.01);
    near(lengthToMm('793.7px')!, 210, 0.01);
    expect(lengthToMm('50%')).toBeUndefined();
    expect(lengthToMm(null)).toBeUndefined();
  });

  it('parses cut kinds and job ids', () => {
    expect(parseCutKind('Kiss')).toBe('kiss');
    expect(parseCutKind('halfcut')).toBe('kiss');
    expect(parseCutKind('through')).toBe('through');
    expect(parseCutKind('perf')).toBe('perf');
    expect(parseCutKind('banana')).toBeUndefined();
    expect(jobIdFromName('BL20270102-001-A4-80x90-邮票边-印切包.zip')).toBe('BL20270102-001');
    expect(jobIdFromName('C:\\Users\\YF\\Downloads\\BL20270102-001.zip')).toBe('BL20270102-001');
  });

  it('reads PNG size and its embedded DPI', () => {
    expect(imageSize(pngHeader(2480, 3508), 'image/png')).toEqual({ widthPx: 2480, heightPx: 3508, dpi: undefined });
    expect(imageSize(pngHeader(2480, 3508, 300), 'image/png')?.dpi).toBe(300);
    expect(imageSize(pngHeader(10, 10), 'image/jpeg')).toBeUndefined();
  });
});

describe('parsePrintCutPackage — v1 (README.txt, no manifest)', () => {
  it('reads the sheet, the four kiss-cut labels and the print bitmap', () => {
    const pkg = parsePrintCutPackage(entriesFromZip(v1Zip()), { name: 'BL20270102-001-A4-80x90-邮票边-印切包.zip' });
    expect(pkg.format).toBe('inferred');
    expect(pkg.jobId).toBe('BL20270102-001');
    expect(pkg.sheet).toEqual({ w: 210, h: 297 });
    expect(pkg.cutKind).toBe('kiss'); // README says 邮票边
    expect(pkg.item).toEqual({ w: 80, h: 90, bleed: 2 });
    expect(pkg.pages).toHaveLength(1);
    const page = pkg.pages[0];
    expect(page.page).toBe(1);
    expect(page.dir).toBe('Page-001');
    expect(page.cutFile).toBe('Page-001/Cut.svg');
    expect(page.print?.file).toBe('Page-001/Print.png');
    expect(page.print?.widthPx).toBe(2480);
    expect(page.print?.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(page.cuts).toHaveLength(4);
    expect(page.cuts.every((c) => c.kind === 'kiss' && c.closed)).toBe(true);
    expect(page.items.map((it) => it.box)).toEqual([
      { x: 23, y: 9.5, w: 80, h: 90 }, { x: 107, y: 9.5, w: 80, h: 90 }, { x: 23, y: 103.5, w: 80, h: 90 }, { x: 107, y: 103.5, w: 80, h: 90 },
    ].map((b) => ({ x: expect.closeTo(b.x, 3), y: expect.closeTo(b.y, 3), w: expect.closeTo(b.w, 3), h: expect.closeTo(b.h, 3) })));
    expect(pkg.notes.map((n) => n.key)).toContain('README calls this a half-cut — the cut lines are kiss-cuts.');
    // The frame the README states, measured off the lines themselves.
    const frame = cutFrameMm(page.cuts, pkg.sheet)!;
    near(frame.left, 23); near(frame.top, 9.5); near(frame.right, 23); near(frame.bottom, 103.5);
    near(frame.frame.w, 164); near(frame.frame.h, 184);
    expect(identicalPages(pkg)).toBe(1);
  });

  it('reads loose files with no folders as one page', () => {
    const entries: PackageEntry[] = [
      { path: 'Print.png', data: pngHeader(2480, 3508) },
      { path: 'Cut.svg', data: strToU8(cutSvg('PerfCutContour', 'PerfCutContour', FOUR_LABELS.map((d) => ({ d })))) },
      { path: 'notes.txt', data: strToU8('ignore me') },
    ];
    const pkg = parsePrintCutPackage(entries, { name: 'Downloads' });
    expect(pkg.pages).toHaveLength(1);
    expect(pkg.pages[0].dir).toBe('');
    expect(pkg.pages[0].cuts).toHaveLength(4);
    expect(pkg.pages[0].cuts[0].kind).toBe('kiss');
    expect(pkg.sheet).toEqual({ w: 210, h: 297 }); // from the SVG root
  });

  it('reads a cut-only package — no bitmap at all', () => {
    const entries: PackageEntry[] = [{ path: 'Page-001/Cut.svg', data: strToU8(cutSvg('CutContour', 'CutContour', [{ d: stampEdgeD(10, 10, 80, 90) }])) }];
    const pkg = parsePrintCutPackage(entries, { name: 'cut-only' });
    expect(pkg.pages[0].print).toBeUndefined();
    expect(pkg.pages[0].cuts).toHaveLength(1);
    expect(pkg.pages[0].cuts[0].kind).toBe('outline');
    expect(pkg.notes.map((n) => n.key)).toContain('The package carries no print artwork — only the cut lines were read.');
    expect(pkg.notes.map((n) => n.key)).not.toContain('Sheet size not stated — assumed {w} × {h} mm.'); // the SVG root states it
  });

  it('spreads shared folders over the pages the README counts', () => {
    // 3 pages, two layouts: the first folder covers pages 1–2, the last page has 2 labels.
    const readme = 'A4  210 × 297 mm，3 页，共 10 张\n成品 80 × 90 mm，出血 2 mm。';
    const zip = zipSync({
      'README.txt': strToU8(readme),
      'Page-001/Print.png': pngHeader(2480, 3508),
      'Page-001/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d })))),
      'Page-003/Print.png': pngHeader(2480, 3508),
      'Page-003/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.slice(0, 2).map((d) => ({ d })))),
    });
    const pkg = parsePrintCutPackage(entriesFromZip(zip), { name: 'x.zip' });
    expect(pkg.pages.map((p) => `${p.page}:${p.dir}`)).toEqual(['1:Page-001', '2:Page-001', '3:Page-003']);
    expect(pkg.pages[2].cuts).toHaveLength(2);
    expect(pkg.pages[0].cuts).toHaveLength(4);
    expect(identicalPages(pkg)).toBe(0);
    expect(pkg.notes.map((n) => n.key)).toContain('Page {a} shares its files with page {b}.');
  });
});

describe('parsePrintCutPackage — v2 (manifest.json)', () => {
  const manifest = {
    format: 'print-cut-package',
    version: 2,
    job: { id: 'BL20270102-001' },
    sheet: { widthMm: 210, heightMm: 297 },
    print: { dpi: 300, colorSpace: 'sRGB' },
    cutKind: 'kiss',
    bleedMm: 2,
    pages: [{
      page: 1,
      print: 'Page-001/Print.png',
      cut: 'Page-001/Cut.svg',
      items: [
        { id: 'item-1', pathId: 'cut-1', box: { x: 23, y: 9.5, w: 80, h: 90 } },
        { id: 'item-2', pathId: 'cut-2', box: { x: 107, y: 9.5, w: 80, h: 90 }, cutKind: 'through' },
        { id: 'item-3', pathId: 'cut-3', box: { x: 23, y: 103.5, w: 80, h: 90 } },
        { id: 'item-4', pathId: 'cut-4', box: { x: 107, y: 103.5, w: 80, h: 90 } },
      ],
    }],
  };

  it('takes the manifest as authoritative', () => {
    const zip = zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'Page-001/Print.png': pngHeader(2480, 3508, 300),
      'Page-001/Cut.svg': strToU8(cutSvg('PerfCutContour', 'PerfCutContour', FOUR_LABELS.map((d, i) => ({ d, id: `cut-${i + 1}` })))),
    });
    const pkg = parsePrintCutPackage(entriesFromZip(zip), { name: 'pkg.zip' });
    expect(pkg.format).toBe('manifest');
    expect(pkg.jobId).toBe('BL20270102-001');
    expect(pkg.dpi).toBe(300);
    expect(pkg.cutKind).toBe('kiss');
    expect(pkg.item).toEqual({ w: 80, h: 90, bleed: 2 });
    expect(pkg.notes).toEqual([]);
    const page = pkg.pages[0];
    expect(page.cutIds).toEqual(['cut-1', 'cut-2', 'cut-3', 'cut-4']);
    expect(page.items.map((it) => it.id)).toEqual(['item-1', 'item-2', 'item-3', 'item-4']);
    // The manifest's kiss-cut turns a layer still named CutContour into kiss-cuts
    // (item-2 keeps its own through-cut either way)…
    const zipThru = zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      'Page-001/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d, i) => ({ d, id: `cut-${i + 1}` })))),
    });
    expect(parsePrintCutPackage(entriesFromZip(zipThru), { name: 'pkg.zip' }).pages[0].cuts.map((c) => c.kind))
      .toEqual(['kiss', 'outline', 'kiss', 'kiss']);
    // …and an item's own kind wins: item-2 cuts through.
    expect(page.cuts.map((c) => c.kind)).toEqual(['kiss', 'outline', 'kiss', 'kiss']);
  });

  it('falls back to the folder layout when the manifest lists no usable page', () => {
    const zip = zipSync({
      'manifest.json': strToU8(JSON.stringify({ ...manifest, pages: [{ page: 1, cut: 'missing.svg' }] })),
      'README.txt': strToU8(README),
      'Page-001/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d })))),
    });
    const pkg = parsePrintCutPackage(entriesFromZip(zip), { name: 'pkg.zip' });
    expect(pkg.format).toBe('manifest');
    expect(pkg.sheet).toEqual({ w: 210, h: 297 });
    expect(pkg.jobId).toBe('BL20270102-001');
    expect(pkg.pages[0].cuts).toHaveLength(4);
  });

  it('ignores a manifest that is not a print-cut package', () => {
    const zip = zipSync({
      'manifest.json': strToU8('{"name": "web-manifest"}'),
      'README.txt': strToU8(README),
      'Page-001/Cut.svg': strToU8(cutSvg('CutContour', 'CutContour', [{ d: stampEdgeD(23, 9.5, 80, 90) }])),
    });
    expect(parsePrintCutPackage(entriesFromZip(zip), { name: 'x.zip' }).format).toBe('inferred');
  });
});

describe('looksLikePrintCutPackage — what a drop is', () => {
  it('knows the package by its file names', () => {
    expect(looksLikePrintCutPackage(['Page-001/Print.png', 'Page-001/Cut.svg'])).toBe(true);
    expect(looksLikePrintCutPackage(['Page-001/Print-Cut.svg'])).toBe(true);
    expect(looksLikePrintCutPackage(['Page-001/Cut.svg'])).toBe(true); // cut-only
    expect(looksLikePrintCutPackage(['README.txt', 'Page-001/Print.png', 'Page-001/Cut.svg', 'Print.pdf'])).toBe(true);
    expect(looksLikePrintCutPackage(['manifest.json', 'Page-001/Print.png'])).toBe(true);
    expect(looksLikePrintCutPackage(['Page-001/PRINT.PNG', 'Page-001/Cut.DXF'])).toBe(true);
  });

  it('leaves ordinary drops alone', () => {
    expect(looksLikePrintCutPackage(['Print.png'])).toBe(false);
    expect(looksLikePrintCutPackage(['Cut.svg', 'logo.png'])).toBe(false); // that image is not the sheet
    expect(looksLikePrintCutPackage(['README.txt'])).toBe(false);
    expect(looksLikePrintCutPackage(['design.svg', 'photo.jpg'])).toBe(false);
    expect(looksLikePrintCutPackage([])).toBe(false);
  });
});

describe('sheetPageSize — the Print dialog page for a sheet', () => {
  it('maps a built-in sheet to its page id and orientation', async () => {
    const { sheetPageSize } = await import('../printCutPackageImport');
    expect(sheetPageSize({ w: 210, h: 297 })).toEqual({ pageSize: 'A4', orientation: 'portrait' });
    expect(sheetPageSize({ w: 297, h: 210 })).toEqual({ pageSize: 'A4', orientation: 'landscape' });
    expect(sheetPageSize({ w: 216, h: 279 })).toEqual({ pageSize: 'Letter', orientation: 'portrait' });
    // 0.3 mm of rounding on an A4 does not make it a custom page.
    expect(sheetPageSize({ w: 210.3, h: 297.2 }).pageSize).toBe('A4');
  });

  it('gives any other sheet a page of its own that carries its millimetres', async () => {
    const { sheetPageSize } = await import('../printCutPackageImport');
    expect(sheetPageSize({ w: 190, h: 277 })).toEqual({ pageSize: 'print-cut-sheet', pageMm: [190, 277], orientation: 'portrait' });
    expect(sheetPageSize({ w: 385, h: 215 })).toEqual({ pageSize: 'print-cut-sheet', pageMm: [385, 215], orientation: 'landscape' });
  });
});

describe('what a hostile or mistyped package cannot do', () => {
  const u32 = (b: Uint8Array, o: number) => b[o]! + b[o + 1]! * 0x100 + b[o + 2]! * 0x1_0000 + b[o + 3]! * 0x100_0000;
  const putU32 = (b: Uint8Array, o: number, v: number) => b.set([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255], o);
  const onePage = (files: Record<string, Uint8Array>) => entriesFromZip(zipSync(files));
  const cut = () => cutSvg('CutContour', 'CutContour', FOUR_LABELS.map((d) => ({ d })));

  it('refuses a zip that declares more than the cap, before inflating a byte of it', () => {
    const zip = v1Zip();
    expect(zipDeclaredSize(zip)!.valueOf()).toBeGreaterThan(1000);
    expect(zipDeclaredSize(zip)!.valueOf()).toBeLessThan(1024 * 1024);
    // Only the central directory is rewritten: the first entry claims the whole cap and one byte more.
    const bombed = Uint8Array.from(zip);
    let eocd = -1;
    for (let o = bombed.length - 22; o >= 0; o--) if (u32(bombed, o) === 0x0605_4b50) { eocd = o; break; }
    expect(eocd).toBeGreaterThan(0);
    const entry = u32(bombed, eocd + 16);
    expect(u32(bombed, entry)).toBe(0x0201_4b50);
    putU32(bombed, entry + 24, MAX_PACKAGE_UNPACKED_BYTES + 1);
    expect(zipDeclaredSize(bombed)!.valueOf()).toBeGreaterThan(MAX_PACKAGE_UNPACKED_BYTES);
    expect(() => entriesFromZip(bombed)).toThrow(PackageError);
    let thrown: unknown;
    try { entriesFromZip(bombed); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(PackageError);
    // The message is an i18n key with its numbers — the importer toasts it as is.
    expect((thrown as PackageError).key).toBe('The zip unpacks to {mb} MB — a package may hold {max} MB at most.');
    expect((thrown as PackageError).params).toEqual({ mb: 513, max: 512 });
    // The untouched zip reads as before.
    expect(entriesFromZip(zip).length).toBeGreaterThan(2);
  });

  it('leaves an archive it cannot walk to the unzipper', () => {
    expect(zipDeclaredSize(Uint8Array.of(1, 2, 3))).toBeNull();
    expect(zipDeclaredSize(strToU8('not a zip at all, however long it is written out here'))).toBeNull();
    expect(() => entriesFromZip(Uint8Array.of(1, 2, 3))).toThrow();
  });

  it('caps the pages a README counts, and says so', () => {
    const pkg = parsePrintCutPackage(onePage({ 'README.txt': strToU8(README.replace('1 页', '5000 页')), 'Page-001/Print.png': pngHeader(2480, 3508), 'Page-001/Cut.svg': strToU8(cut()) }), { name: 'x.zip' });
    expect(pkg.pages).toHaveLength(MAX_PACKAGE_PAGES);
    expect(pkg.pages[MAX_PACKAGE_PAGES - 1]!.page).toBe(MAX_PACKAGE_PAGES);
    expect(pkg.notes.map((n) => n.key)).toContain('README counts {n} pages — only the first {max} were read.');
    // A sane count is untouched.
    const sane = parsePrintCutPackage(onePage({ 'README.txt': strToU8(README.replace('1 页', '12 页')), 'Page-001/Print.png': pngHeader(2480, 3508), 'Page-001/Cut.svg': strToU8(cut()) }), { name: 'x.zip' });
    expect(sane.pages).toHaveLength(12);
    expect(sane.notes.map((n) => n.key)).not.toContain('README counts {n} pages — only the first {max} were read.');
  });

  it('takes a sheet the manifest or README cannot mean as not stated', () => {
    expect(saneSheetMm(210, 297)).toEqual({ w: 210, h: 297 });
    expect(saneSheetMm(1200, 80)).toEqual({ w: 1200, h: 80 });
    for (const [w, h] of [[0, 297], [-210, 297], [1e9, 297], [9.9, 297], [NaN, 297], [undefined, 297]] as Array<[number | undefined, number]>) {
      expect(saneSheetMm(w, h), `${w} × ${h}`).toBeUndefined();
    }
    const manifest = { format: 'print-cut-package', sheet: { widthMm: 0, heightMm: -5 }, pages: [{ page: 1, print: 'Page-001/Print.png', cut: 'Page-001/Cut.svg' }] };
    const pkg = parsePrintCutPackage(onePage({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'Page-001/Print.png': pngHeader(2480, 3508), 'Page-001/Cut.svg': strToU8(cut()) }), { name: 'm.zip' });
    expect(pkg.format).toBe('manifest');
    expect(pkg.sheet).toEqual({ w: 210, h: 297 });
    // A README sheet that cannot be meant falls back to what the SVG declares; when that is mad too, to A4 — with the note.
    const svgMad = cutSvg('CutContour', 'CutContour', [{ d: 'M1 1L20 1L20 20L1 20Z' }], 'width="99999mm" height="5mm" viewBox="0 0 10 10"');
    const insane = parsePrintCutPackage(onePage({ 'README.txt': strToU8('A4  0 × 297 mm，1 页\n'), 'Page-001/Print.png': pngHeader(2480, 3508), 'Page-001/Cut.svg': strToU8(svgMad) }), { name: 'r.zip' });
    expect(insane.sheet).toEqual({ w: 210, h: 297 });
    expect(insane.notes.map((n) => n.key)).toContain('Sheet size not stated — assumed {w} × {h} mm.');
    const svgFine = cutSvg('CutContour', 'CutContour', [{ d: 'M1 1L20 1L20 20L1 20Z' }], 'width="330mm" height="1200mm" viewBox="0 0 330 1200"');
    const fromSvg = parsePrintCutPackage(onePage({ 'README.txt': strToU8('A4  0 × 297 mm，1 页\n'), 'Page-001/Print.png': pngHeader(2480, 3508), 'Page-001/Cut.svg': strToU8(svgFine) }), { name: 'r.zip' });
    expect(fromSvg.sheet).toEqual({ w: 330, h: 1200 });
    expect(fromSvg.notes.map((n) => n.key)).not.toContain('Sheet size not stated — assumed {w} × {h} mm.');
  });
});
