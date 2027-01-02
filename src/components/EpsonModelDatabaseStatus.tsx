import { useEffect, useState } from 'react';
import { ensureEpsonModelDatabase, epsonDatabaseInfo, refreshEpsonModelDatabase, subscribeEpsonModelDatabase, type EpsonDatabaseInfo } from '../lib/epsonModels';
import { t, tf } from '../lib/i18n';

/**
 * Where the Epson model list comes from and whether it is current: the
 * built-in snapshot (epson_print_conf + EWR) or a copy downloaded later, with
 * a button that fetches EWR's current database. A download that fails the
 * checks changes nothing and says why.
 */
export function EpsonModelDatabaseStatus() {
  const [info, setInfo] = useState<EpsonDatabaseInfo | null>(epsonDatabaseInfo);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    const off = subscribeEpsonModelDatabase(() => setInfo(epsonDatabaseInfo()));
    void ensureEpsonModelDatabase();
    return off;
  }, []);

  const check = async () => {
    setBusy(true);
    setResult(null);
    const r = await refreshEpsonModelDatabase();
    setBusy(false);
    if (r.status === 'updated') setResult({ ok: true, text: tf('Updated: {n} Epson models from EWR, {date}.', { n: r.info.models, date: r.info.date }) });
    else if (r.status === 'unchanged') setResult({ ok: true, text: t('Up to date — this is EWR’s latest database.') });
    else setResult({ ok: false, text: tf('Update failed: {reason} The table in use stays.', { reason: r.reason }) });
  };

  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted" data-epson-database={info?.origin ?? 'loading'}>
      <span>
        {info
          ? tf('Model database: {origin} {date} · {n} Epson models', { origin: info.origin === 'bundled' ? t('built-in') : t('downloaded'), date: info.date, n: info.models })
          : t('Model database: loading…')}
      </span>
      <button type="button" className="btn py-0! px-1.5! text-[10px]!" onClick={() => { void check(); }} disabled={busy} data-epson-database-check>
        {busy ? t('Checking…') : t('Check for updates')}
      </button>
      {result && <span className={result.ok ? 'text-success' : 'text-danger'} role="status">{result.text}</span>}
    </div>
  );
}
