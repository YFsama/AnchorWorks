/**
 * Print-cut package import — places what `printCutPackage.ts` reads.
 *
 * The one-click half: the document becomes the package's sheet, the
 * artwork lands on it at true size and locked in place, the cut lines
 * become the document's cut paths (never canvas objects, so they never
 * print), and the Print dialog opens preset for that sheet — 1:1, no
 * margins, no prep — with the cut count queued for print-then-cut.
 *
 * A package whose pages differ is shown one page at a time: the toast's
 * Next page replaces the sheet, exactly the way the print queue and the
 * plotter see it. Pages that share one layout are not repeated — print
 * that sheet N times.
 */

import * as fabric from 'fabric';
import { getCanvas, pushHistory, resizeCanvas, zoomToArtboard } from './canvasEngine';
import { useEditor } from '../store/editor';
import { showConfirm } from './confirm';
import { toast } from './toast';
import { t, tf } from './i18n';
import { PACKAGE_SHEET_PAGE_ID, PAGE_DIMS_MM, type BuiltInPageSize, type PrintOptions } from './printPage';
import { defaultPrintPrep, type PrintPrep } from './printPrep';
import type { Artboard } from '../types';
import {
  PackageError, cutFrameMm, entriesFromZip, identicalPages, parsePrintCutPackage,
  type PackageEntry, type PackagePage, type PrintCutPackage,
} from './printCutPackage';

/** mm → px, the cutter pipeline's fixed 96 dpi convention (io.ts
 *  CUT_MM_TO_PX, contourFromSelection MM_TO_PX) — not the per-document dpi. */
const MM_TO_PX = 3.7795;

/** The artboards' localStorage key (artboards.ts STORAGE_KEY). */
const ARTBOARDS_KEY = 'vector.artboards';

type NameHolder = { name?: string | null };

/** The package on the canvas, when it is one — lets the toast page through
 *  it without re-reading the zip, and tells "our own sheet" from work the
 *  user made on top of it. */
let current: { pkg: PrintCutPackage; objectIds: Set<string> } | null = null;

/* ------------------------------------------------------------------ */
/* Page size                                                           */
/* ------------------------------------------------------------------ */

/** A built-in page id is within this of the sheet before it gets one. */
const PAGE_MATCH_MM = 0.6;

/** The print options that print `sheet` 1:1: its built-in page when it is
 *  one, else a page row of its own carrying the millimetres. */
export function sheetPageSize(sheet: { w: number; h: number }): Pick<PrintOptions, 'pageSize' | 'pageMm' | 'orientation'> {
  for (const id of Object.keys(PAGE_DIMS_MM) as BuiltInPageSize[]) {
    const [bw, bh] = PAGE_DIMS_MM[id];
    if (Math.abs(sheet.w - bw) <= PAGE_MATCH_MM && Math.abs(sheet.h - bh) <= PAGE_MATCH_MM) return { pageSize: id, orientation: 'portrait' };
    if (Math.abs(sheet.w - bh) <= PAGE_MATCH_MM && Math.abs(sheet.h - bw) <= PAGE_MATCH_MM) return { pageSize: id, orientation: 'landscape' };
  }
  return { pageSize: PACKAGE_SHEET_PAGE_ID, pageMm: [sheet.w, sheet.h], orientation: sheet.w > sheet.h ? 'landscape' : 'portrait' };
}

/* ------------------------------------------------------------------ */
/* Reading the files                                                   */
/* ------------------------------------------------------------------ */

function fileExt(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The files a package can be made of — everything else in the picker is skipped. */
const MEMBER_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'json', 'txt', 'dxf']);

async function entriesFromFiles(files: File[]): Promise<PackageEntry[]> {
  const out: PackageEntry[] = [];
  for (const f of files) {
    if (!MEMBER_EXTS.has(fileExt(f.name))) continue;
    // A folder pick carries the file's path inside the folder; a plain
    // multi-select carries only the names, which is a package root.
    const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    out.push({ path, data: new Uint8Array(await f.arrayBuffer()) });
  }
  return out;
}

function folderName(files: File[]): string {
  const first = (files[0] as File & { webkitRelativePath?: string } | undefined)?.webkitRelativePath;
  return first && first.includes('/') ? first.split('/')[0] : t('Print-cut package');
}

function fail(err: unknown): false {
  const message = err instanceof PackageError ? tf(err.key, err.params ?? {}) : (err as Error)?.message ?? String(err);
  toast.error(message, { title: t('Print-cut package') });
  return false;
}

/**
 * Import a print-cut package given as files: the zip, or the files out of
 * one (picked or dropped together). Resolves false when nothing was placed.
 */
export async function importPrintCutPackageFiles(files: File[], opts: { page?: number } = {}): Promise<boolean> {
  const zip = files.find((f) => fileExt(f.name) === 'zip');
  try {
    if (zip) {
      return await importPrintCutPackageEntries(entriesFromZip(new Uint8Array(await zip.arrayBuffer())), zip.name, opts);
    }
    return await importPrintCutPackageEntries(await entriesFromFiles(files), folderName(files), opts);
  } catch (err) {
    if (zip) return fail(err instanceof PackageError ? err : new PackageError('The zip could not be read.'));
    return fail(err);
  }
}

/** Import a package already read into entries. Resolves false when the
 *  user declined to replace what is open, or nothing could be placed. */
export async function importPrintCutPackageEntries(entries: PackageEntry[], name: string, opts: { page?: number } = {}): Promise<boolean> {
  let pkg: PrintCutPackage;
  try {
    pkg = parsePrintCutPackage(entries, { name });
  } catch (err) {
    return fail(err);
  }
  if (!pkg.pages.length) return fail(new PackageError('Not a print-cut package: {reason}', { reason: t('no page files found') }));
  if (pkg.pages.every((p) => p.cuts.length === 0)) return fail(new PackageError('The package has no cut lines.'));
  const first = Math.min(Math.max(1, opts.page ?? 1), pkg.pages.length) - 1;
  if (!(await confirmReplace(pkg))) return false;
  try {
    await placePackage(pkg, first);
  } catch (err) {
    return fail(err);
  }
  return true;
}

/** Replace what is open? An empty canvas never asks; the package's own
 *  sheet (paging through it) never asks; anything else does. */
async function confirmReplace(pkg: PrintCutPackage): Promise<boolean> {
  const canvas = getCanvas();
  if (!canvas) return false;
  const objects = canvas.getObjects();
  const cutPaths = useEditor.getState().cutPaths;
  if (current && objects.every((o) => current!.objectIds.has((o as { _id?: string })._id ?? ''))) return true;
  if (objects.length === 0 && cutPaths.length === 0) return true;
  return showConfirm({
    title: t('Import print-cut package'),
    message: tf('“{name}” replaces the design that is open now, cut lines included.', { name: pkg.jobId ?? pkg.name }),
    confirmLabel: t('Import'),
  });
}

/** Show another page of the package on the canvas. Resolves false when
 *  there is no package, the page is out of range, or the user declined. */
export async function showPrintCutPackagePage(page: number): Promise<boolean> {
  if (!current || page < 1 || page > current.pkg.pages.length) return false;
  if (!(await confirmReplace(current.pkg))) return false;
  try {
    await placePackage(current.pkg, page - 1);
  } catch (err) {
    return fail(err);
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Placing a page                                                      */
/* ------------------------------------------------------------------ */

/** Locked: the artwork must stay exactly where the cut lines expect it. */
const SHEET_LOCK = {
  lockMovementX: true, lockMovementY: true, lockRotation: true,
  lockScalingX: true, lockScalingY: true, lockSkewingX: true, lockSkewingY: true,
  hasControls: false, hoverCursor: 'default',
} as const;

function artboardName(pkg: PrintCutPackage, page: PackagePage): string {
  if (pkg.pages.length > 1) return tf('Page {n} of {total}', { n: page.page, total: pkg.pages.length });
  return pkg.jobId ?? t('Sheet');
}

async function placePackage(pkg: PrintCutPackage, pageIndex: number): Promise<void> {
  const canvas = getCanvas();
  if (!canvas) throw new Error(t('Canvas not ready'));
  const state = useEditor.getState();
  const page = pkg.pages[pageIndex];
  const wPx = pkg.sheet.w * MM_TO_PX;
  const hPx = pkg.sheet.h * MM_TO_PX;

  // The document is the sheet.
  state.setDoc({ width: wPx, height: hPx, dpi: 96 });
  resizeCanvas(wPx, hPx);
  canvas.discardActiveObject();
  canvas.remove(...canvas.getObjects());

  // One artboard, the sheet itself, at the origin the cut lines count from.
  const artboards: Artboard[] = [{
    id: `ab-pkg-${Date.now().toString(36)}`, name: artboardName(pkg, page), x: 0, y: 0, width: wPx, height: hPx,
  }];
  state.setArtboards(artboards);
  try { localStorage.setItem(ARTBOARDS_KEY, JSON.stringify(artboards)); } catch { /* quota — the in-memory list still works */ }
  try { window.dispatchEvent(new CustomEvent('vector:artboards-changed')); } catch { /* ignore */ }

  // The artwork at true size: as many px wide as the sheet is mm.
  if (page.print) {
    const img = await fabric.FabricImage.fromURL(page.print.dataUrl);
    img.set({ left: 0, top: 0, scaleX: wPx / (img.width || 1), scaleY: hPx / (img.height || 1), ...SHEET_LOCK });
    (img as NameHolder).name = t('Print artwork');
    (img as { _src?: string })._src = page.print.dataUrl;
    canvas.add(img);
  }

  // The cut lines — cut paths, not objects, so nothing of them prints.
  state.setCutPaths(page.cuts.map((c) => ({ ...c })));
  canvas.requestRenderAll();
  pushHistory();
  zoomToArtboard({ x: 0, y: 0, width: wPx, height: hPx });
  current = { pkg, objectIds: new Set(canvas.getObjects().map((o) => (o as { _id?: string })._id ?? '')) };

  // The Print dialog, preset for this sheet: its page, 1:1, no margins and
  // no prep — the artwork already carries its bleed, and prep would grow
  // the page. Prep unfolded: "Print then cut" lives there.
  const preset: PrintOptions = { ...sheetPageSize(pkg.sheet), fit: 'actual', marginMm: 0 };
  const prep: PrintPrep = { ...defaultPrintPrep };
  useEditor.getState().setPrintPreset({ opts: preset, prep, openPrep: true });
  useEditor.getState().setModal('showPrint', true);

  toastPackage(pkg, page);
}

/* ------------------------------------------------------------------ */
/* The summary toast                                                   */
/* ------------------------------------------------------------------ */

function kindLabel(kind: 'outline' | 'kiss' | 'perf'): string {
  if (kind === 'kiss') return t('kiss-cut');
  if (kind === 'perf') return t('perforating cut');
  return t('through-cut');
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);

function toastPackage(pkg: PrintCutPackage, page: PackagePage): void {
  const kinds = new Set(page.cuts.map((c) => c.kind));
  const kind = kinds.size === 1 ? kindLabel([...kinds][0] as 'outline' | 'kiss' | 'perf') : t('mixed cut kinds');
  const parts = [
    pkg.jobId ?? pkg.name,
    pkg.pages.length > 1 ? tf('Page {n} of {total}', { n: page.page, total: pkg.pages.length }) : tf('{w} × {h} mm sheet', { w: fmt(pkg.sheet.w), h: fmt(pkg.sheet.h) }),
    tf('{n} cut lines — {kind}', { n: page.cuts.length, kind }),
  ];
  const margins = cutFrameMm(page.cuts, pkg.sheet);
  if (margins) parts.push(tf('cut frame {t} mm from the top, {l} left, {r} right, {b} bottom', { t: fmt(margins.top), l: fmt(margins.left), r: fmt(margins.right), b: fmt(margins.bottom) }));
  const same = identicalPages(pkg);
  if (same > 1) parts.push(tf('{n} identical pages — print {n} copies of this sheet', { n: same }));
  for (const note of pkg.notes) parts.push(tf(note.key, note.params ?? {}));

  const actions: Array<{ label: string; onClick: () => void }> = [];
  const total = pkg.pages.length;
  const sameLayout = same > 1;
  if (total > 1 && !sameLayout && page.page < total) {
    actions.push({ label: t('Next page'), onClick: () => { void showPrintCutPackagePage(page.page + 1); } });
  }
  if (total > 1 && !sameLayout && page.page > 1) {
    actions.push({ label: t('Previous page'), onClick: () => { void showPrintCutPackagePage(page.page - 1); } });
  }
  toast.success(parts.join(' · '), { title: t('Print-cut package imported'), duration: actions.length ? 20000 : 12000, actions });
}
