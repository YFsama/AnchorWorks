/**
 * Cut records — the last sends with their bytes (plotterRecords), listed
 * the way AIDCut's 切割记录 lists them: name, type, quantity, size, when,
 * how it ended — and each one a click from "Cut again", or from "Resume" at
 * a path of the operator's choosing when it stopped part-way
 * (plotterResume).
 *
 * On the Cutting tab, collapsed until asked for: an ordinary job never
 * needs it, a spoiled sheet does.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, History, Play, RotateCcw, X } from 'lucide-react';
import { useT } from '../lib/i18n';
import { listCutRecords, type CutRecord } from '../lib/plotterRecords';
import { formatBytes } from '../lib/plotterJobMonitor';

const RESULT_LABEL = { ok: 'Finished', aborted: 'Stopped', error: 'Failed' } as const;

interface PlotterCutRecordsProps {
  /** Bumped by the dialog after every send, so a job shows its verdict. */
  version: number;
  busy: boolean;
  onRecut: (record: CutRecord) => void;
  onResume: (record: CutRecord, from: number) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
}

/** Time of day, with the date in front once it is not today. */
function stamp(ts: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString([], { month: 'numeric', day: 'numeric' })} ${time}`;
}

/** Paths 2..N of an HP-GL / DM-PL job can be sent on their own; one path
 *  or a G-code job cannot (plotterResume). */
const resumable = (r: CutRecord): boolean => r.lang !== 'gcode' && r.paths > 1;

export function PlotterCutRecords({ version, busy, onRecut, onResume, onDelete, onClear }: PlotterCutRecordsProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [resumeId, setResumeId] = useState<string | null>(null);
  const [from, setFrom] = useState(1);
  // The list opens below the More row, at the bottom of a scrolling pane:
  // bring it into view, or the click that opened it looks like a dead click.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (open && el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [open]);
  // Re-read on opening and after every send (`version`): the store is
  // outside React, and those two are its change signals.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const records = useMemo(() => listCutRecords(), [version, open]);
  const canSend = (r: CutRecord): boolean => r.payload !== '' && !busy;
  const noBytes = t('Too long to keep its bytes — listed, but it cannot be cut again.');
  const count = records.length;

  return (
    <div data-testid="plotter-records">
      <button
        type="button"
        className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-0.5"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        title={t('The last jobs with the bytes that went out — cut one again, or resume one that stopped.')}
        data-testid="plotter-records-toggle"
      >
        <History size={11} aria-hidden="true" />
        {t('Cut records')} ({count})
        {open ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
      </button>
      {open && (
        <div ref={listRef} className="mt-1 max-h-52 overflow-y-auto rounded border border-border bg-panel text-[11px]" data-testid="plotter-records-list">
          {count === 0 ? (
            <div className="px-2 py-2 text-muted" data-testid="plotter-records-empty">
              {t('No cut records yet — every job you send is kept here with its bytes.')}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {records.map(r => {
                const resuming = resumeId === r.id;
                return (
                  <li key={r.id} className="px-2 py-1" data-testid="plotter-record" data-result={r.result}>
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-3 shrink-0 text-center ${r.result === 'ok' ? 'text-success' : r.result === 'aborted' ? 'text-warning' : 'text-danger'}`}
                        title={t(RESULT_LABEL[r.result])}
                        aria-label={t(RESULT_LABEL[r.result])}
                      >
                        {r.result === 'ok' ? '✓' : r.result === 'aborted' ? '■' : '✕'}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        <span className="text-ink">{r.name || t('Untitled')}</span>
                        <span className="text-muted">
                          {' · '}{r.kind === 'job' ? t('Job') : t('Test cut')}
                          {' · '}{r.copies} × {r.rows}
                          {r.widthMm > 0 && r.heightMm > 0 ? ` · ${Math.round(r.widthMm)} × ${Math.round(r.heightMm)} mm` : ''}
                          {' · '}{r.paths} {t('paths')}
                          {' · '}{stamp(r.ts)}
                          {' · '}{formatBytes(r.bytes)}
                        </span>
                        {r.stoppedAt !== null && (
                          <span className="text-warning" data-testid="plotter-record-stopped">
                            {' · '}{t('Stopped at path {k} of {n}').replace('{k}', String(r.stoppedAt)).replace('{n}', String(r.paths))}
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-0.5"
                          disabled={!canSend(r)}
                          title={r.payload === '' ? noBytes : t('Send this job again — same bytes, same settings.')}
                          onClick={() => onRecut(r)}
                          data-testid="plotter-record-again"
                        >
                          <RotateCcw size={11} aria-hidden="true" />{t('Cut again')}
                        </button>
                        {resumable(r) && (
                          <button
                            type="button"
                            className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-0.5"
                            disabled={!canSend(r)}
                            title={r.payload === '' ? noBytes : t('Send only the paths from the one you pick on — after a stop, or to redo part of a design.')}
                            aria-expanded={resuming}
                            onClick={() => {
                              if (resuming) { setResumeId(null); return; }
                              setResumeId(r.id);
                              setFrom(Math.min(r.paths, r.stoppedAt ?? 1));
                            }}
                            data-testid="plotter-record-resume"
                          >
                            {t('Resume…')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn py-0.5! px-1! text-[11px]!"
                          aria-label={t('Delete this record')}
                          title={t('Delete this record')}
                          onClick={() => { onDelete(r.id); if (resuming) setResumeId(null); }}
                          data-testid="plotter-record-delete"
                        >
                          <X size={11} aria-hidden="true" />
                        </button>
                      </span>
                    </div>
                    {resuming && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-muted" data-testid="plotter-record-resume-row">
                        <label className="flex items-center gap-1 text-ink">
                          {t('Resume from path')}
                          <input
                            type="number"
                            min={1}
                            max={r.paths}
                            className="input-num w-14! py-0.5! text-[11px]! text-center"
                            value={from}
                            onChange={(e) => setFrom(Math.max(1, Math.min(r.paths, Math.round(+e.target.value) || 1)))}
                            aria-label={t('Resume from path')}
                            data-testid="plotter-record-resume-from"
                          />
                          / {r.paths}
                        </label>
                        <button
                          type="button"
                          className="btn-primary py-0.5! px-2! text-[11px]! flex items-center gap-0.5"
                          disabled={!canSend(r)}
                          onClick={() => onResume(r, from)}
                          data-testid="plotter-record-resume-send"
                        >
                          <Play size={11} aria-hidden="true" />{t('Send')}
                        </button>
                        <span>{t('The machine may have cut a path or two past the count (its buffer) — go by what is on the material.')}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {count > 0 && (
            <div className="flex items-center justify-between gap-2 border-t border-border px-2 py-1 text-[10px] text-muted">
              <span>{t('Kept on this computer, with the bytes that went out.')}</span>
              <button type="button" className="btn py-0.5! px-1.5! text-[10px]!" onClick={onClear} data-testid="plotter-records-clear">
                {t('Clear records')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
