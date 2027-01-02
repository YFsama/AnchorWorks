/**
 * The placement picture — what the machine will do, drawn the way the
* operator stands in front of it: the material, the start point (⊕) in its
 * corner, and the job as the blade will travel it — up the sheet for a
 * bottom-left origin, down for a top-left one — copies in a row, rows of
 * them along the feed direction. Labels and markers keep one on-screen size
 * whatever the zoom.
 *
 * The dialog's classic CutPreview shows the DESIGN (document space, the
 * cut lines over the artwork). This one shows the MACHINE's view, so the two
 * questions an operator actually has are answered at a glance: where does
 * it start, and how much material does it take. Everything is in machine
 * millimetres from the origin; the geometry comes from cutPreview.ts
 * `previewGeometry`, the same mapping the generator and the canvas overlay
 * use, so the picture cannot drift from what is sent.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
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
  /** Rows along the feed direction and the gap between them (mm); one row unless told. */
  rows?: number;
  rowGapMm?: number;
  /** The page's size (mm) for 'page' placement: the picture is then drawn
   *  to its width and says how far the design sits from its right and
   *  bottom edges — the two numbers AIDCut shows as 右侧 / 底端. */
  pageWidthMm?: number;
  pageHeightMm?: number;
  className?: string;
}

/** How far the drawn material reaches past the job's far edge before it is
 *  cut off with a "there is more" edge: a 50 mm sticker on a 10 m roll must
 *  still be visible, and so must the sheet a page-placed job sits on. */
const SHEET_PAST_JOB = { fraction: 0.35, mm: 16 };

/** Past this far along the material the picture warns: whether a board takes
 *  such coordinates in one job is not known for every clone (80 000 plotter
 *  units is beyond the 16-bit range classic HP-GL was written for). */
const LONG_ARRAY_MM = 2000;

export function PlotterPlacement({
  paths, originBottomLeft, mirror, materialLengthMm, materialWidthMm, placement, copies, copyGapMm, rows = 1, rowGapMm, pageWidthMm, pageHeightMm, className,
}: PlotterPlacementProps) {
  const t = useT();
  const geo = useMemo(() => previewGeometry({
    paths, originBottomLeft, paperHeightMm: materialLengthMm, mirror, placement, materialWidthMm, copies, copyGapMm, rows, rowGapMm,
  }), [paths, originBottomLeft, materialLengthMm, mirror, placement, materialWidthMm, copies, copyGapMm, rows, rowGapMm]);
  // The SVG's own box, so that labels and markers keep one on-screen size
  // whatever the zoom: a 20 mm sticker and a 2 m banner read the same.
  const svgRef = useRef<SVGSVGElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return; // jsdom has none
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      setBox(prev => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const mb = geo.machineBboxMm;
  if (!mb || paths.length === 0) return null;

  const jobW = mb.x1 - mb.x0;
  const jobH = mb.y1 - mb.y0;
  // Drawn copies — the picture's own limit (geo.outside counts them all):
  // the array in job order, the first copy left out (it is the job itself).
  const n = Math.min(50, geo.copies);
  const m = Math.min(50, geo.rows);
  // The generator's own pitch (plotter.ts replicateJob): the job's far edge plus the gap — not the job's width, which would tighten a page-placed row.
  const pitch = mb.x1 + Math.max(0, copyGapMm);
  const pitchY = mb.y1 + Math.max(0, rowGapMm ?? copyGapMm);
  const offsets: Array<[number, number]> = [];
  for (let r = 0; r < m; r++) {
    for (let c = 0; c < n; c++) {
      if (r === 0 && c === 0) continue;
      if (offsets.length >= 50) break;
      offsets.push([c * pitch, r * pitchY]);
    }
  }
  // The far edge of the whole array along the feed direction.
  const farY = mb.y1 + (geo.rows - 1) * pitchY;
  const rowW = mb.x1 + (n - 1) * pitch - mb.x0;
  const outsideCount = geo.outside.reduce((acc, flag) => acc + (flag ? 1 : 0), 0);

  // The material as drawn: the real thing up to a comfortable overhang past
  // the job's far edge (a page-placed job sits some way into the sheet),
  // then a cut-off edge that says "it goes on". Its width fills the picture
  // unless a known material is narrower than that.
  // Page placement without a told material width: the sheet is the page.
  const matW = materialWidthMm !== null && materialWidthMm > 0
    ? materialWidthMm
    : placement === 'page' && pageWidthMm !== undefined && pageWidthMm > 0 ? pageWidthMm : null;
  // How far the design sits from the page's right and bottom edges (document
  // mm; the design as drawn, whatever the machine does with the sheet).
  const edges = placement === 'page' && pageWidthMm !== undefined && pageHeightMm !== undefined && pageWidthMm > 0 && pageHeightMm > 0 && geo.bboxMm
    ? { right: Math.max(0, pageWidthMm - geo.bboxMm.x1), bottom: Math.max(0, pageHeightMm - geo.bboxMm.y1) }
    : null;
  const matH = materialLengthMm > 0 ? materialLengthMm : jobH;
  const shownH = Math.min(matH, Math.max(farY * (1 + SHEET_PAST_JOB.fraction) + SHEET_PAST_JOB.mm, 36));
  const cutH = matH > shownH + 0.5;

  // Screen space: machine (0,0) is the origin. A bottom-left origin has the
  // material run UP the screen (+Y is up) with the job above it; a top-left
  // one has it run DOWN the screen with the job below — the sheet as the
  // operator faces the machine. The sheet is shown at least as far as the
  // job's far edge (machine Y = mb.y1), whatever its distance from the origin.
  const dirY = originBottomLeft ? -1 : 1;
  const sy = (machineY: number): number => dirY * machineY;
  const span = Math.max(shownH, farY);

  // The viewBox takes the box's aspect ratio, so the sheet fills the picture
  // instead of a small drawing in the middle of it; the margin is a fixed
  // number of pixels, where the labels live. Two passes: the margin in
  // millimetres depends on the scale, which depends on the margin.
  const aspect = box.w > 0 && box.h > 0 ? box.w / box.h : 2.2;
  const fit = (marginMm: number) => {
    const h = span + marginMm * 2;
    const w = Math.max(rowW + marginMm * 2, h * aspect);
    const scale = box.w > 0 && box.h > 0 ? Math.min(box.w / w, box.h / h) : 180 / h;
    return { h, w, scale };
  };
  const first = fit(12);
  const { h: vbH, w: vbW, scale } = fit(Math.max(12, 20 / first.scale));
  const margin = (vbH - span) / 2;
  const px = (n: number): number => n / scale; // viewBox units that draw as n px
  const vb = `${-margin} ${dirY < 0 ? -span - margin : -margin} ${vbW} ${vbH}`;

  const shownW = matW !== null ? Math.min(matW, vbW - margin * 2) : vbW - margin * 2;
  const cutW = matW !== null && matW > shownW + 0.5;

  const bladePaths = geo.ghostPaths ?? paths;
  const pts = (p: CutPath, dx = 0, dy = 0): string => p.points
    .map(([x, y]) => `${(geo.toMachineX(x) + dx).toFixed(2)},${sy(geo.toMachineY(y) + dy).toFixed(2)}`)
    .join(' ');
  // Whole sentences, not glued words: Chinese word order is not English's.
  const note = placement === 'job'
    ? (originBottomLeft ? t('The design’s bottom-left corner starts here') : t('The design’s top-left corner starts here'))
    : (originBottomLeft
        ? t('The page’s bottom-left corner is here — the design cuts where it sits on the page')
        : t('The page’s top-left corner is here — the design cuts where it sits on the page'));
  // Job size, outside the job, kept clear of the Y label when the job is narrow.
  const sizeLabel = `${Math.round(jobW)} × ${Math.round(jobH)} mm${n > 1 || geo.rows > 1 ? ` · ${geo.copies} × ${geo.rows}` : ''}`;
  const labelX = Math.max(mb.x0 + jobW / 2, (6 + sizeLabel.length * 3.1) / scale);
  // Above the job's far edge for a bottom-left origin, below it for a top-left one — away from the start point either way.
  const sizeY = originBottomLeft ? sy(farY) - px(9) : sy(farY) + px(15);

  return (
    <div className={`flex min-h-0 flex-col ${className ?? ''}`}>
      <svg
        ref={svgRef}
        viewBox={vb}
        className="block min-h-0 w-full flex-1"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('Placement preview: the start point and the job on the material')}
        data-testid="plotter-placement"
        data-placement-origin={originBottomLeft ? 'bottom-left' : 'top-left'}
        data-placement-mode={placement}
        data-placement-outside={outsideCount || undefined}
      >
        {/* Material: a light sheet from the origin along +X and into the feed direction. */}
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
          <text x={shownW} y={sy(shownH / 2)} fontSize={px(12)} fill="var(--muted)" textAnchor="middle" dominantBaseline="middle">⋯</text>
        )}
        {cutH && (
          <text x={shownW / 2} y={sy(shownH)} fontSize={px(12)} fill="var(--muted)" textAnchor="middle" dominantBaseline="middle">⋯</text>
        )}
        {/* Copies 2..N, rows 2..M: faint outlines at the output's own pitches. */}
        {offsets.length > 0 && bladePaths.map(p => (
          <g key={`copies-${p.id}`} opacity={0.3}>
            {offsets.map(([dx, dy], k) => (
              <polyline
                key={k}
                points={pts(p, dx, dy)}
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
        {/* Axes from the start point: +X right, +Y into the material. They
            run along the job's own edges on purpose — that corner IS the
            origin — and every length here is a fixed number of pixels. */}
        <g stroke="var(--accent2)" strokeWidth={1.4} vectorEffect="non-scaling-stroke" fill="var(--accent2)">
          <line x1={px(12)} y1={0} x2={px(32)} y2={0} />
          <polygon points={`${px(32)},0 ${px(25)},${px(-4)} ${px(25)},${px(4)}`} stroke="none" />
          <line x1={0} y1={dirY * px(12)} x2={0} y2={dirY * px(32)} />
          <polygon points={`0,${dirY * px(32)} ${px(-4)},${dirY * px(25)} ${px(4)},${dirY * px(25)}`} stroke="none" />
        </g>
        <text x={px(38)} y={px(4)} fontSize={px(10)} fill="var(--accent2)">X</text>
        <text x={px(-4)} y={originBottomLeft ? -px(36) : px(44)} fontSize={px(10)} fill="var(--accent2)" textAnchor="end">Y</text>
        {/* Start point ⊕: the machine origin. */}
        <circle cx={0} cy={0} r={px(6)} fill="var(--panel)" stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <line x1={px(-9)} y1={0} x2={px(9)} y2={0} stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <line x1={0} y1={px(-9)} x2={0} y2={px(9)} stroke="var(--accent2)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {/* Job size; page placement adds the offset from the start point. */}
        <text x={labelX} y={sizeY} fontSize={px(10)} fill="var(--ink)" textAnchor="middle" data-testid="plotter-placement-size">
          {sizeLabel}
        </text>
        {placement === 'page' && (mb.x0 > 0.5 || mb.y0 > 0.5) && (
          <text x={labelX} y={sizeY + dirY * px(12)} fontSize={px(9)} fill="var(--muted)" textAnchor="middle">
            {t('From origin')}: X {Math.round(mb.x0)} · Y {Math.round(mb.y0)} mm
          </text>
        )}
      </svg>
      <div className="mt-1 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted" data-testid="plotter-placement-note">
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
        {edges && (
          <span className="text-ink tabular-nums" data-testid="plotter-placement-edges">
            {t('Right edge {r} mm · Bottom edge {b} mm').replace('{r}', String(Math.round(edges.right))).replace('{b}', String(Math.round(edges.bottom)))}
          </span>
        )}
        {mirror && <span className="text-warning">{t('Mirrored: the machine cuts a left-right flipped copy.')}</span>}
        {outsideCount > 0 && (
          <span className="text-danger" role="alert">{outsideCount} {t(outsideCount === 1 ? 'path outside the material' : 'paths outside the material')}</span>
        )}
        {geo.rows > 1 && farY > LONG_ARRAY_MM && (
          <span className="text-warning" data-testid="plotter-placement-long">
            {t('The array runs {a} mm along the material — whether a board takes that much in one job differs; if the cutter stops, send fewer rows at a time.').replace('{a}', String(Math.round(farY)))}
          </span>
        )}
      </div>
    </div>
  );
}
