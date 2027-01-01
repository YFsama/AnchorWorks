import { useMemo, useId } from 'react';
import { getCanvas } from '../lib/canvasEngine';
import { hasPrep, renderTrimMarksSVG, type PrintPrep } from '../lib/printPrep';
import { fmtMm, printLayout, printSheetAndBox } from '../lib/printLayout';
import type { PrintOptions } from '../lib/printer';
import type { PrinterMargins } from '../lib/printerProfiles';

interface Props {
  opts: PrintOptions;
  prep?: PrintPrep;
  /** The picked printer's hardware unprintable margins — drawn as a red
   *  band along the sheet edges so an operator sees where a mark or a
   *  bleed would fall off. */
  hardware?: PrinterMargins | null;
  /** Bump to force a fresh raster of the canvas (e.g. each dialog open). */
  refreshKey?: unknown;
  className?: string;
}

/**
 * WYSIWYG print preview — the same `printLayout` the print itself renders
 * (printer.ts#printCanvas), drawn as an mm-space SVG of the whole sheet:
 * the clipping box, the artwork at its exact place and scale, any prep
 * marks, and the printer's unprintable band. The artwork is a raster
 * snapshot of the canvas (tainted-canvas safe).
 */
export function PrintPreview({ opts, prep, hardware, refreshKey, className }: Props) {
  const clipId = useId();

  const art = useMemo(() => {
    void refreshKey; // re-rasterise when the caller bumps this (e.g. dialog open)
    const c = getCanvas();
    if (!c) return null;
    // fabric's toDataURL renders through the viewport transform — the
    // zoomed, panned view — while the print lays the DOCUMENT out. Export
    // through an identity viewport so the preview is the sheet, not the
    // screen; the live canvas is not re-rendered in between, so nothing
    // flickers. (toCanvasElement saves and restores the transform itself.)
    const viewport = c.viewportTransform;
    try {
      c.viewportTransform = [1, 0, 0, 1, 0, 0];
      return { url: c.toDataURL({ format: 'png', multiplier: 1 }), w: c.width, h: c.height };
    } catch {
      return null; // tainted canvas (cross-origin image) — show the page only
    } finally {
      c.viewportTransform = viewport;
    }
  }, [refreshKey]);

  const prepActive = hasPrep(prep);
  const activePrep = prepActive ? prep : undefined;
  const { sheet, box } = printSheetAndBox(opts, activePrep);
  const layout = art ? printLayout(art.w, art.h, opts, activePrep) : null;
  // Without prep the box sits inside the page margin — shown as a dashed guide.
  const showMarginGuide = !prepActive && (box.x > 0 || box.y > 0);
  const unprintable = !!hardware && (hardware.left > 0 || hardware.top > 0 || hardware.right > 0 || hardware.bottom > 0);
  const marks = activePrep ? renderTrimMarksSVG(box.w, box.h, activePrep) : '';
  const bandW = sheet.w - (hardware?.left ?? 0) - (hardware?.right ?? 0);

  return (
    <svg viewBox={`0 0 ${fmtMm(sheet.w)} ${fmtMm(sheet.h)}`} className={className} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Print preview">
      <defs>
        <clipPath id={clipId}><rect x={fmtMm(box.x)} y={fmtMm(box.y)} width={fmtMm(box.w)} height={fmtMm(box.h)} /></clipPath>
      </defs>
      <rect x={0} y={0} width={fmtMm(sheet.w)} height={fmtMm(sheet.h)} fill="#ffffff" stroke="#c8c8c8" strokeWidth={0.3} vectorEffect="non-scaling-stroke" />
      {/* The box the artwork is fitted into and clipped by. */}
      <rect
        x={fmtMm(box.x)} y={fmtMm(box.y)} width={fmtMm(box.w)} height={fmtMm(box.h)}
        fill={prepActive ? '#fafafa' : 'none'}
        stroke={prepActive ? '#c8c8c8' : 'none'} strokeWidth={0.25} vectorEffect="non-scaling-stroke"
      />
      {layout && art && (
        <image
          href={art.url}
          x={fmtMm(layout.art.x)} y={fmtMm(layout.art.y)} width={fmtMm(layout.art.w)} height={fmtMm(layout.art.h)}
          preserveAspectRatio="none"
          clipPath={`url(#${clipId})`}
        />
      )}
      {/* Prep marks, in trim-box coordinates like the print draws them. */}
      {prepActive && <g transform={`translate(${fmtMm(box.x)} ${fmtMm(box.y)})`} dangerouslySetInnerHTML={{ __html: marks }} />}
      {showMarginGuide && (
        <rect
          x={fmtMm(box.x)} y={fmtMm(box.y)} width={fmtMm(box.w)} height={fmtMm(box.h)}
          fill="none" stroke="#d0d0d0" strokeWidth={0.25} strokeDasharray="2 2" vectorEffect="non-scaling-stroke"
        />
      )}
      {/* The printer's hardware band: nothing prints in here. */}
      {unprintable && hardware && (
        <g data-print-preview-unprintable fill="#e11d48" fillOpacity={0.16} stroke="#e11d48" strokeWidth={0.2} strokeOpacity={0.5} vectorEffect="non-scaling-stroke">
          <rect x={0} y={0} width={fmtMm(hardware.left)} height={fmtMm(sheet.h)} />
          <rect x={fmtMm(sheet.w - hardware.right)} y={0} width={fmtMm(hardware.right)} height={fmtMm(sheet.h)} />
          <rect x={fmtMm(hardware.left)} y={0} width={fmtMm(bandW)} height={fmtMm(hardware.top)} />
          <rect x={fmtMm(hardware.left)} y={fmtMm(sheet.h - hardware.bottom)} width={fmtMm(bandW)} height={fmtMm(hardware.bottom)} />
        </g>
      )}
    </svg>
  );
}
