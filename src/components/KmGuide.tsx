import { useState } from 'react';
import { BookOpen, ChevronDown, ExternalLink } from 'lucide-react';
import { KM_GUIDE, KM_GUIDE_NOTE, type KmGuideSection } from '../lib/printerKm';
import { printerWebUrl } from '../lib/printerMib';
import { openExternal } from '../lib/errorLog';
import { t } from '../lib/i18n';

const SOURCE_LABEL = { 'konica-minolta': 'Konica Minolta manual', community: 'Repair community / service documentation' } as const;

function Section({ section }: { section: KmGuideSection }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded border border-border bg-panel2" data-km-guide-section={section.id} data-open={open}>
      <button type="button" className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-ink" onClick={() => { setOpen(o => !o); }} aria-expanded={open}>
        <ChevronDown size={12} aria-hidden="true" className={`shrink-0 transition-transform ${open ? '' : '-rotate-90'}`} />
        <span className="flex-1">{t(section.title)}</span>
        <span className="shrink-0 text-[9px] font-normal text-muted">{t(SOURCE_LABEL[section.source])}</span>
      </button>
      {open && (
        <ol className="space-y-1 px-2 pb-2 pl-7 text-[10px] leading-relaxed text-ink/90 list-decimal list-inside">
          {section.lines.map(line => <li key={line}>{t(line)}</li>)}
        </ol>
      )}
      {open && section.caution && <div className="mx-2 mb-2 rounded bg-warn/10 px-1.5 py-1 text-[10px] text-warn">{t(section.caution)}</div>}
    </div>
  );
}

/**
 * The bizhub guide of the Tools tab: how the machine's own tools are reached
 * — service mode, life counters, meter counters, consumables, banner mode,
 * the network settings — with the printer's web page one click away. Nothing
 * is sent to the printer here; a bizhub is serviced on its panel.
 */
export function KmGuide(props: { host: string | null | undefined }) {
  const url = printerWebUrl(props.host);
  return (
    <section className="rounded border border-border bg-panel2 px-2 py-1.5" data-km-guide>
      <div className="field-label mb-1 flex items-center gap-1"><BookOpen size={11} aria-hidden="true" />{t('bizhub guide')}</div>
      {url && (
        <button type="button" className="btn mb-1.5 flex items-center gap-1 text-[10px]!" onClick={() => { void openExternal(url!); }} data-printer-webpage={url}>
          <ExternalLink size={10} aria-hidden="true" />{t('Open the printer’s web page (Web Connection)')}
        </button>
      )}
      <div className="mb-1.5 text-[10px] leading-relaxed text-muted">{t(KM_GUIDE_NOTE)}</div>
      <div className="space-y-1">
        {KM_GUIDE.map(section => <Section key={section.id} section={section} />)}
      </div>
    </section>
  );
}
