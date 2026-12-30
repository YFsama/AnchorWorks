import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { t, useI18n, ensureZhLoaded } from '../i18n';
import { zhDict } from '../i18n-zh';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

describe('i18n.t', () => {
  beforeEach(() => {
    useI18n.setState({ lang: 'en' });
  });

  afterEach(() => {
    useI18n.setState({ lang: 'en' });
  });

  it('returns the English source string in en mode', () => {
    expect(t('Fill')).toBe('Fill');
    expect(t('Cancel')).toBe('Cancel');
  });

  it('returns enOverrides when the display text differs from the key', () => {
    expect(t('Proof print settings')).toBe('A4 portrait, fit, 10 mm margin');
    expect(t('2×2 repeat')).toBe('2×2');
  });

  it('returns the Chinese translation after switching to zh', async () => {
    useI18n.setState({ lang: 'zh' });
    // The zh dictionary is a lazy chunk — wait for it before asserting.
    await ensureZhLoaded();
    expect(t('Fill')).toBe('填充');
    expect(t('Cancel')).toBe('取消');
    expect(t('Preferences')).toBe('偏好设置');
  });

  it('falls back to the key itself for unknown keys', async () => {
    expect(t('___no-such-key___')).toBe('___no-such-key___');
    useI18n.setState({ lang: 'zh' });
    await ensureZhLoaded();
    expect(t('___no-such-key___')).toBe('___no-such-key___');
  });

  it('never returns a non-string while the zh chunk is pending', () => {
    // Regression guard for the pre-load window: an unloaded dictionary
    // must render English (or the override), never undefined/crash.
    // The ready flag alone only drives React re-renders, so forcing it
    // false must not change t()'s output shape.
    useI18n.setState({ lang: 'zh', zhReady: false });
    expect(typeof t('Fill')).toBe('string');
    expect(t('Fill').length).toBeGreaterThan(0);
  });

  it('switches back to English correctly', async () => {
    useI18n.setState({ lang: 'zh' });
    await ensureZhLoaded();
    expect(t('Fill')).toBe('填充');
    useI18n.setState({ lang: 'en' });
    expect(t('Fill')).toBe('Fill');
  });
});

// ---------------------------------------------------------------------------
// Static dictionary-integrity guards.
//
// zhDict is an exact-match lookup keyed by the English source string, so a
// key whose bytes drift from the call site (straight vs curly quotes, a
// stray escape backslash, reworded text) silently falls back to English in
// the Chinese UI. These tests statically cross-check the dictionary against
// the component corpus to catch that class of bug at test time:
//
//   1. Every zhDict key must be referenced by src (as raw bytes, as the
//      parsed value of some string literal, or via a t(`…`) template that
//      can compose it). Catches dead keys AND byte-form mismatches.
//   2. Every t('…') literal containing quote/apostrophe characters — the
//      near-miss-prone class — must have a zhDict entry.
//
// Strings without quotes are allowed to be untranslated by design (the key
// IS the English fallback), so the full zero-missing assertion is scoped to
// the risky class only.
// ---------------------------------------------------------------------------

interface CorpusData {
  /** Raw source text of every scanned file, joined. */
  raw: string;
  /** Parsed values of all string literals in the corpus. */
  literalValues: Set<string>;
  /** Static-chunk lists of every t(`…`) template call. */
  templates: string[][];
  /** Quote-containing t('…')/t("…") literal values, with their file. */
  riskyLiterals: Array<{ value: string; file: string }>;
}

let corpusCache: CorpusData | null = null;

/** Scan src once (excluding the i18n modules and tests) and cache the result. */
function getCorpus(): CorpusData {
  if (corpusCache) return corpusCache;
  const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const files: string[] = [];
  (function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(p);
      } else if (/\.(tsx?|html|css)$/.test(entry.name)) {
        files.push(p.replace(/\\/g, '/'));
      }
    }
  })(srcRoot);
  const scanned = files.filter((f) => !/(^|\/)i18n(-zh)?\.ts$/.test(f));
  const literalValues = new Set<string>();
  const templates: string[][] = [];
  const riskyLiterals: Array<{ value: string; file: string }> = [];
  const parts: string[] = [];
  for (const f of scanned) {
    const text = readFileSync(f, 'utf8');
    parts.push(text);
    for (const m of text.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) literalValues.add(unescapeLiteral(m[1]));
    for (const m of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) literalValues.add(unescapeLiteral(m[1]));
    for (const m of text.matchAll(/\bt\(\s*`([^`]*)`\s*\)/g)) templates.push(m[1].split(/\$\{[^}]*\}/));
    for (const m of text.matchAll(/\bt\(\s*(['"])((?:[^\\]|\\.)*?)\1/g)) {
      const value = unescapeLiteral(m[2]);
      if (/["'“”‘’]/.test(value)) riskyLiterals.push({ value, file: f });
    }
  }
  corpusCache = { raw: parts.join('\n'), literalValues, templates, riskyLiterals };
  return corpusCache;
}

/** Decode a TS/JS string-literal body (the part between the quotes) to its runtime value. */
function unescapeLiteral(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const c = s[i + 1];
      if (c === 'n') { out += '\n'; i++; continue; }
      if (c === 't') { out += '\t'; i++; continue; }
      if (c === 'u') {
        const hex = s.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
          continue;
        }
      }
      out += c;
      i++;
      continue;
    }
    out += s[i];
  }
  return out;
}

/** True when a t(`A${x}B`) template can compose `value` from known literals. */
function composedByTemplate(value: string, templates: string[][], literalValues: Set<string>): boolean {
  for (const chunks of templates) {
    if (chunks.length < 2) continue;
    if (!value.startsWith(chunks[0]) || !value.endsWith(chunks[chunks.length - 1])) continue;
    let pos = chunks[0].length;
    const holes: string[] = [];
    let ok = true;
    for (let i = 1; i < chunks.length; i++) {
      const at = value.indexOf(chunks[i], pos);
      if (at < 0) { ok = false; break; }
      holes.push(value.slice(pos, at));
      pos = at + chunks[i].length;
    }
    if (ok && holes.every((h) => literalValues.has(h))) return true;
  }
  return false;
}

describe('i18n dictionary integrity (static)', () => {
  it('every zhDict key is referenced by src — no dead or byte-mismatched keys', () => {
    const { raw, literalValues, templates } = getCorpus();
    const failures: string[] = [];
    for (const key of Object.keys(zhDict)) {
      const alive = raw.includes(key)
        || literalValues.has(key)
        || composedByTemplate(key, templates, literalValues);
      if (!alive) failures.push(key.length > 90 ? `${key.slice(0, 90)}…` : key);
    }
    expect(
      failures,
      `${failures.length} zhDict keys are not referenced by any component (dead keys or byte-form ` +
      `mismatches that silently break the Chinese translation). Align or remove them in src/lib/i18n-zh.ts.`,
    ).toEqual([]);
  });

  it('every quote-containing t() literal has a zhDict entry (near-miss guard)', () => {
    const { riskyLiterals } = getCorpus();
    const dictKeys = new Set(Object.keys(zhDict));
    const failures = riskyLiterals
      .filter(({ value }) => !dictKeys.has(value))
      .map(({ value, file }) => `${file}: t(${JSON.stringify(value)})`);
    expect(
      failures,
      `${failures.length} t() literals containing quote characters have no zhDict entry — these are the ` +
      `near-miss-prone strings whose translations silently fall back to English when the key bytes drift.`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Plotter terminology — one Chinese word per thing.
//
// Before 0.21 the cutter was 绘图仪 / 切割机 / 刻字机 / 刻绘机 depending on
// which screen you were on, "blade offset" was 刀尖偏摆 or 刀偏, blade force
// was 刀压 or 压力, and "dialect" was 方言. An operator reading the Chinese UI
// could not tell whether four words meant four things. Every zhDict entry the
// cutter surfaces reference now uses: 刻字机 · 刀偏 · 刀压 · 指令类型.
//
// Exempt on purpose: pen plotters (a real plotter — 笔式绘图仪), HP-GL
// "plotter units" (绘图仪单位), and the Help Center's search keyword lists,
// where synonyms are the point.
// ---------------------------------------------------------------------------

describe('plotter terminology (zh)', () => {
  /** The cutter surfaces: dialogs, panes, the link bar, the console, the chip, and the libs whose strings they t(). */
  const PLOTTER_FILE = /(^|\/)(components\/(Plotter[A-Za-z]*|CutContourDialog|CutPathLayer|plotterHomeOptions)|lib\/(plotter[A-Za-z]*|machineProfiles|hpglDebug|cutPreview))\.tsx?$/;
  const OLD_TERMS: Array<[RegExp, string]> = [
    [/绘图仪|刻绘机|切割机/, '刻字机'],
    [/刀尖偏摆/, '刀偏'],
    [/方言/, '指令类型'],
    [/压力/, '刀压'],
  ];
  /** Lower-case word lists are search keywords (Help Center): synonyms belong there. */
  const isKeywordList = (key: string): boolean => /^[a-z0-9 ]+$/.test(key) && key.split(' ').length >= 4;
  /** Where the old word is the right word. */
  const penPlotter = (key: string): boolean => /pen plotters?|plotter units/i.test(key);

  it('every cutter string uses 刻字机 / 刀偏 / 刀压 / 指令类型 — never 绘图仪 / 刻绘机 / 切割机 / 刀尖偏摆 / 方言 / 压力', () => {
    const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const files: string[] = [];
    (function walk(dir: string): void {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(p); }
        else if (PLOTTER_FILE.test(p.replace(/\\/g, '/'))) files.push(p);
      }
    })(srcRoot);
    expect(files.length).toBeGreaterThan(10);
    const literals = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) literals.add(unescapeLiteral(m[1]));
      for (const m of text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) literals.add(unescapeLiteral(m[1]));
      for (const m of text.matchAll(/`([^`]*)`/g)) literals.add(unescapeLiteral(m[1]));
    }
    const failures: string[] = [];
    for (const [key, value] of Object.entries(zhDict)) {
      if (!literals.has(key) || isKeywordList(key) || penPlotter(key)) continue;
      for (const [pattern, term] of OLD_TERMS) {
        if (pattern.test(value)) failures.push(`${JSON.stringify(key)} => ${value}   (use ${term})`);
      }
    }
    expect(failures, `${failures.length} cutter strings still use the old terms:\n${failures.join('\n')}`).toEqual([]);
  });

  // The main line is the screen an operator meets first, and the Chinese UI
  // must be whole there: elsewhere an untranslated key falls back to English
  // by design, on the cutter surfaces that is a half-translated dialog. A
  // t(`…${x}…`) template can never be translated (its key changes with the
  // value): those take a "{n}" placeholder key and .replace('{n}', …).
  it('every t() string on the cutter surfaces has a zhDict entry — and no t(`…${…}…`) template', () => {
    const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const files: string[] = [];
    (function walk(dir: string): void {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(p); }
        else if (PLOTTER_FILE.test(p.replace(/\\/g, '/'))) files.push(p);
      }
    })(srcRoot);
    const dictKeys = new Set(Object.keys(zhDict));
    const missing: string[] = [];
    const templates: string[] = [];
    for (const f of files) {
      const rel = f.replace(/\\/g, '/').replace(/^.*\/src\//, '');
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(/\bt\(\s*(['"])((?:[^\\]|\\.)*?)\1/g)) {
        if (!dictKeys.has(unescapeLiteral(m[2]))) missing.push(`${rel}: t(${m[1]}${m[2]}${m[1]})`);
      }
      for (const m of text.matchAll(/\bt\(\s*`([^`]*)`\s*\)/g)) {
        if (m[1].includes('${')) templates.push(`${rel}: t(\`${m[1]}\`)`);
      }
    }
    expect(missing, `${missing.length} cutter strings have no zhDict entry:\n${missing.join('\n')}`).toEqual([]);
    expect(templates, `${templates.length} t() templates cannot be translated — use a "{n}" placeholder key and .replace('{n}', …):\n${templates.join('\n')}`).toEqual([]);
  });
});
