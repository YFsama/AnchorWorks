/**
 * Page-size resolution for every print path — print (printer.ts), PDF
 * export (io2.ts), the print preview and the print-then-cut handoff all
 * ask this module, so they can never disagree about how big a page is.
 *
 * Kept dependency-free on purpose: printer.ts re-exports these names (the
 * historical import path) while heavier consumers import from here, which
 * keeps the module graph acyclic.
 */

export type BuiltInPageSize = 'A4' | 'A3' | 'Letter' | 'Legal';

export interface PrintOptions {
  /** A built-in page id, or the id of a paper size a printer profile adds
   *  (see `paperSizes` in printerProfiles.ts) — then `pageMm` carries its
   *  size, so a job prints even after the profile itself is deleted. */
  pageSize: BuiltInPageSize | string;
  orientation: 'portrait' | 'landscape';
  fit: 'actual' | 'fit' | 'fill';
  marginMm: number;
  /** Portrait size in mm of a profile-defined page. Ignored for the
   *  built-ins, whose sizes are fixed. */
  pageMm?: [number, number];
}

export const PAGE_DIMS_MM: Record<BuiltInPageSize, [number, number]> = {
  A4: [210, 297],
  A3: [297, 420],
  Letter: [216, 279],
  Legal: [216, 356],
};

/** `pageSize` of a page that is none of the built-ins and no printer's own:
 *  the print-cut package importer leaves the package's sheet selected under
 *  this id, its millimetres in `pageMm`, and the Print dialog lists it as a
 *  row of its own. */
export const PACKAGE_SHEET_PAGE_ID = 'print-cut-sheet';

export function isBuiltInPageSize(size: string): size is BuiltInPageSize {
  return Object.prototype.hasOwnProperty.call(PAGE_DIMS_MM, size);
}

/** Portrait page size (mm) for a page id: the built-in's, else the
 *  profile size that travelled with the options, else A4 — a job whose
 *  custom page went missing still prints, on the most common sheet. */
export function pageSizeMm(pageSize: string, pageMm?: [number, number]): [number, number] {
  if (isBuiltInPageSize(pageSize)) return [PAGE_DIMS_MM[pageSize][0], PAGE_DIMS_MM[pageSize][1]];
  if (pageMm && pageMm.length === 2 && pageMm.every((v) => Number.isFinite(v) && v > 0)) {
    return [pageMm[0], pageMm[1]];
  }
  return [PAGE_DIMS_MM.A4[0], PAGE_DIMS_MM.A4[1]];
}

/** Page size with the orientation applied. */
export function orientedPageSizeMm(opts: Pick<PrintOptions, 'pageSize' | 'orientation' | 'pageMm'>): [number, number] {
  const [w, h] = pageSizeMm(opts.pageSize, opts.pageMm);
  return opts.orientation === 'portrait' ? [w, h] : [h, w];
}

/** The default PrintOptions every new profile / prefs blob starts from. */
export const DEFAULT_PRINT_OPTIONS: Readonly<PrintOptions> = Object.freeze({
  pageSize: 'A4',
  orientation: 'portrait',
  fit: 'fit',
  marginMm: 10,
});
