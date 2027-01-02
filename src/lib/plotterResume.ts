/**
 * Resume a job that stopped part-way, from a given path.
 *
 * A generated HP-GL or DM-PL payload is one statement per line in a fixed
 * shape — header lines, then for every pen-down path a travel line and its
 * cut line(s) (plus whatever setup sits between paths: a force change per
 * group), then the footer lines:
 *
 *   IN; SP1; FS40; VS20; PA;          header
 *   PU;PA400,800;  PD1200,800;        path 1
 *   PU;PA1300,800; PD1300,900;        path 2   ← resume at 2 keeps this on
 *   PU;PA0,0; SP0;                    footer
 *
 * A path STARTS at the first cut line after a travel line: HP-GL writes one
 * PD line per path, DM-PL one D line per point (so a square there is a U
 * line and four D lines — one path). Resuming at path n is the payload with
 * paths 1..n−1 left out. Two things in the header must NOT go again: HP-GL
 * `IN;` resets P1/P2 (the origin the job is measured from — the head is
 * parked somewhere in the middle of the design now), and the DM-PL header's
 * `H` would make THAT position the new origin. Both are dropped here; the
 * rest (force, speed, absolute mode, the ARMS block) is kept.
 *
 * What path a stopped send had reached is read off the byte count: the
 * transfer reports bytes handed to the link, and `pathOffsets` says where in
 * the payload each path's first cut line begins. The machine's own buffer
 * may carry it a path or two further — the operator picks the number by what
 * is on the material; the count is only where the input starts.
 *
 * G-code jobs are not resumed here: their paths are several interleaved
 * travel / plunge / cut / lift moves, not a cut line each.
 */

import type { SnippetLang } from './dmpl';

type LineLang = 'hpgl' | 'dmpl';

/** First line of a path: the pen-up travel to its start point. */
const TRAVEL: Record<LineLang, RegExp> = { hpgl: /^PU;P[AR]/, dmpl: /^U\s/ };
/** A cut line — the first after a travel line starts a path, the rest continue it. */
const CUT: Record<LineLang, RegExp> = { hpgl: /^PD/, dmpl: /^D\s/ };

const lineLang = (lang: SnippetLang): LineLang | null => (lang === 'gcode' ? null : lang);

/** UTF-8 length of a string without building it — the link counts bytes the
 *  same way. charCodeAt gives UTF-16 units: a surrogate is half of a
 *  four-byte character. */
export function utf8Length(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) continue;
    n += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2;
  }
  return n;
}

/** Header line for a resumed job: `null` to leave it out, else the line to send. */
function resumeHeaderLine(line: string, lang: LineLang): string | null {
  if (lang === 'dmpl') return line.replace(/^;:H(?=\s|$)/, ';:');
  return /^IN;(?:\s|$)/.test(line) ? null : line;
}

/** Indices of the lines each path starts on (its first cut line), in cut order. */
function pathStartLines(lines: string[], lang: LineLang): number[] {
  const starts: number[] = [];
  let afterTravel = false;
  lines.forEach((line, i) => {
    if (CUT[lang].test(line)) {
      if (afterTravel) { starts.push(i); afterTravel = false; }
    } else if (TRAVEL[lang].test(line)) {
      afterTravel = true;
    }
  });
  return starts;
}

/** Byte offset of every path's first cut line in the payload, in cut order
 *  — empty for G-code. */
export function pathOffsets(payload: string, lang: SnippetLang): number[] {
  const l = lineLang(lang);
  if (!l) return [];
  const lines = payload.split('\n');
  const starts = new Set(pathStartLines(lines, l));
  const out: number[] = [];
  let at = 0;
  lines.forEach((line, i) => {
    if (starts.has(i)) out.push(at);
    at += utf8Length(line) + 1;
  });
  return out;
}

/** The 1-based path whose first cut line the transfer had reached by `sent`
 *  bytes (0 = none yet). */
export function pathReached(offsets: ReadonlyArray<number>, sent: number): number {
  let k = 0;
  for (const offset of offsets) {
    if (offset <= sent) k++;
    else break;
  }
  return k;
}

/** The payload with paths 1..n−1 left out; null when n is not a path of
 *  this payload (1..count) or the language has no resumable line shape. */
export function resumeFromPath(payload: string, lang: SnippetLang, n: number): string | null {
  const l = lineLang(lang);
  if (!l) return null;
  const lines = payload.split('\n');
  const starts = pathStartLines(lines, l);
  const k = Math.floor(Number(n));
  if (!(k >= 1) || k > starts.length) return null;
  const firstTravel = lines.findIndex(line => TRAVEL[l].test(line));
  const headerEnd = firstTravel < 0 ? 0 : firstTravel;
  // The last cut line of the path starting at line i: cut lines run on
  // until a travel (or the footer) — a setup line in between (a per-group
  // force) belongs to what comes next.
  const lastCutOf = (i: number): number => {
    let j = i;
    while (j + 1 < lines.length && CUT[l].test(lines[j + 1])) j++;
    return j;
  };
  // From path k's own travel line on — the line after path k−1's last cut
  // line, plus anything set up between the two.
  const start = k > 1 ? lastCutOf(starts[k - 2]) + 1 : headerEnd;
  const lastCut = lastCutOf(starts[starts.length - 1]);
  const header: string[] = [];
  for (const line of lines.slice(0, headerEnd)) {
    const kept = resumeHeaderLine(line, l);
    if (kept !== null) header.push(kept);
  }
  return [...header, ...lines.slice(start, lastCut + 1), ...lines.slice(lastCut + 1)].join('\n');
}
