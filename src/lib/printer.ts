import { exportSVG } from './io';
import { callNative, isTauri } from './runtime';
import { toast } from './toast';
import { t } from './i18n';
import { hasPrep, renderTrimMarksSVG, type PrintPrep } from './printPrep';
import { fmtMm, printLayout, printSheetAndBox, svgViewBox, type PrintPlacement } from './printLayout';
import {
  DEFAULT_PRINT_OPTIONS, isBuiltInPageSize, orientedPageSizeMm, PACKAGE_SHEET_PAGE_ID, PAGE_DIMS_MM, pageSizeMm,
  type BuiltInPageSize, type PrintOptions,
} from './printPage';

// Page-size resolution lives in printPage.ts — dependency-free, so the
// layout / preview / hand-off can import it without a cycle. Re-exported
// here because this is the import path every print call site has always used.
export { DEFAULT_PRINT_OPTIONS, isBuiltInPageSize, orientedPageSizeMm, PACKAGE_SHEET_PAGE_ID, PAGE_DIMS_MM, pageSizeMm };
export type { BuiltInPageSize, PrintOptions };
export type { PrintPlacement } from './printLayout';

/* ------------------------------------------------------------------ */
/* Print transport plumbing — shared by printer.ts and io3.ts         */
/* ------------------------------------------------------------------ */

/**
 * The document pieces every print path produces: a print-scoped stylesheet
 * (starts with the `@page` rule) and the body markup that goes on the
 * page(s). Kept as data rather than a finished HTML string so each
 * transport can assemble what it needs — the iframe path wraps it in a
 * standalone document, the native path scopes it inside the main document.
 */
export interface PrintPayload {
  css: string;
  body: string;
  /** Standalone-document title (iframe transport only — kept so the web
   *  output stays byte-identical to the pre-helper era). */
  title?: string;
  /** Auto-print debounce for the iframe transport's onload script. */
  delayMs?: number;
  /** How long the hidden print iframe stays in the DOM before removal.
   *  Image-heavy payloads (multi-page PDF, tile print) can take seconds to
   *  fire onload → print; removing the iframe too early silently cancels
   *  the print. Defaults to 5000; the heavy paths pass 8000 to match their
   *  pre-refactor margin. */
  iframeRemovalMs?: number;
  /** Runs once the print is over — the OS dialog closed (native path) or
   *  the iframe went away — so a caller can undo what it set up for the
   *  print (the paper tray the Print dialog preselected). */
  onDone?: () => void;
}

export type PrintTransport = 'iframe' | 'native';

/**
 * Pure environment → transport decision (unit tested; call sites inject the
 * flag so tests never depend on the real Tauri globals).
 *
 * Web/PWA/Electron: hidden iframe + `window.print()` — the historical path.
 * Tauri shell: `window.print()` inside an embedded WKWebView/WebKitGTK is
 * exactly the environment where it silently does nothing, so the content is
 * injected into the main document and printed via the Rust `print_native`
 * command (wry's real PrintOperation).
 */
export function pickPrintTransport(tauriEnv: boolean): PrintTransport {
  return tauriEnv ? 'native' : 'iframe';
}

/** Assemble the standalone document the iframe transport writes. Mirrors
 *  the exact markup the three call sites used to inline (same title, same
 *  debounce script) so web behaviour is unchanged. */
export function buildPrintDocumentHtml(payload: PrintPayload): string {
  const title = payload.title ?? 'Print';
  const delay = payload.delayMs ?? 200;
  return `<!doctype html><html><head><title>${title}</title><style>${payload.css}</style></head><body>
    ${payload.body}
    <script>window.onload = () => { setTimeout(() => { window.print(); }, ${delay}); };</script>
  </body></html>`;
}

/** Entry point for every print path: picks the transport for the current
 *  shell and dispatches. Callers only ever build a PrintPayload. */
export function printHtmlDocument(payload: PrintPayload): void {
  if (pickPrintTransport(isTauri()) === 'native') {
    printInMainDocument(payload);
  } else {
    spawnPrintIframe(buildPrintDocumentHtml(payload), payload.iframeRemovalMs ?? 5000, payload.onDone);
  }
}

const NATIVE_PRINT_ROOT_ID = 'anchorworks-native-print-root';
const NATIVE_PRINT_STYLE_ID = 'anchorworks-native-print-style';

/**
 * Native-shell print: mount the payload into the main document inside a
 * container that is `display:none` on screen, with a scoped stylesheet that
 * (only) under `@media print` hides the entire app UI and shows the
 * container. The webview then hands its DOM to wry's PrintOperation via the
 * Rust `print_native` command — both WKWebView and WebKitGTK render print
 * media, so the payload's `@page` size/margins apply exactly as they did in
 * the iframe document (index.css declares no print rules of its own, so
 * there is nothing to fight with).
 */
function printInMainDocument(payload: PrintPayload): void {
  // Drop leftovers from an earlier native print (crashed dialog, killed
  // window) so a stale payload can never bleed into this one.
  document.getElementById(NATIVE_PRINT_ROOT_ID)?.remove();
  document.getElementById(NATIVE_PRINT_STYLE_ID)?.remove();

  const style = document.createElement('style');
  style.id = NATIVE_PRINT_STYLE_ID;
  style.textContent = `
    #${NATIVE_PRINT_ROOT_ID} { display: none; }
    @media print {
      body > *:not(#${NATIVE_PRINT_ROOT_ID}) { display: none !important; }
      #${NATIVE_PRINT_ROOT_ID} { display: block !important; }
      ${payload.css}
    }`;

  const root = document.createElement('div');
  root.id = NATIVE_PRINT_ROOT_ID;
  root.innerHTML = payload.body;

  document.body.append(style, root);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('afterprint', onAfterPrint);
    document.getElementById(NATIVE_PRINT_ROOT_ID)?.remove();
    document.getElementById(NATIVE_PRINT_STYLE_ID)?.remove();
    // The dialog is closed: whatever the caller staged for this print can go.
    try { payload.onDone?.(); } catch { /* the print itself already happened */ }
  };
  // Primary cleanup signal: `afterprint` fires in the main window once the
  // OS print dialog has actually finished (WebView2 evals window.print(),
  // which fires it natively; WKWebView/WebKitGTK fire it around the print
  // operation). The 500 ms settle below is only the fallback for backends
  // that resolve the invoke early without surfacing afterprint.
  const onAfterPrint = () => cleanup();
  window.addEventListener('afterprint', onAfterPrint);
  // Failsafe: if the invoke never settles (webview killed mid-dialog), the
  // print styles must not outlive the attempt by forever hiding nothing.
  const failsafe = window.setTimeout(cleanup, 5 * 60_000);

  void (async () => {
    try {
      // One layout frame so the webview applies the print stylesheet before
      // wry snapshots the DOM into the print surface.
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
      await callNative('print_native', undefined, () => {});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err), { title: t('Print failed') });
    } finally {
      // Settle window for backends that resolve the invoke while the dialog
      // is still up — afterprint (if the backend fires it) wins the race.
      window.setTimeout(() => {
        window.clearTimeout(failsafe);
        cleanup();
      }, 500);
    }
  })();
}

/** Open a hidden iframe with print-ready HTML, then invoke window.print.
 *  Web/PWA/Electron path — unchanged from the pre-helper era. */
function spawnPrintIframe(html: string, removalMs: number, onDone?: () => void) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => { iframe.remove(); onDone?.(); }, removalMs);
}

/** Strip an exported SVG document down to its content, re-rooted in a `<g>`
 *  that carries the namespaces the markup inside relies on. */
function svgContent(svg: string): string {
  return svg
    .replace(/<\?xml[^?]*\?>/, '')
    .replace(/<!DOCTYPE[^>]*>/, '')
    .replace(/<svg\b[^>]*>/i, '<g xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xml:space="preserve">')
    .replace(/<\/svg>\s*$/, '</g>');
}

/**
 * The page SVG: the artwork placed and scaled exactly as `printLayout`
 * says, inside a clipping box, with the prep marks drawn around that box.
 *
 * The artwork sits in an inner `<svg>` that carries the document's viewBox
 * and an explicit position and size — the one construction a browser scales
 * by. (A viewBox-less wrapper with `preserveAspectRatio` scales nothing:
 * the canvas SVG's own width/height get taken literally, which is how the
 * prep path used to print the canvas at 1 px = 1 mm, cropped to the trim
 * box.) `overflow="hidden"` on the box does the clipping that CSS
 * `object-fit: cover` never applied to an inline SVG, so 'fill' and
 * 'actual' really are cut off where they leave the box.
 */
export function renderPrintPageSvg(svg: string, opts: PrintOptions, prep?: PrintPrep): string {
  const { sheet, box } = printSheetAndBox(opts, prep);
  const prepOn = hasPrep(prep);
  // Without prep the margin lives in @page, so the page div — and the root
  // viewBox — covers only the box; with prep it covers the whole sheet.
  const rootW = prepOn ? sheet.w : box.w;
  const rootH = prepOn ? sheet.h : box.h;
  // A nested <svg x y> translates the coordinate system of its children, so
  // the artwork is placed relative to the clipping box it sits in.
  const clipX = prepOn ? box.x : 0;
  const clipY = prepOn ? box.y : 0;
  const viewBox = svgViewBox(svg);
  const layout = viewBox ? printLayout(viewBox.w, viewBox.h, opts, prep) : null;
  // No measurable document: embed it as exported, unscaled.
  const art = viewBox && layout
    ? `<svg x="${fmtMm(layout.art.x - box.x)}" y="${fmtMm(layout.art.y - box.y)}" width="${fmtMm(layout.art.w)}" height="${fmtMm(layout.art.h)}" viewBox="${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}">${svgContent(svg)}</svg>`
    : svg;
  const marks = prepOn
    ? `<g transform="translate(${fmtMm(clipX)} ${fmtMm(clipY)})">${renderTrimMarksSVG(box.w, box.h, prep)}</g>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtMm(rootW)}mm" height="${fmtMm(rootH)}mm" viewBox="0 0 ${fmtMm(rootW)} ${fmtMm(rootH)}">
      <svg x="${fmtMm(clipX)}" y="${fmtMm(clipY)}" width="${fmtMm(box.w)}" height="${fmtMm(box.h)}" overflow="hidden">${art}</svg>${marks}
    </svg>`;
}

/** Print the current canvas. Under the Tauri shell the payload is printed
 *  through the native PrintOperation (`print_native`); in a browser it goes
 *  through the hidden-iframe + `window.print()` path. See
 *  `pickPrintTransport` for why the shell can't rely on `window.print()`.
 *
 *  With prep, @page is the grown sheet with no margin — the marks need
 *  every mm of it, and the printer's own unprintable band is accounted for
 *  by `prepMarkMarginMm`. Without, @page keeps the page margin so the
 *  driver's band stacks with it. The `svg` rule is scoped to the root
 *  element so no engine's CSS sizing can reach the nested viewports.
 *
 *  Returns what it placed (null for a document with no measurable size) —
 *  the print-then-cut handoff records it with the job. */
export function printCanvas(opts: PrintOptions, prep?: PrintPrep, hooks?: { onDone?: () => void }): PrintPlacement | null {
  const svg = exportSVG();
  const viewBox = svgViewBox(svg);
  const layout = viewBox ? printLayout(viewBox.w, viewBox.h, opts, prep) : null;
  const prepOn = hasPrep(prep);
  const [pw, ph] = orientedPageSizeMm(opts);
  const m = Math.max(0, opts.marginMm);
  const { sheet } = printSheetAndBox(opts, prep);
  const pageCss = prepOn
    ? `@page { size: ${fmtMm(sheet.w)}mm ${fmtMm(sheet.h)}mm; margin: 0; marks: crop; }`
    : `@page { size: ${pw}mm ${ph}mm; margin: ${m}mm; }`;
  const pageW = prepOn ? sheet.w : pw - m * 2;
  const pageH = prepOn ? sheet.h : ph - m * 2;

  printHtmlDocument({
    title: 'Print',
    delayMs: 100,
    css: `
    ${pageCss}
    html, body { margin: 0; padding: 0; background: white; }
    .page { width: ${fmtMm(pageW)}mm; height: ${fmtMm(pageH)}mm; }
    .page > svg { display: block; width: 100%; height: 100%; }`,
    body: `<div class="page">${renderPrintPageSvg(svg, opts, prep)}</div>`,
    onDone: hooks?.onDone,
  });
  return viewBox && layout ? { viewBox, layout } : null;
}

/** Print an already-composed image (PNG data URL) at an EXACT physical size —
 *  the production-sheet hand-off: buildProductionPreview composes the imposed
 *  sheet at sheetW×sheetH mm and this sends it to the printer 1:1 (@page
 *  sized to the sheet with margin 0, the img at the same W×H mm), so the
 *  OS dialog's 100% / Actual-size setting is the only correct one and the
 *  registration marks stay dimensionally true.
 *
 *  Routes through the shared transport chain exactly like printCanvas
 *  (printHtmlDocument / pickPrintTransport): hidden iframe + window.print()
 *  on the web, the native PrintOperation under Tauri. Returns false WITHOUT
 *  printing when the arguments are unusable (empty URL, non-finite or ≤0
 *  size) or when no transport can run in this environment (the DOM mount the
 *  transport needs throws) — callers toast a fallback. */
export function printImageAtSize(url: string, widthMm: number, heightMm: number): boolean {
  if (!url || !Number.isFinite(widthMm) || !Number.isFinite(heightMm) || widthMm <= 0 || heightMm <= 0) {
    return false;
  }
  try {
    printHtmlDocument({
      title: 'Print',
      delayMs: 100,
      // Image payloads decode slowly — keep the hidden iframe alive as long
      // as the heavy print paths do (see PrintPayload.iframeRemovalMs).
      iframeRemovalMs: 8000,
      css: `@page { size: ${widthMm}mm ${heightMm}mm; margin: 0; }
      html, body { margin: 0; padding: 0; background: white; }
      img { display: block; width: ${widthMm}mm; height: ${heightMm}mm; }`,
      body: `<img src="${url}" alt="">`,
    });
    return true;
  } catch {
    // No usable print transport (no DOM / blocked mount) — caller decides
    // how to surface it.
    return false;
  }
}
