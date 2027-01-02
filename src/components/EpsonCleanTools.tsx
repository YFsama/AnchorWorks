import { useState } from 'react';
import { Droplets, Zap } from 'lucide-react';
import { epsonFactoryClean, type EpsonLogFn, type EpsonTransport } from '../lib/epsonMaint';
import type { EpsonModelEntry } from '../lib/epsonModels';
import { cleaningPayload } from '../lib/epsonEwr';
import { t, tf } from '../lib/i18n';
import { toast } from '../lib/toast';
import { showConfirm } from '../lib/confirm';

const LEVEL_LABEL: Record<string, string> = { gentle: 'Gentle', normal: 'Normal', medium: 'Medium', strong: 'Strong' };

/** What the printer did after the command (EWR's phases, in the operator's words). */
function phaseText(phase: string, seconds: number): string {
  switch (phase) {
    case 'done': return tf('Cleaning finished — the printer was busy for {n} s.', { n: seconds });
    case 'never-started': return t('The printer took the command but never left idle.');
    case 'error': return t('The printer reported an error during the cleaning.');
    case 'silent': return t('The printer stopped answering during the cleaning.');
    case 'timed-out': return t('The cleaning did not finish in time — look at the printer.');
    case 'not-sent': return t('This model lists no factory cleaning for that request.');
    default: return t('The printer refused the cleaning command.');
  }
}

/**
 * Head cleaning at the model's own levels and the ink charge ("power
 * cleaning"), sent as the keyed factory command 0x84 with the payload the
 * database lists (EWR). Shown only for a model that lists a payload; the
 * printer is watched on its status until it is idle again.
 */
export function EpsonCleanTools(props: {
  printer: string;
  model: EpsonModelEntry;
  transport: EpsonTransport;
  host?: string;
  log: EpsonLogFn;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
}) {
  const levels = Object.keys(props.model.cleaning?.clean ?? {}).filter(l => cleaningPayload(props.model, 'clean', 'all', l) !== null);
  const charge = cleaningPayload(props.model, 'charge');
  const [level, setLevel] = useState(() => (levels.includes('normal') ? 'normal' : levels[0] ?? 'normal'));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  if (levels.length === 0 && charge === null) return null;

  const run = async (action: 'clean' | 'charge') => {
    const power = action === 'charge';
    const message = power
      ? t('Power cleaning (the ink charge) pushes far more ink through the heads than a cleaning — into the waste pads and the maintenance box. Run it only for nozzles a normal cleaning could not clear, and only with room left in the maintenance box. Continue?')
      : tf('Run a {level} head cleaning now? It uses some ink.', { level: LEVEL_LABEL[level] ?? level });
    if (!await showConfirm({ title: power ? t('Power cleaning') : t('Head cleaning'), message, danger: power, confirmLabel: t('Run') })) return;
    setBusy(true);
    props.onBusy?.(true);
    setProgress(t('Sending…'));
    try {
      const r = await epsonFactoryClean(props.printer, props.model, action, {
        transport: props.transport, host: props.host, log: props.log, group: 'all', level,
        onProgress: (status, seconds) => setProgress(tf('{status} · {n} s', { status: t(status), n: seconds })),
      });
      const text = phaseText(r.phase, r.seconds);
      props.log(r.phase === 'done' ? 'info' : 'err', `factory cleaning: ${r.phase}${r.payload !== null ? ` (payload ${r.payload})` : ''} — ${text}`);
      setProgress(text);
      if (r.phase === 'done') toast.success(text);
      else if (r.phase === 'never-started' || r.phase === 'timed-out') toast.warn(text);
      else toast.error(text);
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      props.log('err', `factory cleaning: ${text}`);
      setProgress(text);
      toast.error(text);
    } finally {
      setBusy(false);
      props.onBusy?.(false);
    }
  };

  const off = Boolean(props.disabled) || busy;
  return (
    <div className="mt-1.5" data-epson-clean>
      <div className="grid grid-cols-3 gap-1">
        {levels.length > 0 && (
          <select className="input" value={level} onChange={e => setLevel(e.target.value)} aria-label={t('Cleaning level')} disabled={off} data-printer-clean-level>
            {levels.map(l => <option key={l} value={l}>{t(LEVEL_LABEL[l] ?? l)}</option>)}
          </select>
        )}
        {levels.length > 0 && (
          <button type="button" className="btn justify-start" disabled={off || !props.printer} onClick={() => { void run('clean'); }} title={t('A head cleaning at the level the manufacturer lists for this model')}>
            <Droplets size={12} aria-hidden="true" className="text-success" /><span className="truncate">{t('Factory cleaning')}</span>
          </button>
        )}
        {charge !== null && (
          <button type="button" className="btn justify-start text-danger" disabled={off || !props.printer} onClick={() => { void run('charge'); }} title={t('The ink charge — far more ink than a cleaning')} data-printer-tool="power-clean">
            <Zap size={12} aria-hidden="true" /><span className="truncate">{t('Power cleaning')}</span>
          </button>
        )}
      </div>
      {progress && <div className="mt-1 text-[10px] text-muted" role="status">{progress}</div>}
    </div>
  );
}
