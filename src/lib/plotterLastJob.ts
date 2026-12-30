/**
 * The last job that went out over the wire, this session — what "Cut again"
 * re-sends.
 *
 * Module-level on purpose: the plotter dialog unmounts when it closes, and a
 * spoiled sheet is usually noticed with the dialog closed. The dialog reads
 * this when it mounts, so "Cut again" survives closing and reopening.
 */

export interface LastPlotterJob {
  /** The exact bytes that were sent. */
  payload: string;
}

let lastJob: LastPlotterJob | null = null;

export const getLastJob = (): LastPlotterJob | null => lastJob;
export const rememberJob = (payload: string): void => { lastJob = { payload }; };
/** Test hook / new document: forget it. */
export const forgetJob = (): void => { lastJob = null; };
