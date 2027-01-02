/**
 * The extended (EWR) model table at run time: the bundled snapshot, a copy
 * downloaded earlier, and the download itself. Reached only through
 * ensureEpsonModelDatabase() / refreshEpsonModelDatabase() — this module pulls
 * in the table, so it is never part of the startup bundle.
 *
 * A download is data the reset tools write to a printer with, so it is
 * checked before it is trusted: the shape (validateEwrDatabase), a sane
 * number of models, and agreement with the base table on the read keys of
 * the models both know (epson_print_conf and EWR share ~120).
 */
import {
  EPSON_MODELS,
  type EpsonDatabaseInfo, type EpsonDatabaseRefresh, type EpsonModelEntry, type ExtendedEpsonTable,
} from './epsonModels';
import { EWR_BUNDLED_SHA256, EWR_BUNDLED_INFO, EPSON_MODELS_EWR } from './epsonModelsEwr';
import {
  EWR_DATABASE_URL, EWR_MAX_BYTES, convertEwrDatabase, crossCheckEwr, ewrNameKey, slimEwrDatabase, validateEwrDatabase,
  type EwrDatabase, type EwrConvertStats,
} from './epsonEwr';

const STORE_KEY = 'vector.epson.models.ewr';
const FETCH_TIMEOUT_MS = 30_000;
/** Below this the download is not the EWR database, whatever else it is. */
const MIN_NAMES = 500;
/** The shared models the two sources must agree on. */
const MIN_SHARED_FOR_CHECK = 30;
const MIN_AGREEMENT = 0.9;

interface StoredDatabase {
  fetchedAt: string;
  sha256: string;
  schemaVersion: number | null;
  data: EwrDatabase;
}

function readStored(): StoredDatabase | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as StoredDatabase;
    return s && typeof s.fetchedAt === 'string' && typeof s.sha256 === 'string' && s.data ? s : null;
  } catch {
    return null;
  }
}

function writeStored(s: StoredDatabase): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    // Over quota: the copy still serves this session, the next start uses the bundled one.
  }
}

function removeStored(): void {
  try { localStorage.removeItem(STORE_KEY); } catch { /* nothing stored */ }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Converts a database, checks it against the base table and drops the names
 *  the base table owns. Throws with a reason when it cannot be trusted. */
function build(db: EwrDatabase): { entries: Record<string, EpsonModelEntry>; stats: EwrConvertStats; slim: EwrDatabase } {
  const slim = slimEwrDatabase(validateEwrDatabase(db));
  const full = convertEwrDatabase(slim);
  const check = crossCheckEwr(full.entries, EPSON_MODELS);
  if (check.shared >= MIN_SHARED_FOR_CHECK && check.agree / check.shared < MIN_AGREEMENT) {
    throw new Error(`it disagrees with the base table on ${check.shared - check.agree} of ${check.shared} shared models`);
  }
  const taken = new Set(Object.keys(EPSON_MODELS).map(ewrNameKey));
  const entries = Object.fromEntries(Object.entries(full.entries).filter(([name]) => !taken.has(ewrNameKey(name))));
  if (Object.keys(entries).length < MIN_NAMES) throw new Error(`it only adds ${Object.keys(entries).length} models`);
  return { entries, stats: { ...full.stats, names: Object.keys(entries).length }, slim };
}

async function fetchDatabaseText(): Promise<string> {
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
  const res = await fetch(EWR_DATABASE_URL, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > EWR_MAX_BYTES) throw new Error('the download is too large to be a database');
  return text;
}

/** The table to work with now: a downloaded copy that is newer than the
 *  bundled snapshot (or the same one, downloaded again), else the snapshot. */
export function loadExtendedTable(): ExtendedEpsonTable {
  const stored = readStored();
  if (stored && stored.fetchedAt.slice(0, 10) >= EWR_BUNDLED_INFO.date) {
    try {
      const { entries, stats } = build(stored.data);
      return {
        entries,
        info: { origin: 'downloaded', date: stored.fetchedAt.slice(0, 10), schemaVersion: stored.schemaVersion, models: stats.models, names: stats.names, sha256: stored.sha256 },
      };
    } catch {
      removeStored();
    }
  }
  return { entries: EPSON_MODELS_EWR, info: EWR_BUNDLED_INFO };
}

/** Downloads EWR's database.json and installs it unless it is the one already
 *  in use. Nothing changes when the download fails any check. */
export async function downloadExtendedTable(current: EpsonDatabaseInfo | null): Promise<{ table: ExtendedEpsonTable | null; outcome: EpsonDatabaseRefresh }> {
  const text = await fetchDatabaseText();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('the download is not JSON');
  }
  const sha256 = await sha256Hex(text);
  const stored = readStored();
  const known = sha256 === current?.sha256 || sha256 === stored?.sha256 || (sha256 === EWR_BUNDLED_SHA256 && current?.origin === 'bundled');
  if (known && current) return { table: null, outcome: { status: 'unchanged', info: current } };
  const { entries, stats, slim } = build(parsed as EwrDatabase);
  const fetchedAt = known && stored ? stored.fetchedAt : new Date().toISOString();
  const info: EpsonDatabaseInfo = { origin: 'downloaded', date: fetchedAt.slice(0, 10), schemaVersion: (parsed as EwrDatabase).schema_version ?? null, models: stats.models, names: stats.names, sha256 };
  if (!(known && stored)) writeStored({ fetchedAt, sha256, schemaVersion: info.schemaVersion, data: slim });
  return { table: { entries, info }, outcome: { status: 'updated', info, names: stats.names, readOnly: stats.readOnly, oneByteAddress: stats.oneByteAddress } };
}
