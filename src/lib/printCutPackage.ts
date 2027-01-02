/**
 * Print-cut package reader — the "印切包" a design pipeline hands over for
 * print then cut: sheets of artwork plus the cut lines that match them.
 *
 * A package is a zip (or the files out of one) laid out as
 *
 *   manifest.json            optional, machine-readable (format v2)
 *   README.txt               optional, the same facts in a sentence
 *   Page-001/Print.png       the artwork, one bitmap per page
 *   Page-001/Cut.svg         the cut lines, 1 user unit = 1 mm, sheet origin
 *   Page-001/Print-Cut.svg   both as Inkscape layers, for people
 *
 * Everything here is pure reading — no canvas, no store — so it runs in a
 * test the way it runs in the app. `printCutPackageImport.ts` places what
 * this module reads.
 *
 * With a manifest the manifest is authoritative. Without one the package is
 * inferred from README.txt and the SVG conventions — the "v1" packages
 * shipped before the manifest existed.
 */

import { unzipSync } from 'fflate';
import { flattenSvgPath } from './cutContour';
import type { CutPath } from '../store/editor';

/** How a cut line is meant to be cut. `through` → CutPath 'outline'. */
export type PackageCutKind = 'through' | 'kiss' | 'perf';

/** A box in sheet millimetres — origin at the sheet's top-left, y down. */
export interface MmBox { x: number; y: number; w: number; h: number }

export interface PackageItem {
  id?: string;
  /** `id` of the SVG element the item's cut line came from. */
  pathId?: string;
  /** Finished (trimmed) box on the sheet. */
  box?: MmBox;
  cutKind?: PackageCutKind;
}

export interface PackagePrint {
  file: string;
  dataUrl: string;
  widthPx?: number;
  heightPx?: number;
}

export interface PackagePage {
  /** 1-based. */
  page: number;
  /** Folder the page's files live in, '' for the package root. */
  dir: string;
  print?: PackagePrint;
  cutFile?: string;
  /** Cut lines in sheet mm — CutPath space once the sheet sits at the
   *  document origin. */
  cuts: CutPath[];
  /** `cuts[i]` came from the SVG element with this id ('' when none). */
  cutIds: string[];
  items: PackageItem[];
  /** The page the cut SVG declares on its root element, when it does. */
  svgSheetMm?: { w: number; h: number };
}

/** What had to be guessed, as i18n keys with their parameters. */
export type PackageNoteKey =
  | 'No manifest.json — the package was read from README.txt and the SVG.'
  | 'Page {a} shares its files with page {b}.'
  | 'The package carries no print artwork — only the cut lines were read.'
  | 'Sheet size not stated — assumed {w} × {h} mm.'
  | 'No CutContour layer — the magenta-stroked paths were taken as the cut lines.'
  | 'No CutContour layer — every path in {file} was taken as a cut line.'
  | 'README calls this a half-cut — the cut lines are kiss-cuts.'
  | 'README counts {n} pages — only the first {max} were read.';

export interface PackageNote { key: PackageNoteKey; params?: Record<string, string | number> }

export interface PrintCutPackage {
  /** The zip's name, or the folder the files came out of. */
  name: string;
  format: 'manifest' | 'inferred';
  jobId?: string;
  /** Sheet in millimetres, as the artwork is laid out. */
  sheet: { w: number; h: number };
  /** Finished label size when the package says. */
  item?: { w: number; h: number; bleed: number };
  /** Cut kind for lines the SVG does not name. */
  cutKind: PackageCutKind;
  dpi?: number;
  pages: PackagePage[];
  notes: PackageNote[];
}

/** One file of a package: its path inside the package and its bytes. */
export interface PackageEntry { path: string; data: Uint8Array }

/** How far the cut lines stay clear of each sheet edge. */
export interface SheetMargins { left: number; top: number; right: number; bottom: number; frame: MmBox }

/** Chord error the SVG curves are sampled to, in sheet mm — a fifth of a
 *  blade's width, invisible on a cut edge, and ~8 points per stamp scallop. */
export const PACKAGE_CURVE_TOLERANCE_MM = 0.02;

const DEFAULT_SHEET = { w: 210, h: 297 };

const KIND_TO_CUT_PATH: Record<PackageCutKind, CutPath['kind']> = { through: 'outline', kiss: 'kiss', perf: 'perf' };

export function parseCutKind(value: unknown): PackageCutKind | undefined {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (v === 'through' || v === 'thru' || v === 'die' || v === 'cut') return 'through';
  if (v === 'kiss' || v === 'half' || v === 'halfcut' || v === 'kisscut') return 'kiss';
  if (v === 'perf' || v === 'perforate' || v === 'perforation') return 'perf';
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Entries                                                             */
/* ------------------------------------------------------------------ */

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\.\/+/, '');
}

/** What a package may unpack to. A printed sheet is a few megabytes; a zip
 *  that claims to unpack to gigabytes is a bomb or a mistake, and inflating
 *  it on the window's thread would freeze the app. */
export const MAX_PACKAGE_UNPACKED_BYTES = 512 * 1024 * 1024;

/**
 * The size the zip says all its files unpack to, read off the central
 * directory before anything is inflated. Null when the directory cannot be
 * walked (a damaged or zip64 archive) — `unzipSync` then has its own say.
 */
export function zipDeclaredSize(bytes: Uint8Array): number | null {
  const u32 = (o: number) => bytes[o]! + bytes[o + 1]! * 0x100 + bytes[o + 2]! * 0x1_0000 + bytes[o + 3]! * 0x100_0000;
  const u16 = (o: number) => bytes[o]! + bytes[o + 1]! * 0x100;
  const sig = (o: number, s: number) => u32(o) === s;
  // The end-of-central-directory record sits at the end, behind a comment of at most 65,535 bytes.
  let eocd = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 22 - 65_535); o--) {
    if (sig(o, 0x0605_4b50)) { eocd = o; break; }
  }
  if (eocd < 0) return null;
  const count = u16(eocd + 10);
  let at = u32(eocd + 16);
  if (at + 46 > eocd) return null;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > eocd || !sig(at, 0x0201_4b50)) return null;
    const size = u32(at + 24);
    // 0xFFFFFFFF is zip64's "see the extra field" — past any cap here.
    if (size === 0xffff_ffff) return Number.MAX_SAFE_INTEGER;
    total += size;
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32);
  }
  return total;
}

/** Read a zip into package entries. Throws on a damaged archive, and on one
 *  that would unpack to more than `MAX_PACKAGE_UNPACKED_BYTES`. */
export function entriesFromZip(bytes: Uint8Array): PackageEntry[] {
  const declared = zipDeclaredSize(bytes);
  if (declared !== null && declared > MAX_PACKAGE_UNPACKED_BYTES) {
    throw new PackageError('The zip unpacks to {mb} MB — a package may hold {max} MB at most.', { mb: Math.ceil(declared / (1024 * 1024)), max: Math.round(MAX_PACKAGE_UNPACKED_BYTES / (1024 * 1024)) });
  }
  const files = unzipSync(bytes);
  const out: PackageEntry[] = [];
  for (const [path, data] of Object.entries(files)) {
    const name = normalizePath(path);
    if (name.endsWith('/')) continue;
    out.push({ path: name, data });
  }
  return stripCommonRoot(out);
}

/** A zip made by right-clicking a folder wraps everything in that folder's
 *  name. When every entry shares one first segment and it is not a page
 *  folder, the wrapper is not part of the layout — take it off. */
function stripCommonRoot(entries: PackageEntry[]): PackageEntry[] {
  if (entries.length < 2) return entries;
  const first = entries[0].path.split('/')[0];
  if (!first || !entries.every((e) => e.path.startsWith(first + '/'))) return entries;
  if (PAGE_DIR.test(first)) return entries;
  return entries.map((e) => ({ ...e, path: e.path.slice(first.length + 1) }));
}

const PAGE_DIR = /^page[-_ ]?\d+$/i;

/** Case-insensitive lookup by path — Windows renames lose the case. */
class EntryIndex {
  private byLower = new Map<string, PackageEntry>();
  constructor(entries: PackageEntry[]) {
    for (const e of entries) if (e.path) this.byLower.set(e.path.toLowerCase(), e);
  }
  get(path: string): PackageEntry | undefined { return this.byLower.get(normalizePath(path).toLowerCase()); }
  /** The files directly inside `dir`. */
  list(dir: string): PackageEntry[] {
    const prefix = dir ? dir.replace(/\/+$/, '') + '/' : '';
    return [...this.byLower.values()].filter((e) => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes('/'));
  }
  all(): PackageEntry[] { return [...this.byLower.values()]; }
}

export function fileName(path: string): string { return path.slice(path.lastIndexOf('/') + 1); }
export function fileExt(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}
function joinPath(dir: string, name: string): string { return dir ? `${dir.replace(/\/+$/, '')}/${name}` : name; }

function readText(data: Uint8Array): string {
  const text = new TextDecoder('utf-8').decode(data);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

const IMAGE_MIMES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
};

function toDataUrl(data: Uint8Array, mime: string): string {
  let bin = '';
  // 32 K chunks: String.fromCharCode's argument list must stay well under
  // the engine's limit, and the spread of a 480 K bitmap would not.
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}

/** Pixel size and embedded resolution of a bitmap header — PNG, JPEG and
 *  GIF; undefined for anything else. */
export function imageSize(data: Uint8Array, mime: string): { widthPx: number; heightPx: number; dpi?: number } | undefined {
  const u32be = (o: number) => ((data[o] << 24) >>> 0) + data[o + 1] * 0x10000 + data[o + 2] * 0x100 + data[o + 3];
  const u16be = (o: number) => data[o] * 0x100 + data[o + 1];
  const u16le = (o: number) => data[o] + data[o + 1] * 0x100;
  if (mime === 'image/png' && data.length > 24 && data[0] === 0x89 && data[1] === 0x50) {
    const size: { widthPx: number; heightPx: number; dpi?: number } = { widthPx: u32be(16), heightPx: u32be(20) };
    // pHYs — x pixels per unit (4), y (4), unit (1) — when the unit is the metre.
    for (let o = 8; o + 12 <= data.length;) {
      const len = u32be(o);
      const type = String.fromCharCode(data[o + 4], data[o + 5], data[o + 6], data[o + 7]);
      if (type === 'pHYs') {
        if (len >= 9 && data[o + 16] === 1) size.dpi = Math.round(u32be(o + 8) * 0.0254);
        break;
      }
      o += 12 + len;
    }
    return size;
  }
  if (mime === 'image/jpeg' && data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    let o = 2;
    while (o + 9 < data.length) {
      if (data[o] !== 0xff) { o++; continue; }
      const marker = data[o + 1];
      if (marker === 0xff) { o++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; }
      const len = u16be(o + 2);
      // SOF0 … SOF15 carry the frame — except the two that are not frames.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { widthPx: u16be(o + 7), heightPx: u16be(o + 5) };
      }
      o += 2 + len;
    }
    return undefined;
  }
  if (mime === 'image/gif' && data.length > 10 && data[0] === 0x47 && data[1] === 0x49) {
    return { widthPx: u16le(6), heightPx: u16le(8) };
  }
  return undefined;
}

/** `PackagePrint` for a bitmap entry, or undefined when it is not one. */
function readPrint(entry: PackageEntry | undefined): PackagePrint | undefined {
  if (!entry) return undefined;
  const mime = IMAGE_MIMES[fileExt(entry.path)];
  if (!mime) return undefined;
  const size = imageSize(entry.data, mime);
  return { file: entry.path, dataUrl: toDataUrl(entry.data, mime), widthPx: size?.widthPx, heightPx: size?.heightPx };
}

/* ------------------------------------------------------------------ */
/* The cut SVG                                                         */
/* ------------------------------------------------------------------ */

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];

function matMul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

function applyMat(m: Mat, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** An SVG `transform` attribute as one matrix. */
function parseTransform(attr: string | null): Mat {
  if (!attr) return IDENT;
  let m: Mat = IDENT;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let hit: RegExpExecArray | null;
  while ((hit = re.exec(attr))) {
    const a = (hit[2].match(/-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? []).map(Number);
    let t: Mat = IDENT;
    switch (hit[1]) {
      case 'matrix': if (a.length >= 6) t = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case 'translate': t = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]; break;
      case 'scale': t = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case 'rotate': {
        const r = ((a[0] ?? 0) * Math.PI) / 180;
        const c = Math.cos(r), s = Math.sin(r);
        const cx = a[1] ?? 0, cy = a[2] ?? 0;
        t = matMul(matMul([1, 0, 0, 1, cx, cy], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
        break;
      }
      case 'skewX': t = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': t = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0]; break;
      // No default: the regex only yields these six names.
    }
    m = matMul(m, t);
  }
  return m;
}

/** Length attribute → millimetres. Unitless and px are CSS pixels. */
export function lengthToMm(value: string | null): number | undefined {
  if (!value) return undefined;
  const m = /^\s*(-?\d*\.?\d+(?:e[-+]?\d+)?)\s*(px|mm|cm|in|pt|pc|q)?\s*$/i.exec(value);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const mm: Record<string, number> = { px: 25.4 / 96, mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, q: 25.4 / 40 };
  return n * mm[(m[2] ?? 'px').toLowerCase()];
}

/** Layer / class names by what they cut. Normalised — lower case, letters
 *  and digits only — so `CutContour`, `cut-contour` and `Cut_Contour`
 *  all match. The first two are the Roland VersaWorks / Mimaki RasterLink
 *  spot-layer names the spec asks for. */
const CUT_ROLE_NAMES: Record<string, PackageCutKind | 'print'> = {
  cutcontour: 'through',
  perfcutcontour: 'kiss', kisscut: 'kiss', halfcut: 'kiss', halfcutcontour: 'kiss', kisscutcontour: 'kiss', cutcontourkiss: 'kiss',
  perfcut: 'perf', perfcutline: 'perf', perfline: 'perf', perflines: 'perf', perforation: 'perf', perforatedcut: 'perf',
  cutline: 'through', cutlines: 'through', cutpath: 'through', cutpaths: 'through', cut: 'through',
  thrucut: 'through', throughcut: 'through', diecut: 'through', cutlayer: 'through', cutcontourthru: 'through',
  print: 'print', artwork: 'print', printlayer: 'print',
};

function normalizeName(name: string): string { return name.toLowerCase().replace(/[^a-z0-9]/g, ''); }

/** What an element is there for, read from its own attributes only. */
function roleOf(el: Element): PackageCutKind | 'print' | null {
  const dataKind = parseCutKind(el.getAttribute('data-cut-kind'));
  if (dataKind) return dataKind;
  if (el.getAttribute('data-cut') === 'true') return 'through';
  const labels = [el.getAttribute('id'), el.getAttribute('class'), el.getAttribute('data-cut-layer')];
  for (const attr of Array.from(el.attributes)) {
    // `inkscape:label`, whatever prefix the file declared it under.
    if (attr.localName === 'label') labels.push(attr.value);
  }
  for (const raw of labels) {
    if (!raw) continue;
    for (const token of raw.split(/\s+/)) {
      const role = CUT_ROLE_NAMES[normalizeName(token)];
      if (role) return role;
    }
  }
  return null;
}

/** The nearest role on the element or its ancestors. */
function nearestRole(el: Element): PackageCutKind | 'print' | null {
  let node: Element | null = el;
  while (node) {
    const role = roleOf(node);
    if (role) return role;
    node = node.parentElement;
  }
  return null;
}

function isMagenta(el: Element): boolean {
  const fromStyle = el.getAttribute('style')?.match(/(?:^|;)\s*stroke\s*:\s*([^;]+)/)?.[1];
  const stroke = (el.getAttribute('stroke') || fromStyle || '').replace(/\s+/g, '').toLowerCase();
  return stroke === '#ff00ff' || stroke === '#f0f' || stroke === 'magenta' || stroke === 'fuchsia' || stroke === 'rgb(255,0,255)';
}

const SHAPES = new Set(['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line']);

/** A basic shape as path data, so one flattener handles every element. */
function shapePathD(el: Element): string | null {
  const tag = el.localName;
  if (tag === 'path') return el.getAttribute('d');
  const num = (name: string, fallback = 0): number => {
    const v = parseFloat(el.getAttribute(name) ?? '');
    return Number.isFinite(v) ? v : fallback;
  };
  if (tag === 'polygon' || tag === 'polyline') {
    const nums = (el.getAttribute('points') ?? '').match(/-?\d*\.?\d+(?:e[-+]?\d+)?/g)?.map(Number) ?? [];
    const pts: string[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push(`${nums[i]} ${nums[i + 1]}`);
    if (!pts.length) return null;
    return `M${pts.join('L')}${tag === 'polygon' ? 'Z' : ''}`;
  }
  if (tag === 'line') return `M${num('x1')} ${num('y1')}L${num('x2')} ${num('y2')}`;
  if (tag === 'rect') {
    const x = num('x'), y = num('y'), w = num('width'), h = num('height');
    if (w <= 0 || h <= 0) return null;
    const rx = Math.min(num('rx') || num('ry'), w / 2), ry = Math.min(num('ry') || num('rx'), h / 2);
    if (rx <= 0 || ry <= 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
    const arc = `A${rx} ${ry} 0 0 1`;
    return `M${x + rx} ${y}H${x + w - rx}${arc} ${x + w} ${y + ry}V${y + h - ry}${arc} ${x + w - rx} ${y + h}`
      + `H${x + rx}${arc} ${x} ${y + h - ry}V${y + ry}${arc} ${x + rx} ${y}Z`;
  }
  if (tag === 'circle') {
    const cx = num('cx'), cy = num('cy'), r = num('r');
    return r > 0 ? `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z` : null;
  }
  if (tag === 'ellipse') {
    const cx = num('cx'), cy = num('cy'), rx = num('rx'), ry = num('ry');
    return rx > 0 && ry > 0 ? `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z` : null;
  }
  return null;
}

/** How the cut lines of an SVG were told apart from its artwork. */
export type CutRule = 'layers' | 'magenta' | 'all' | 'none';

export interface CutSvgResult {
  cuts: CutPath[];
  /** `cuts[i]` came from the element with this id ('' when none). */
  cutIds: string[];
  /** The page the SVG declares, mm — the sheet. */
  sheetMm: { w: number; h: number } | null;
  rule: CutRule;
}

/**
 * Read the cut lines out of a package SVG.
 *
 * Which shapes are cut lines: everything under a layer named for cutting
 * (`CutContour`, `PerfCutContour`, …). With no such layer, the
 * magenta-stroked shapes; with none of those either and no Print layer,
 * every shape — a file called `Cut.svg` is all cut lines. Shapes under a
 * `Print` layer never are.
 *
 * `defaultKind` is the kind of a line nothing names; `throughMeans` is what
 * a line named `CutContour` (the generic name) cuts as — a README or
 * manifest that says "half-cut" turns it into a kiss-cut.
 *
 * Coordinates come out in sheet millimetres: user units scaled by what the
 * root's `width` says they are, the viewBox mapped onto the page with the
 * default `xMidYMid meet`, and every `transform` on the way down applied.
 */
export function readCutSvg(svgText: string, opts: { defaultKind?: PackageCutKind; throughMeans?: PackageCutKind; toleranceMm?: number } = {}): CutSvgResult {
  const defaultKind = opts.defaultKind ?? 'through';
  const toleranceMm = opts.toleranceMm ?? PACKAGE_CURVE_TOLERANCE_MM;
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length) {
    throw new Error('Not an SVG document');
  }
  const vbMatch = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const vb = vbMatch.length === 4 && vbMatch.every(Number.isFinite) && vbMatch[2] > 0 && vbMatch[3] > 0
    ? { x: vbMatch[0], y: vbMatch[1], w: vbMatch[2], h: vbMatch[3] }
    : null;
  const wMm = lengthToMm(root.getAttribute('width'));
  const hMm = lengthToMm(root.getAttribute('height'));
  // User unit → mm, and where the viewBox's origin lands on the page.
  let scale = 1;
  let offX = 0;
  let offY = 0;
  let sheetMm: { w: number; h: number } | null = null;
  if (vb) {
    if (wMm && hMm) {
      scale = Math.min(wMm / vb.w, hMm / vb.h);
      offX = (wMm - vb.w * scale) / 2;
      offY = (hMm - vb.h * scale) / 2;
      sheetMm = { w: wMm, h: hMm };
    } else {
      sheetMm = { w: vb.w, h: vb.h }; // the package convention: 1 unit = 1 mm
    }
    offX -= vb.x * scale;
    offY -= vb.y * scale;
  } else {
    scale = 25.4 / 96; // no viewBox: user units are CSS pixels
    if (wMm && hMm) sheetMm = { w: wMm, h: hMm };
  }
  const toSheet: Mat = [scale, 0, 0, scale, offX, offY];

  // Which shapes are cut lines, and what each cuts as.
  const tagged: Array<{ el: Element; kind: PackageCutKind }> = [];
  const everyShape = Array.from(doc.getElementsByTagName('*')).filter((el) => el !== root && SHAPES.has(el.localName));
  const roleCache = new Map<Element, PackageCutKind | 'print' | null>();
  const role = (el: Element): PackageCutKind | 'print' | null => {
    let r = roleCache.get(el);
    if (r === undefined) { r = nearestRole(el); roleCache.set(el, r); }
    return r;
  };
  const hasPrintLayer = everyShape.some((el) => role(el) === 'print');
  const cutShapes = everyShape.filter((el) => role(el) !== null && role(el) !== 'print');
  let rule: CutRule = 'layers';
  if (cutShapes.length) {
    for (const el of cutShapes) tagged.push({ el, kind: role(el) as PackageCutKind });
  } else {
    const candidates = everyShape.filter((el) => role(el) !== 'print');
    const magenta = candidates.filter(isMagenta);
    // The path's own class still names its kind (`class="PerfCutContour"`).
    const kindOf = (el: Element): PackageCutKind => (roleOf(el) as PackageCutKind | null) ?? defaultKind;
    if (magenta.length) {
      rule = 'magenta';
      for (const el of magenta) tagged.push({ el, kind: kindOf(el) });
    } else if (!hasPrintLayer) {
      rule = 'all';
      for (const el of candidates) tagged.push({ el, kind: kindOf(el) });
    } else {
      rule = 'none';
    }
  }

  const cuts: CutPath[] = [];
  const cutIds: string[] = [];
  for (const { el, kind } of tagged) {
    const d = shapePathD(el);
    if (!d) continue;
    // The shape's own transform and everything between the root and it,
    // outermost first.
    const chain: Element[] = [];
    for (let node = el.parentElement; node && node !== root; node = node.parentElement) chain.unshift(node);
    const ctm = [...chain, el].reduce((m, node) => matMul(m, parseTransform(node.getAttribute('transform'))), IDENT);
    const m = matMul(toSheet, ctm);
    const det = Math.abs(m[0] * m[3] - m[1] * m[2]) || 1;
    for (const sub of flattenSvgPath(d, toleranceMm / Math.sqrt(det))) {
      const pts: Array<[number, number]> = [];
      for (const [x, y] of sub.points) {
        const p = applyMat(m, x, y);
        const last = pts[pts.length - 1];
        if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 1e-6) continue;
        pts.push(p);
      }
      // A closed subpath ends on its start point; the CutPath keeps the ring implied.
      if (sub.closed && pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6) pts.pop();
      if (pts.length < 2 || (sub.closed && pts.length < 3)) continue;
      cuts.push({
        id: `pkg-${cuts.length + 1}`,
        points: pts.map(([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4]),
        closed: sub.closed,
        kind: KIND_TO_CUT_PATH[kind === 'through' ? (opts.throughMeans ?? 'through') : kind],
        passes: 1,
        color: '#ff00ff',
      });
      cutIds.push(el.getAttribute('id') ?? '');
    }
  }
  return { cuts, cutIds, sheetMm, rule };
}

/* ------------------------------------------------------------------ */
/* The package                                                         */
/* ------------------------------------------------------------------ */

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readMmBox(value: unknown): MmBox | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const b = value as Record<string, unknown>;
  const x = number(b.x), y = number(b.y), w = number(b.w), h = number(b.h);
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined ? { x, y, w, h } : undefined;
}

/** Bounding box of a point list in sheet mm. */
function pointsBox(points: Array<[number, number]>): MmBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** A label's finished box, as far as an inferred package can tell. */
function cutBox(cut: CutPath): MmBox { return pointsBox(cut.points); }

/** How far the cut lines stay clear of each sheet edge — what decides
 *  whether registration marks fit around them. Null with no cut lines. */
export function cutFrameMm(cuts: CutPath[], sheet: { w: number; h: number }): SheetMargins | null {
  if (!cuts.length) return null;
  const frame = pointsBox(cuts.flatMap((c) => c.points));
  return {
    left: frame.x, top: frame.y, right: sheet.w - frame.x - frame.w, bottom: sheet.h - frame.y - frame.h,
    frame,
  };
}

/** True when every page of the package is the same sheet — print it once
 *  and ask for N copies. Returns that N, 0 when the pages differ. */
export function identicalPages(pkg: PrintCutPackage): number {
  const first = pkg.pages[0];
  if (!first) return 0;
  const same = pkg.pages.every((p) => p.dir === first.dir && p.cutFile === first.cutFile && p.print?.file === first.print?.file);
  return same ? pkg.pages.length : 0;
}

/** The page folders of a package, in page order. */
function pageDirs(index: EntryIndex): Array<{ num: number; dir: string }> {
  const dirs = new Map<string, number>();
  for (const e of index.all()) {
    const seg = e.path.split('/')[0];
    const m = PAGE_DIR.exec(seg);
    if (e.path.includes('/') && m && !dirs.has(seg)) dirs.set(seg, parseInt(m[1], 10));
  }
  return [...dirs.entries()].map(([dir, num]) => ({ num, dir })).sort((a, b) => a.num - b.num);
}

/** The cut file and print file of one page folder, by the package's names
 *  first (`Cut.svg`, `Print.png`) and by type second. */
function pageFiles(index: EntryIndex, dir: string): { cut?: PackageEntry; print?: PackageEntry } {
  const files = index.list(dir);
  const svgs = files.filter((e) => fileExt(e.path) === 'svg');
  const cut = index.get(joinPath(dir, 'Cut.svg'))
    ?? svgs.find((e) => /^cut/i.test(fileName(e.path)))
    ?? svgs.find((e) => /cut/i.test(fileName(e.path)))
    ?? svgs[0];
  const images = files.filter((e) => fileExt(e.path) in IMAGE_MIMES);
  return { cut, print: index.get(joinPath(dir, 'Print.png')) ?? images[0] };
}

/** Pull the embedded bitmap out of a `Print-Cut.svg`'s Print layer. */
function embeddedImage(entry: PackageEntry): PackagePrint | undefined {
  const m = /<image\b[^>]*?(?:xlink:href|href)\s*=\s*"data:image\/(png|jpeg|jpg|webp|gif);base64,([^"]+)"/i.exec(readText(entry.data));
  if (!m) return undefined;
  return { file: entry.path, dataUrl: `data:${IMAGE_MIMES[m[1].toLowerCase()]};base64,${m[2]}` };
}

/** A package error with an i18n key for its message — the importer toasts it. */
export type PackageErrorKey =
  | 'The zip could not be read.'
  | 'Not a print-cut package: {reason}'
  | 'The package has no cut lines.'
  | 'The zip unpacks to {mb} MB — a package may hold {max} MB at most.';

/** Pages a package is read to at most, whichever way it counts them. */
export const MAX_PACKAGE_PAGES = 2000;

/** A sheet the app can lay out: stated in millimetres, between a stamp and
 *  a sign-shop roll. Anything else (zero, negative, a unit gone missing) is
 *  treated as not stated. */
export function saneSheetMm(w: number | undefined, h: number | undefined): { w: number; h: number } | undefined {
  return w !== undefined && h !== undefined && w >= 10 && h >= 10 && w <= 20_000 && h <= 20_000 ? { w, h } : undefined;
}

export class PackageError extends Error {
  readonly key: PackageErrorKey;
  readonly params?: Record<string, string | number>;
  constructor(key: PackageErrorKey, params?: Record<string, string | number>) {
    super(key);
    this.key = key;
    this.params = params;
  }
}

/** The note for a cut SVG that had no layer named for cutting. */
function ruleNote(rule: CutRule, file: string): PackageNote | undefined {
  if (rule === 'magenta') return { key: 'No CutContour layer — the magenta-stroked paths were taken as the cut lines.' };
  if (rule === 'all') return { key: 'No CutContour layer — every path in {file} was taken as a cut line.', params: { file } };
  return undefined;
}

/** One page's print file and cut file read into a page. */
function readPageFiles(page: Omit<PackagePage, 'print' | 'cutFile' | 'cuts' | 'cutIds' | 'svgSheetMm'>, cutEntry: PackageEntry | undefined, printEntry: PackageEntry | undefined, kinds: { defaultKind: PackageCutKind; throughMeans: PackageCutKind }, notes: PackageNote[]): PackagePage {
  const out: PackagePage = { ...page, cuts: [], cutIds: [], items: page.items ?? [] };
  const print = readPrint(printEntry) ?? (cutEntry ? embeddedImage(cutEntry) : undefined);
  if (print) out.print = print;
  if (cutEntry) {
    const res = readCutSvg(readText(cutEntry.data), kinds);
    out.cuts = res.cuts;
    out.cutIds = res.cutIds;
    out.cutFile = cutEntry.path;
    out.svgSheetMm = res.sheetMm ?? undefined;
    const note = ruleNote(res.rule, fileName(cutEntry.path));
    if (note) notes.push(note);
  }
  return out;
}

/** Read one page folder into a page. */
function readFolder(index: EntryIndex, dir: string, kinds: { defaultKind: PackageCutKind; throughMeans: PackageCutKind }, notes: PackageNote[]): PackagePage {
  const { cut, print } = pageFiles(index, dir);
  return readPageFiles({ page: 0, dir, items: [] }, cut, print, kinds, notes);
}

/** The whole package read from its entries: by `manifest.json` when there
 *  is one, else from README.txt and the folder layout. */
export function parsePrintCutPackage(entries: PackageEntry[], opts: { name: string }): PrintCutPackage {
  const index = new EntryIndex(entries);
  const manifestEntry = index.get('manifest.json');
  if (manifestEntry) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(readText(manifestEntry.data));
    } catch {
      manifest = undefined; // one that does not parse is no manifest — infer below
    }
    if (manifest && typeof manifest === 'object' && (manifest as { format?: unknown }).format === 'print-cut-package') {
      return parseManifestPackage(index, manifest as Manifest, opts);
    }
  }
  return inferPackage(index, opts);
}

/* ---- v2: manifest.json ---- */

interface ManifestItem { id?: string; pathId?: string; box?: MmBox; cutKind?: string }
interface ManifestPage { page?: number; print?: string; cut?: string; items?: ManifestItem[] }
interface Manifest {
  job?: { id?: string };
  sheet?: { widthMm?: number; heightMm?: number };
  print?: { dpi?: number };
  cutKind?: string;
  bleedMm?: number;
  pages?: ManifestPage[];
}

function parseManifestPackage(index: EntryIndex, manifest: Manifest, opts: { name: string }): PrintCutPackage {
  const sheet = saneSheetMm(number(manifest.sheet?.widthMm), number(manifest.sheet?.heightMm)) ?? { ...DEFAULT_SHEET };
  const cutKind = parseCutKind(manifest.cutKind) ?? 'through';
  const bleedMm = number(manifest.bleedMm) ?? 0;
  const notes: PackageNote[] = [];
  const pages: PackagePage[] = [];

  for (const [i, mp] of (Array.isArray(manifest.pages) ? manifest.pages : []).slice(0, MAX_PACKAGE_PAGES).entries()) {
    if (!mp || typeof mp !== 'object') continue;
    const cutEntry = mp.cut ? index.get(mp.cut) : undefined;
    const printEntry = mp.print ? index.get(mp.print) : undefined;
    if (!cutEntry && !printEntry) continue;
    const path = mp.cut ?? mp.print ?? '';
    const dir = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    const page = readPageFiles({ page: mp.page ?? i + 1, dir, items: [] }, cutEntry, printEntry, { defaultKind: cutKind, throughMeans: cutKind }, notes);
    for (const it of Array.isArray(mp.items) ? mp.items : []) {
      if (!it || typeof it !== 'object') continue;
      const box = readMmBox(it.box);
      const kind = parseCutKind(it.cutKind);
      page.items.push({ id: it.id, pathId: it.pathId, box, cutKind: kind });
      // An item's own cut kind wins over the layer it came from.
      if (it.pathId && kind) page.cutIds.forEach((id, k) => { if (id === it.pathId) page.cuts[k].kind = KIND_TO_CUT_PATH[kind]; });
    }
    pages.push(page);
  }
  if (!pages.length) {
    // No usable page list — read the folder layout, keeping what the
    // manifest stated about the sheet.
    const inferred = inferPackage(index, opts);
    return { ...inferred, format: 'manifest', sheet, cutKind, jobId: manifest.job?.id, dpi: number(manifest.print?.dpi) };
  }
  const first = pages[0].items.find((it) => it.box)?.box;
  const item = first ? { w: first.w, h: first.h, bleed: bleedMm } : undefined;
  return {
    name: opts.name,
    format: 'manifest',
    jobId: manifest.job?.id,
    sheet,
    item,
    cutKind,
    dpi: number(manifest.print?.dpi),
    pages,
    notes,
  };
}

/* ---- v1: README.txt and the folder layout ---- */

const README_KEYS = {
  sheet: /(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*mm/,
  pages: /(\d+)\s*页/,
  item: /成品\s*(\d+(?:\.\d+)?)\s*[×xX*]\s*(\d+(?:\.\d+)?)/,
  bleed: /出血\s*(\d+(?:\.\d+)?)\s*mm/,
  halfCut: /邮票边|半切|kiss/i,
};

/** Job id off the package's name — `BL20270102-001-A4-…` → `BL20270102-001`. */
export function jobIdFromName(name: string): string | undefined {
  const base = name.replace(/\.(zip|json)$/i, '').replace(/^.*[\\/]/, '');
  return /^([A-Za-z]{1,6}\d+(?:[-_]\d+)*)/.exec(base)?.[1];
}

function inferPackage(index: EntryIndex, opts: { name: string }): PrintCutPackage {
  const notes: PackageNote[] = [{ key: 'No manifest.json — the package was read from README.txt and the SVG.' }];
  const readme = index.get('README.txt');
  const text = readme ? readText(readme.data) : '';
  const dirs = pageDirs(index);
  const pageCountMatch = README_KEYS.pages.exec(text);
  const defaultKind: PackageCutKind = README_KEYS.halfCut.test(text) ? 'kiss' : 'through';
  const kinds = { defaultKind, throughMeans: defaultKind };

  // Every folder is read once; the pages that share it point at one record.
  const folderPages = new Map<string, PackagePage>();
  const read = (dir: string): PackagePage => {
    if (!folderPages.has(dir)) folderPages.set(dir, readFolder(index, dir, kinds, notes));
    return folderPages.get(dir)!;
  };

  const pages: PackagePage[] = [];
  if (!dirs.length) {
    // Loose files, no folders — the user picked the files out of one page.
    pages.push({ ...read(''), page: 1 });
  } else {
    // "Consecutive identical layouts share one set of files": the first
    // folder covers every page the later ones leave.
    // A README's count is honoured up to the cap — a typo ("1000000 页") must not become a million page records.
    const counted = Math.max(dirs.length, pageCountMatch ? parseInt(pageCountMatch[1], 10) : dirs.length);
    const pageCount = Math.min(counted, MAX_PACKAGE_PAGES);
    if (counted > MAX_PACKAGE_PAGES) notes.push({ key: 'README counts {n} pages — only the first {max} were read.', params: { n: counted, max: MAX_PACKAGE_PAGES } });
    let n = 0;
    dirs.forEach((d, i) => {
      const count = i === 0 ? pageCount - dirs.length + 1 : 1;
      const first = n + 1;
      for (let k = 0; k < count; k++) pages.push({ ...read(d.dir), page: ++n });
      if (count > 1) notes.push({ key: 'Page {a} shares its files with page {b}.', params: { a: `${first + 1}${n > first + 1 ? `–${n}` : ''}`, b: first } });
    });
  }

  // Sheet: README first, then what the cut SVG declares, then A4.
  const sheetMatch = README_KEYS.sheet.exec(text);
  const svgSheet = pages.find((p) => p.svgSheetMm)?.svgSheetMm;
  const stated = saneSheetMm(parseFloat(sheetMatch?.[1] ?? ''), parseFloat(sheetMatch?.[2] ?? ''));
  const svgStated = saneSheetMm(svgSheet?.w, svgSheet?.h);
  const sheet = stated ?? svgStated ?? { ...DEFAULT_SHEET };
  if (!stated && !svgStated) notes.push({ key: 'Sheet size not stated — assumed {w} × {h} mm.', params: { w: sheet.w, h: sheet.h } });
  if (defaultKind === 'kiss') notes.push({ key: 'README calls this a half-cut — the cut lines are kiss-cuts.' });

  // Finished sizes: README's, else each cut line's own box.
  const itemMatch = README_KEYS.item.exec(text);
  const bleedMatch = README_KEYS.bleed.exec(text);
  const bleed = bleedMatch ? parseFloat(bleedMatch[1]) : 0;
  for (const page of pages) {
    page.cuts.forEach((cut, k) => {
      page.items.push({ pathId: page.cutIds[k] || undefined, box: cutBox(cut), cutKind: defaultKind });
    });
  }
  const firstBox = pages[0]?.items[0]?.box;
  const item = itemMatch
    ? { w: parseFloat(itemMatch[1]), h: parseFloat(itemMatch[2]), bleed }
    : firstBox ? { w: firstBox.w, h: firstBox.h, bleed } : undefined;
  if (pages.every((p) => !p.print)) notes.push({ key: 'The package carries no print artwork — only the cut lines were read.' });

  return {
    name: opts.name,
    format: 'inferred',
    jobId: jobIdFromName(opts.name),
    sheet,
    item,
    cutKind: defaultKind,
    pages,
    notes,
  };
}

/** True when a set of dropped or picked files is a print-cut package rather
 *  than files to import one by one. The package's own names decide:
 *  `Print-Cut.svg` is a package by itself, a manifest or README is one when
 *  artwork sits beside it, `Print.png` is one with a cut file, and a lone
 *  `Cut.svg` is a package with no artwork. A `Cut.svg` next to some other
 *  image is not — that image is not the sheet. */
export function looksLikePrintCutPackage(names: string[]): boolean {
  const base = names.map((n) => fileName(normalizePath(n)).toLowerCase());
  const has = (n: string) => base.includes(n);
  const artwork = base.some((n) => fileExt(n) in IMAGE_MIMES || fileExt(n) === 'svg');
  return has('print-cut.svg')
    || ((has('manifest.json') || has('readme.txt')) && artwork)
    || (has('print.png') && (has('cut.svg') || has('cut.dxf')))
    || (base.length === 1 && has('cut.svg'));
}
