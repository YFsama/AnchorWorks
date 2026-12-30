/**
 * The placement picture — what the machine will do, drawn the way the
 * operator stands in front of it: the material, the start point (⊕) in its
 * corner, and the job as the blade will travel it, Y up, copies in a row.
 *
 * The dialog's classic CutPreview shows the DESIGN (document space, the
 * cut lines over the artwork). This one shows the MACHINE's view, so the two
 * questions an operator actually has are answered at a glance: where does
 * it start, and how much material does it take. Everything is in machine
 * millimetres from the origin; the geometry comes from cutPreview.ts
 * `previewGeometry`, the same mapping the generator and the canvas overlay
 * use, so the picture cannot drift from what is sent.
 */

import { useMemo } from 'react';
import { useT } from '../lib/i18n';
import { previewGeometry } from '../lib/cutPreview';
import type { CutPath } from '../store/editor';

export interface PlotterPlacementProps {
  /** The job's cut paths, document mm (the dialog's `previewPaths`). */
  paths: CutPath[];
  originBottomLeft: boolean;
  mirror: boolean;
  /** Page / material length from the origin line (mm). */
  materialLengthMm: number;
  /** Material width (mm) when told; null = unknown. */
  materialWidthMm: number | null;
  /** 'job' (default): the job's corner is the origin; 'page': the page corner is. */
  placement: 'job' | 'page';
  /** Copies in the row and the gap between them (mm). */
  copies: number;
  copyGapMm: number;
  className?: string;
}

/** How far the drawn material may exceed the job before it is cut off with
 *  a "there is more" edge: a 50 mm sticker on a 10 m roll must still be
 *  visible. Fractions of the job's size. */
const MATERIAL_OVERHANG = 0.8;

export function PlotterPlacement({
  paths, originBottomLeft, mirror, materialLengthMm, materialWidthMm, placement, copies, copyGapMm, className,
}: PlotterPlacementProps) {
  const t = useT();
  const geo = useMemo(() => previewGeometry({
    paths, originBottomLeft, paperHeightMm: materialLengthMm, mirror, placement, materialWidthMm, copies, copyGapMm,
  }), [paths, originBottomLeft, materialLengthMm, mirror, placement, materialWidthMm, copies, copyGapMm]);

  const mb = geo.machineBboxMm;
  if (!mb || paths.length === 0) return null;

  const jobW = mb.x1 - mb.x0;
  const jobH = mb.y1 - mb.y0;
  // Drawn copies — the picture's own limit; the flag below (geo.outside) counts them all.
  const n = Math.min(50, geo.copies);
  // The generator's own pitch (plotter.ts replicateJob): the job's far edge plus the gap — not the job's width, which would tighten a page-placed row.
  const pitch = mb.x1 + Math.max(0, copyGapMm);
  const rowW = mb.x1 + (n - 1) * pitch - mb.x0;
  const outsideCount = geo.outside.reduce((acc, flag) => acc + (flag ? 1 : 0), 0);

  // The material as drawn: the real thing up to a comfortable overhang,
  // then a cut-off edge that says "it goes on".
  const matW = materialWidthMm !== null && materialWidthMm > 0 ? materialWidthMm : null;
  const matH = materialLengthMm > 0 ? materialLengthMm : jobH;
  const shownW = (matW !== null ? Math.min(matW, rowW * (1 + MATERIAL_OVERHANG) + 20) : rowW * 1.25 + 20);
  const shownH = Math.min(matH, Math.max(jobH * (1 + MATERIAL_OVERHANG) + 20, 40));
  const cutW = matW !== null && matW > shownW + 0.5;
  const cutH = matH > shownH + 0.5;

  // Screen space: machine (0,0) is the origin; SVG y = −machine y, so the
  // job always sits at screen y ∈ [−jobH, 0]. The material extends up the
  // screen for a bottom-left origin (+Y is up) and down for a top-left one.
  const margin = 16;
  const up = originBottomLeft ? Math.max(shownH, jobH) : jobH;
  const down = originBottomLeft ? 0 : Math.max(shownH, jobH);
  const vb = `${-margin} ${-up - margin} ${Math.max(shownW, rowW) + margin * 2} ${up + down + margin * 2}`;
  const sy = (machineY: number): number => -machineY;
  const bladePaths = geo.ghostPaths ?? paths;
  const pts = (p: CutPath, dx = 0): string => p.points
    .map(([x, y]) => `${(geo.toMachineX(x) + dx).toFixed(2)},${sy(geo.toMachineY(y)).toFixed(2)}`)
    .join(' ');
  // Whole sentences, not glued words: Chinese word order is not English's.
  const note = placement === 'job'
    ? (originBottomLeft ? t('The design’s bottom-left corner starts here') : t('The design’s top-left corner starts here'))
    : (originBottomLeft
        ? t('The page’s bottom-left corner is here — the design cuts where it sits on the page')
        : t('The page’s top-left corner is here — the design cuts where it sits on the page'));
  const sizeY = sy(mb.y1) - 9;
  const sizeLabel = `${Math.round(jobW)} × ${Math.round(jobH)} mm${n > 1 ? ` · ${n} ×` : ''}`;

  return (
    <div className={className}>
      <svg
        viewBox={vb}
        className="w-full h-full block"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('Placement preview: the start point and the job on the material')}
        data-testid="plotter-placement"
        data-placement-origin={originBottomLeft ? 'bottom-left' : 'top-left'}
        data-placement-mode={placement}
        data-placement-outside={outsideCount || undefined}
      >
        {/* Material: a light sheet from the origin along +X / +Y. */}
        <rect
          x={0}
          y={originBottomLeft ? -shownH : 0}
          width={shownW}
          height={shownH}
          fill="var(--accent2)"
          fillOpacity={0.07}
          stroke="var(--accent2)"
          strokeOpacity={0.55}
          strokeWidth={1}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
        {/* Cut-off edges: the material goes on beyond the picture. */}
        {cutW && (
          <text x={shownW} y={originBottomLeft ? -shownH / 2 : shownH / 2} fontSize={11} fill="var(--muted)" textAnchor="middle" dominantBaseline="middle">⋯</text>
        )}
        {cutH && (
          <text x={shownW / 2} y={originBottomLeft ? -shownH : shownH} fontSize={11} fill="var(--muted)" textAnchor="middle" dominantBaseline="middle">⋯</text>
        )}
        {/* Copies 2..N: faint outlines to the right, same pitch as the output. */}
        {n > 1 && bladePaths.map(p => (
          <g key={`copies-${p.id}`} opacity={0.3}>
            {Array.from({ length: n - 1 }, (_, k) => (
              <polyline
                key={k}
                points={pts(p, (k + 1) * pitch)}
                fill="none"
                stroke="#ff2e9a"
                strokeWidth={1}
                strokeDasharray="3 3"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        ))}
        {/* The job: the blade path (mirrored when the machine mirrors). */}
        {bladePaths.map((p, i) => (
          <polyline
            key={p.id}
            points={pts(p)}
            fill="none"
            stroke={geo.outside[i] ? 'var(--danger)' : '#ff2e9a'}
            strokeWidth={1.6}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {/* Axes from the start point: +X right, +Y along the material. */}
        <g stroke="var(--accent2)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" fill="var(--accent2)">
          <line x1={12} y1={0} x2={32} y2={0} />
          <polygon points="32,0 25,-4 25,4" stroke="none" />
          <line x1={0} y1={originBottomLeft ? -12 : 12} x2={0} y2={originBottomLeft ? -32 : 32} />
          <polygon points={originBottomLeft ? '0,-32 -4,-25 4,-25' : '0,32 -4,25 4,25'} stroke="none" />
        </g>
        <text x={38} y={4} fontSize={10} fill="var(--accent2)">X</text>
        <text x={-4} y={originBottomLeft ? -38 : 44} fontSize={10} fill="var(--accent2)" textAnchor="end">Y</text>
        {/* Start point ⊕: the machine origin. */}
        <circle cx={0} cy={0} r={6} fill="var(--panel)" stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <line x1={-9} y1={0} x2={9} y2={0} stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={-9} x2={0} y2={9} stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {/* Job size; page placement adds the offset from the start point. */}
        <text x={mb.x0 + jobW / 2} y={sizeY} fontSize={10} fill="var(--ink)" textAnchor="middle" data-testid="plotter-placement-size">
          {sizeLabel}
        </text>
        {placement === 'page' && (mb.x0 > 0.5 || mb.y0 > 0.5) && (
          <text x={mb.x0 + jobW / 2} y={sizeY - 12} fontSize={9} fill="var(--muted)" textAnchor="middle">
            {t('From origin')}: X {Math.round(mb.x0)} · Y {Math.round(mb.y0)} mm
          </text>
        )}
      </svg>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted" data-testid="plotter-placement-note">
        <span className="flex items-center gap-1 text-ink">
          <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-[var(--accent2)] text-[9px] leading-none text-[var(--accent2)]" aria-hidden="true">+</span>
          {t('Start point')}
          <span className="text-muted">· {note}</span>
        </span>
        {placement === 'job' && (
          <span className="text-ink" data-testid="plotter-placement-hint">
            {t('Park the blade where you want that corner, press Origin / Set on the machine’s panel, then Start cut.')}
          </span>
        )}
        {mirror && <span className="text-warning">{t('Mirrored: the machine cuts a left-right flipped copy.')}</span>}
        {outsideCount > 0 && (
          <span className="text-danger" role="alert">{outsideCount} {t(outsideCount === 1 ? 'path outside the material' : 'paths outside the material')}</span>
        )}
      </div>
    </div>
  );
}
