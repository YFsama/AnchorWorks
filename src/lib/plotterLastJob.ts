/**
 * The last job that went out over the wire — what "Cut again" re-sends.
 *
 * Kept across sessions since 0.23: the newest whole-job cut record's bytes
 * (plotterRecords) when the dialog is opened fresh, else this session's.
 * Module-level on purpose: the plotter dialog unmounts when it closes, and a
 * spoiled sheet is usually noticed with the dialog closed. The dialog reads
 * this when it mounts, so "Cut again" survives closing and reopening.
 *
 * The language, the name and the shape travel with the bytes: a re-send of a
 * DM-PL job aborts with `U`, an HP-GL one with `PU;`, whatever the dialog is
 * set to today — and its cut record says what it is, not what the design on
 * the canvas happens to be.
 */

import type { CutLang, CutRecord } from './plotterRecords';

export interface LastPlotterJob {
  /** The exact bytes that were sent. */
  payload: string;
  lang: CutLang;
  /** The document's name when it went out ('' = none). */
  name: string;
  /** Copies × rows and one piece's size, for the cut record of a re-send. */
  shape?: Pick<CutRecord, 'copies' | 'rows' | 'widthMm' | 'heightMm'>;
}

let lastJob: LastPlotterJob | null = null;

export const getLastJob = (): LastPlotterJob | null => lastJob;
export const rememberJob = (payload: string, lang: CutLang = 'hpgl', name = '', shape?: LastPlotterJob['shape']): void => {
  lastJob = { payload, lang, name, shape };
};
/** Test hook / new document: forget it. */
export const forgetJob = (): void => { lastJob = null; };
