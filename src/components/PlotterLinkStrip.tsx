/**
 * The machine bar — the one line that answers "is my cutter connected?".
 *
 * It sits at the top of the Send-to-Plotter dialog on every tab, and tells
 * the truth about a connection in the terms an operator can act on:
 *
 *   ● grey    Not connected                      → Connect
 *   ● amber   Port open, machine not proven      → "Nudge" (make the head move)
 *   ● green   Connected ✔ (answered, or seen moving)
 *   ● red     Could not connect, and why         → Retry / troubleshoot
 *
 * Before 0.21 the bar turned green the moment the OS port opened. On a
 * Chinese clone that never answers, that was a lie: at the wrong baud the
 * port opens just the same and nothing reaches the blade. The state comes
 * from plotterConnectSession; the actions are the dialog's.
 */

import { useState } from 'react';
import { Plug, Unplug, Loader2, Move, Crosshair, Wrench, RefreshCw, Check, ChevronDown } from 'lucide-react';
import { t, useT } from '../lib/i18n';
import { usePlotterConnect, confirmNudge, nudgeCutter } from '../lib/plotterConnectSession';
import { CUTTER_BAUD_LADDER } from '../lib/plotterConnect';
import { getSharedPlotterLink } from '../lib/plotterLink';
import { WEB_PORT } from '../lib/plotterScan';
import { chipForPort } from '../lib/plotterIdentify';
import { openFailureHint } from '../lib/plotterGate';
import type { NativeSerialPort } from '../lib/plotter';
import { snippetLang } from '../lib/dmpl';

/** ` · CH340/CH341 ★cutter` for a port behind a known adapter, '' otherwise. */
const chipTag = (p: NativeSerialPort): string => {
  const chip = chipForPort(p);
  if (!chip) return '';
  return ` · ${chip.chip}${chip.likelihood === 'high' ? ` ★${t('cutter')}` : ''}`;
};

interface PlotterLinkStripProps {
  format: 'gcode' | 'hpgl';
  /** HP-GL dialect — 'dmpl' writes the nudge in DM/PL. */
  dialect?: 'bare' | 'roland-camm' | 'graphtec-fc' | 'dmpl';
  unit: 'mm' | 'in';
  baud: number;
  /** Desktop shell: ports can be listed and opened without a prompt. */
  native: boolean;
  ports: NativeSerialPort[];
  portsLoading: boolean;
  /** The machine profile's name, or the generic label. */
  machineLabel: string;
  /** Connect with the dialog's own port choice (last used, cutter chip, …). */
  onConnect: () => void;
  onDisconnect: () => void;
  onRescan: () => void;
  /** Close, reopen at this baud and nudge — the troubleshoot panel's lever. */
  onTryBaud: (baud: number) => void;
  /** Switch to the Machine & debug tab. */
  onOpenMachine: () => void;
  /** Reconnect to the last machine whenever the dialog opens (default on). */
  autoConnect: boolean;
  onToggleAutoConnect: () => void;
  /** Slow, compatible sending — the troubleshoot panel's lever for a board
   *  that loses bytes at wire rate (no flow control, a tiny buffer). */
  slowLink?: boolean;
  onToggleSlowLink?: () => void;
  /** A stream is on the wire: the nudge and the baud lever wait for it — a
   *  relative move or a reopened port mid-job would corrupt the job. */
  busy?: boolean;
}

export function PlotterLinkStrip({
  format, dialect, unit, baud, native, ports, portsLoading, machineLabel,
  onConnect, onDisconnect, onRescan, onTryBaud, onOpenMachine, autoConnect, onToggleAutoConnect, slowLink = false, onToggleSlowLink, busy = false,
}: PlotterLinkStripProps) {
  const t = useT();
  const conn = usePlotterConnect();
  const [helpOpen, setHelpOpen] = useState(false);
  const link = getSharedPlotterLink();
  const simulated = link.simulated && link.status === 'connected';

  // The browser never names its port: say what it is instead of the placeholder.
  const portName = conn.port === WEB_PORT ? t('authorized serial port') : conn.port;
  const portLabel = (simulated ? t('Virtual plotter (rehearsal mode)') : conn.port ? `${portName} @ ${conn.baud}` : `${conn.baud}`)
    + (slowLink ? ` · ${t('slow')}` : '');
  // Every port with the adapter behind it — the chip is how an operator tells
  // the cutter's cable from the Arduino on the next socket.
  const portsLine = ports
    .map(p => `${p.path}${chipTag(p)}`)
    .join(' · ');
  // Driver troubles worth a word, once each, for the adapters that are present.
  const driverNotes = [...new Set(ports.map(p => chipForPort(p)?.driverNote).filter((n): n is string => !!n))];
  const rates = CUTTER_BAUD_LADDER.filter(b => b !== baud);
  const openHint = conn.phase === 'error' ? openFailureHint(conn.detail) : null;

  const nudge = () => { void nudgeCutter(snippetLang(format, dialect), unit); };

  const dot = simulated || conn.phase === 'verified'
    ? 'bg-success'
    : conn.phase === 'connecting'
      ? 'bg-warning animate-pulse'
      : conn.phase === 'open'
        ? 'bg-warning'
        : conn.phase === 'error'
          ? 'bg-danger'
          : 'bg-muted';

  return (
    <div
      className="rounded border border-border bg-panel2/60 px-3 py-1 text-xs"
      role="region"
      aria-label={t('Cutter connection')}
      data-testid="plotter-link-strip"
      data-plotter-link-phase={simulated ? 'verified' : conn.phase}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        <span role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {simulated ? (
            <>
              <span className="font-medium text-success">{t('Rehearsal mode')}</span>
              <span className="text-muted">{t('Virtual plotter — nothing is sent to a real device.')}</span>
            </>
          ) : conn.phase === 'connecting' ? (
            <span className="flex items-center gap-1.5 font-medium text-ink">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {t('Connecting…')}{conn.port ? ` ${conn.port}` : ''}
            </span>
          ) : conn.phase === 'open' ? (
            <>
              <span className="font-medium text-warning">{t('Port open — machine not confirmed yet')}</span>
              <span className="text-muted">{portLabel}</span>
              <span className="text-muted">
                {conn.reply === 'unclear'
                  ? t('The machine answered, but unreadably — the baud rate is probably wrong.')
                  : t('The machine says nothing back (normal for Chinese cutters) — check by motion:')}
              </span>
            </>
          ) : conn.phase === 'verified' ? (
            <>
              <span className="flex items-center gap-1 font-medium text-success">
                <Check size={12} aria-hidden="true" />{t('Connected')}
              </span>
              <span className="text-ink">{portLabel}</span>
              <span className="text-muted">· {machineLabel}</span>
            </>
          ) : conn.phase === 'error' ? (
            <>
              <span className="font-medium text-danger">{t('Could not connect')}</span>
              {conn.detail && <span className="text-muted">{t(conn.detail)}</span>}
            </>
          ) : (
            <>
              <span className="font-medium text-ink">{t('Not connected')}</span>
              <span className="text-muted">
                {native && portsLoading
                  ? t('Looking for the cutter…')
                  : native && ports.length === 0
                    ? t('No serial port found — plug the cutter in (USB) and power it on.')
                    : portsLine
                      ? `${t('Ports found')}: ${portsLine}`
                      : t('Plug in the cutter (USB), then Connect.')}
              </span>
            </>
          )}
        </span>
        <div className="flex-1" />
        {/* Actions — one primary step per state. Nothing here moves the head or the line while a job is on the wire. */}
        {simulated || conn.phase === 'verified' ? (
          <>
            {!simulated && (
              <button type="button" className="btn py-1! px-2! text-xs! flex items-center gap-1" onClick={onOpenMachine} disabled={busy} data-testid="plotter-strip-jog">
                <Move size={12} aria-hidden="true" />{t('Jog & origin')}
              </button>
            )}
            <button type="button" className="btn py-1! px-2! text-xs! flex items-center gap-1" onClick={onDisconnect} disabled={busy} data-testid="plotter-disconnect">
              <Unplug size={12} aria-hidden="true" />{t('Disconnect')}
            </button>
          </>
        ) : conn.phase === 'open' ? (
          <>
            {conn.nudge === 'sent' ? (
              <>
                <span className="font-medium text-ink">{t('Did the head move?')}</span>
                <button type="button" className="btn-primary py-1! px-2! text-xs! flex items-center gap-1" onClick={() => confirmNudge(true)} data-testid="plotter-nudge-yes">
                  <Check size={12} aria-hidden="true" />{t('Yes, it moved')}
                </button>
                <button type="button" className="btn py-1! px-2! text-xs!" onClick={() => { confirmNudge(false); setHelpOpen(true); }} data-testid="plotter-nudge-no">
                  {t('No, it did not move')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn-primary py-1! px-2! text-xs! flex items-center gap-1" onClick={nudge} disabled={busy} data-testid="plotter-nudge">
                  <Crosshair size={12} aria-hidden="true" />{t('Nudge the head')}
                </button>
                <button type="button" className="btn py-1! px-2! text-xs! flex items-center gap-1" onClick={() => setHelpOpen(!helpOpen)}>
                  <Wrench size={12} aria-hidden="true" />{t('Troubleshoot')}
                </button>
              </>
            )}
          </>
        ) : conn.phase === 'connecting' ? (
          // The way out of a port that is slow to open (a driver that sits on it); in the browser the chooser covers the page while it is up.
          <button type="button" className="btn py-1! px-2! text-xs!" onClick={onDisconnect} data-testid="plotter-connect-cancel">
            {t('Cancel')}
          </button>
        ) : conn.phase === 'error' ? (
          <>
            <button type="button" className="btn-primary py-1! px-2! text-xs! flex items-center gap-1" onClick={onConnect}>
              <Plug size={12} aria-hidden="true" />{t('Retry')}
            </button>
            <button type="button" className="btn py-1! px-2! text-xs! flex items-center gap-1" onClick={() => setHelpOpen(!helpOpen)}>
              <Wrench size={12} aria-hidden="true" />{t('Troubleshoot')}
            </button>
          </>
        ) : conn.phase === 'idle' ? (
          <>
            <button
              type="button"
              className="btn py-1! px-1.5! text-[11px]! flex items-center gap-1"
              aria-pressed={autoConnect}
              onClick={onToggleAutoConnect}
              title={t('Reconnect to the last machine whenever this dialog opens.')}
              data-testid="plotter-auto-connect"
            >
              {t('Auto-connect')}: {autoConnect ? t('on') : t('off')}
            </button>
            <button
              type="button"
              id="plotter-status-connect"
              className="btn-primary py-1! px-2.5! text-xs! flex items-center gap-1"
              onClick={onConnect}
              title={t('Open the cutter’s port: the one that worked last time, else the one behind a cutter USB adapter.')}
              data-testid="plotter-connect"
            >
              <Plug size={12} aria-hidden="true" />{t('Connect cutter')}
            </button>
          </>
        ) : null}
        {conn.phase === 'open' && conn.nudge !== 'sent' && (
          <button type="button" className="btn py-1! px-2! text-xs! flex items-center gap-1" onClick={onDisconnect} disabled={busy}>
            <Unplug size={12} aria-hidden="true" />{t('Disconnect')}
          </button>
        )}
      </div>

      {/* Troubleshoot — plain steps with live facts, not a debug console. */}
      {helpOpen && conn.phase !== 'verified' && !simulated && (
        <ol className="mt-2 space-y-1.5 rounded border border-border bg-panel px-3 py-2 text-xs leading-relaxed" data-testid="plotter-troubleshoot">
          <li className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">1. {t('Port')}</span>
            <span className={ports.length === 0 ? 'text-warning' : 'text-muted'}>
              {native
                ? ports.length === 0
                  ? <>
                      {t('No serial port found. Check the USB cable, try another socket, and install the adapter driver (CH340) if the port never appears.')}
                      {' '}
                      {t('A cutter whose USB is in “printer” mode shows up as a printer instead — switch its USB mode to serial (virtual COM) on the panel.')}
                    </>
                  : `${t('Ports found')}: ${portsLine}`
                : t('The browser asks which port to use when you connect — pick the cutter’s.')}
            </span>
            {native && (
              <button type="button" className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-1" onClick={onRescan} disabled={portsLoading}>
                <RefreshCw size={11} className={portsLoading ? 'animate-spin' : ''} aria-hidden="true" />{t('Rescan serial ports')}
              </button>
            )}
            {driverNotes.length > 0 && (
              <span className="w-full text-muted">
                {driverNotes.map(n => <span key={n} className="block">· {t(n)}</span>)}
              </span>
            )}
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">2. {t('Open the port')}</span>
            <span className={conn.phase === 'error' ? 'text-danger' : 'text-success'}>
              {conn.phase === 'error'
                ? t(conn.detail) || t('Could not open the serial port')
                : t('Opens fine')}
            </span>
            {openHint && <span className="text-muted">{t(openHint)}</span>}
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">3. {t('Baud rate')}</span>
            <span className="text-muted">{t('Now')} {baud} · {t('try another — the head should nudge each time')}:</span>
            <span className="flex flex-wrap gap-1" role="group" aria-label={t('Baud rates to try')}>
              {rates.slice(0, 5).map(b => (
                <button key={b} type="button" className="btn py-0.5! px-1.5! text-[11px]! tabular-nums" onClick={() => onTryBaud(b)} disabled={busy || conn.phase === 'connecting'} data-testid={`plotter-try-baud-${b}`}>
                  {b}
                </button>
              ))}
            </span>
            {onToggleSlowLink && (
              <span className="flex w-full flex-wrap items-center gap-2">
                <span className="text-muted">{t('Job stops half-way or cuts garbage?')}</span>
                <button
                  type="button"
                  className={`btn py-0.5! px-1.5! text-[11px]! ${slowLink ? 'border-warning text-warning' : ''}`}
                  aria-pressed={slowLink}
                  onClick={onToggleSlowLink}
                  data-testid="plotter-slow-toggle"
                  title={t('Small chunks with a real pause after each — for a board that loses bytes at wire rate (no flow control, a tiny buffer). About 430 B/s.')}
                >
                  {t('Slow, compatible sending')}: {slowLink ? t('on') : t('off')}
                </button>
              </span>
            )}
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">4. {t('The machine')}</span>
            <span className="text-muted">{t('Powered on, the ONLINE light on, the cutter set to HP-GL / plotter mode on its panel.')}</span>
          </li>
          <li>
            <button type="button" className="btn py-0.5! px-1.5! text-[11px]! flex items-center gap-1" onClick={onOpenMachine}>
              <ChevronDown size={11} aria-hidden="true" />{t('Machine & debug tab — profiles, diagnostics report, console')}
            </button>
          </li>
        </ol>
      )}
    </div>
  );
}
