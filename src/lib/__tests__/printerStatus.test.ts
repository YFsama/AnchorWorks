import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pollPrinterStatus, pollSpoolerTier, pollAllSpoolerTier, pollWatchedSpoolerTier, mergeSpoolerIntoSnapshot, getPrinterSnapshot, setPrinterSnapshot, rememberPrinterSnapshot,
  listPrinterSnapshots, subscribePrinterSnapshot, subscribePrinterSnapshots, loadPrinterStatusPrefs, savePrinterStatusPrefs,
  loadCachedSnapshot, loadCachedSnapshots, latestCachedSnapshot, toCachedSnapshot, buildPrinterOverview, worstHealth, healthFromCoarse, MAX_WATCHED_PRINTERS,
  buildPrinterStatusReport, listStatusPrinters, configureSpoolerQueue, clearSpoolerJobs, cancelSpoolerJob, defaultFocusPrinter, isDocumentPrinter,
  readSpoolerJobs, shellKind, AUTO_REFRESH_CHOICES,
  type PrinterSnapshot,
} from '../printerStatus';
import { getVirtualPrinter, resetVirtualPrinter, virtualPrinterRows, VIRTUAL_PRINTER_2_ID, VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_MODEL } from '../printerSimulator';
import { VIRTUAL_LASER_ID } from '../virtualLaser';
import { PRINTER_STATUS_BITS, PRINTER_ATTRIBUTE_BITS } from '../printerErrors';

/** Installed queues for the tests that need real printers; null = the real
 *  enumeration (none under the test runner). */
const installed = vi.hoisted(() => ({ rows: null as null | import('../systemPrinters').SystemPrinter[] }));
vi.mock('../systemPrinters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../systemPrinters')>();
  return { ...actual, fetchSystemPrinters: async () => (installed.rows ? { printers: installed.rows, error: '' } : actual.fetchSystemPrinters()) };
});

beforeEach(() => {
  installed.rows = null;
  resetVirtualPrinter();
  setPrinterSnapshot(null);
  localStorage.clear();
});

/** Poll options for the virtual printer under the desktop shell. */
const V = { printer: VIRTUAL_PRINTER_ID, transport: 'virtual' as const, shell: 'tauri' as const };

describe('pollPrinterStatus against the virtual printer', () => {
  it('produces a healthy snapshot with ink, serial and model', async () => {
    const s = await pollPrinterStatus({ ...V, now: 5_000 });
    expect(s.virtual).toBe(true);
    expect(s.isEpson).toBe(true);
    expect(s.health).toBe('ok');
    expect(s.issues).toEqual([]);
    expect(s.ink.map(i => i.level)).toEqual([78, 64, 71, 90]);
    expect(s.serial).toBe('V5TN072411');
    expect(s.model).toBe(VIRTUAL_PRINTER_MODEL);
    expect(s.identity).toContain('MDL:ET-2800');
    expect(s.firmware).toBe('AW23K5');
    expect(s.queried).toBe(true);
    expect(s.gotReply).toBe(true);
    expect(s.waste).toBeNull();
  });

  it('notes the web shell as info when running in a browser — except for the virtual printer', async () => {
    // The simulator works in every shell, so it carries no desktop-app note.
    const sim = await pollPrinterStatus({ printer: VIRTUAL_PRINTER_ID, transport: 'virtual', shell: 'web' });
    expect(sim.issues).toEqual([]);
    expect(sim.health).toBe('ok');
    const real = await pollPrinterStatus({ printer: 'EPSON ET-2800 Series', transport: 'bare', shell: 'web' });
    expect(real.issues.map(i => i.id)).toContain('app.web-shell');
  });

  it('reads the waste counters on request', async () => {
    const s = await pollPrinterStatus({ ...V, readWaste: true });
    expect(s.waste!.map(w => [w.label, Math.round(w.percent!)])).toEqual([['Main waste pad', 21], ['Borderless waste', 12], ['Third waste counter', 0]]);
  });

  it.each([
    ['ink-low', 'warn', ['epson-st2.ink-low']],
    ['ink-out', 'error', ['epson-st2.ink-out', 'spooler.error', 'epson-st2.ink-low']],
    ['waste-overflow', 'error', ['epson-st2.box-full', 'epson-st2.waste-overflow', 'spooler.error', 'spooler.user-intervention']],
    ['paper-jam', 'error', ['epson-st2.paper-jam', 'spooler-job.error', 'spooler.error', 'spooler.paper-jam']],
    ['cover-open', 'error', ['epson-st2.cover-open', 'spooler.error']],
    ['printing', 'ok', ['spooler.printing']],
    ['paused', 'error', ['spooler-job.blocked', 'spooler.paused']],
    // An offline queue explains its own silence: no second "no reply" warning on top.
    ['offline', 'offline', ['spooler-job.offline', 'spooler.offline']],
    ['use-printer-offline', 'offline', ['spooler-job.offline', 'spooler.work-offline']],
    ['stuck-job', 'warn', ['spooler-job.stuck']],
  ] as const)('scenario %s → health %s', async (scenario, health, ids) => {
    getVirtualPrinter().loadScenario(scenario);
    const s = await pollPrinterStatus({ ...V, now: Date.now() });
    expect(s.health, s.issues.map(i => `${i.id}:${i.severity}`).join(', ')).toBe(health);
    expect(s.issues.map(i => i.id)).toEqual(ids);
  });

  it('carries the reset tools on a waste overflow', async () => {
    getVirtualPrinter().loadScenario('waste-overflow');
    const s = await pollPrinterStatus({ ...V });
    const overflow = s.issues.find(i => i.id === 'epson-st2.waste-overflow')!;
    expect(overflow.tools).toEqual(['read-waste', 'temp-reset', 'factory-reset']);
  });

  it('lists the virtual printer first, ahead of the OS queues', async () => {
    const list = await listStatusPrinters();
    expect(list.printers[0]!.name).toBe(VIRTUAL_PRINTER_ID);
    expect(list.printers[0]!.isEpson).toBe(true);
  });

  it('applies the queue fixes to the simulator', async () => {
    getVirtualPrinter().loadScenario('paused');
    await configureSpoolerQueue(VIRTUAL_PRINTER_ID, { paused: false });
    expect(getVirtualPrinter().spoolerStatus().status & PRINTER_STATUS_BITS.PAUSED).toBe(0);
    getVirtualPrinter().loadScenario('use-printer-offline');
    await configureSpoolerQueue(VIRTUAL_PRINTER_ID, { workOffline: false });
    expect(getVirtualPrinter().spoolerStatus().attributes & PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE).toBe(0);
    getVirtualPrinter().loadScenario('stuck-job');
    const jobs = await readSpoolerJobs(VIRTUAL_PRINTER_ID);
    await cancelSpoolerJob(VIRTUAL_PRINTER_ID, jobs[0]!.id);
    expect(await readSpoolerJobs(VIRTUAL_PRINTER_ID)).toHaveLength(1);
    expect(await clearSpoolerJobs(VIRTUAL_PRINTER_ID)).toEqual({ cancelled: 1, failed: 0 });
  });
});

describe('spooler tier merge', () => {
  const base = (over: Partial<PrinterSnapshot> = {}): PrinterSnapshot => ({
    at: 1_000, printer: 'Q', printerLabel: 'Q', port: 'USB001', driver: 'drv', isEpson: true, virtual: false,
    transport: 'bare', vendor: 'epson', answeredVia: null, host: null, hostSource: null, mib: null, network: null, probeError: null,
    coarse: 'idle', spooler: { status: 0, attributes: 0 }, jobs: [], st2: null, identity: '',
    firmware: '', model: '', serial: '', waste: null, ink: [], maintenanceBoxes: [], health: 'ok', issues: [],
    queried: true, gotReply: true, error: null, noPrinters: false, ...over,
  });

  it('re-diagnoses with the fresh bits without touching the protocol data', () => {
    const next = mergeSpoolerIntoSnapshot(base({ ink: [{ cartridge: 'Black', color: 'Black', level: 80 }] }), {
      spooler: { status: 0, attributes: PRINTER_ATTRIBUTE_BITS.WORK_OFFLINE | PRINTER_ATTRIBUTE_BITS.ENABLE_BIDI }, jobs: [{ id: 1, document: 'x', user: '', machine: '', dataType: 'RAW', status: 0, statusText: '', position: 1, totalPages: 1, pagesPrinted: 0, submittedMs: 0 }],
    }, 2_000, 'tauri');
    expect(next.health).toBe('offline');
    expect(next.issues.map(i => i.id)).toEqual(['spooler.work-offline']);
    expect(next.at).toBe(2_000);
    expect(next.ink).toHaveLength(1);
    // Bits left undefined keep their previous value.
    expect(mergeSpoolerIntoSnapshot(base(), { coarse: 'paper-jam' }).spooler).toEqual({ status: 0, attributes: 0 });
  });

  it('updates the shared snapshot for the chip', () => {
    const seen: Array<PrinterSnapshot | null> = [];
    const unsubscribe = subscribePrinterSnapshot(s => seen.push(s));
    setPrinterSnapshot(base());
    expect(getPrinterSnapshot()?.printer).toBe('Q');
    expect(seen).toHaveLength(1);
    unsubscribe();
    setPrinterSnapshot(null);
    expect(seen).toHaveLength(1);
  });

  it('pollSpoolerTier on the virtual printer never sends a protocol query', async () => {
    const s = await pollSpoolerTier(VIRTUAL_PRINTER_ID, 42);
    expect(s.queried).toBe(false);
    expect(s.at).toBe(42);
    expect(s.spooler).not.toBeNull();
  });

  it('a spooler-tier cold start (no list row yet) does not file an Epson under "Epson only"', async () => {
    // The chip's first tick runs before any list or protocol poll: the
    // emulator is an Epson by definition, a real queue by its name.
    const sim = await pollSpoolerTier(VIRTUAL_PRINTER_ID, 42);
    expect(sim.isEpson).toBe(true);
    expect(sim.issues.map(i => i.id)).not.toContain('app.non-epson');
    const real = await pollSpoolerTier('EPSON ET-2800 Series', 42);
    expect(real.isEpson).toBe(true);
    expect(real.issues.map(i => i.id)).not.toContain('app.non-epson');
    const other = await pollSpoolerTier('HP LaserJet', 42);
    expect(other.isEpson).toBe(false);
    expect(other.issues.map(i => i.id)).toContain('app.non-epson');
  });

  it('shellKind reports web under the test runner', () => {
    expect(shellKind()).toBe('web');
  });
});

describe('several printers at once', () => {
  it('each virtual queue is read through its own simulator', async () => {
    // The second queue starts low on ink while its Windows view still says idle.
    const second = await pollPrinterStatus({ ...V, printer: VIRTUAL_PRINTER_2_ID, now: 5_000 });
    expect(second.printerLabel).toBe('EPSON ET-2800 Series #2');
    expect(second.serial).toBe('V5TN072412');
    expect(second.health).toBe('warn');
    expect(second.issues.map(i => i.id)).toEqual(['epson-st2.ink-low']);
    expect(second.ink.map(i => i.level)).toEqual([14, 9, 52, 63]);
    // A jam on the second one is its own; the first one stays healthy.
    getVirtualPrinter(VIRTUAL_PRINTER_2_ID).loadScenario('paper-jam');
    expect((await pollPrinterStatus({ ...V, printer: VIRTUAL_PRINTER_2_ID, now: 5_000 })).issues.map(i => i.id)).toContain('epson-st2.paper-jam');
    expect((await pollPrinterStatus({ ...V, now: 5_000 })).health).toBe('ok');
    expect(getVirtualPrinter(VIRTUAL_PRINTER_ID).scenario).toBe('healthy');
    expect(getVirtualPrinter(VIRTUAL_PRINTER_2_ID).scenario).toBe('paper-jam');
  });

  it('keeps one snapshot per printer; remembering a peer does not change the selected one', async () => {
    const seen: PrinterSnapshot[] = [];
    const unsub = subscribePrinterSnapshots((s) => { seen.push(s); });
    const first = await pollPrinterStatus(V);
    setPrinterSnapshot(first);
    const second = await pollSpoolerTier(VIRTUAL_PRINTER_2_ID, 42);
    rememberPrinterSnapshot(second);
    unsub();
    expect(getPrinterSnapshot()?.printer).toBe(VIRTUAL_PRINTER_ID);
    expect(getPrinterSnapshot(VIRTUAL_PRINTER_2_ID)?.printer).toBe(VIRTUAL_PRINTER_2_ID);
    expect(getPrinterSnapshot(VIRTUAL_PRINTER_ID)).toBe(first);
    expect(listPrinterSnapshots().map(s => s.printer).sort()).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID]);
    // Publishing the selected printer also records it, so both readings were announced.
    expect(seen.map(s => s.printer)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID]);
    // Switching the selection keeps the other printer's reading around.
    setPrinterSnapshot(await pollPrinterStatus({ ...V, printer: VIRTUAL_PRINTER_2_ID }));
    expect(getPrinterSnapshot(VIRTUAL_PRINTER_ID)).toBe(first);
    expect(getPrinterSnapshot()?.printer).toBe(VIRTUAL_PRINTER_2_ID);
    // Null clears everything.
    setPrinterSnapshot(null);
    expect(listPrinterSnapshots()).toEqual([]);
  });

  it('pollAllSpoolerTier reads the spooler tier of every queue without a protocol query', async () => {
    const all = await pollAllSpoolerTier([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID], 7);
    expect(all.map(s => s.printer)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID]);
    expect(all.every(s => !s.queried && s.at === 7)).toBe(true);
    expect(all.map(s => s.health)).toEqual(['ok', 'ok']);
    // Low ink is protocol data: the spooler tier alone does not see it.
    expect(all[1]!.ink).toEqual([]);
    expect(MAX_WATCHED_PRINTERS).toBe(32);
  });

  it('pollWatchedSpoolerTier reads the selected queue first, then every other one, off one list', async () => {
    const picked = await pollWatchedSpoolerTier(VIRTUAL_PRINTER_2_ID, 9);
    expect(picked.list.printers.map(p => p.name)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
    expect(picked.focus).toBe(VIRTUAL_PRINTER_2_ID);
    expect(picked.snapshots.map(s => s.printer)).toEqual([VIRTUAL_PRINTER_2_ID, VIRTUAL_PRINTER_ID, VIRTUAL_LASER_ID]);
    expect(picked.snapshots.every(s => s.at === 9 && !s.queried)).toBe(true);
    // Nothing selected: the default focus leads — here the demo printer, the only queue there is.
    const none = await pollWatchedSpoolerTier('', 9);
    expect(none.focus).toBe(VIRTUAL_PRINTER_ID);
    expect(none.snapshots.map(s => s.printer)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
    // A queue the list no longer has is still read, so its error is reported rather than hidden —
    // but it gives way to the default focus.
    const gone = await pollWatchedSpoolerTier('EPSON ET-2800 Series', 9);
    expect(gone.focus).toBe(VIRTUAL_PRINTER_ID);
    expect(gone.snapshots.map(s => s.printer)).toEqual([VIRTUAL_PRINTER_ID, 'EPSON ET-2800 Series', VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
  });

  it('keeps the demo queues out of every list once a real printer is installed', async () => {
    installed.rows = [
      { name: 'HP LaserJet', port: 'USB001', driver: 'HP Universal', isDefault: false, isNetwork: false, status: 'idle', isEpson: false },
      { name: 'Epson L3250 Series', port: 'USB002', driver: 'EPSON', isDefault: true, isNetwork: false, status: 'idle', isEpson: true },
    ];
    expect((await listStatusPrinters()).printers.map(p => p.name)).toEqual(['HP LaserJet', 'Epson L3250 Series']);
    // A saved demo pick is neither listed nor polled; the default focus takes over.
    const r = await pollWatchedSpoolerTier(VIRTUAL_PRINTER_ID, 11);
    expect(r.focus).toBe('Epson L3250 Series');
    expect(r.snapshots.map(s => s.printer)).toEqual(['Epson L3250 Series', 'HP LaserJet']);
    expect(r.snapshots.every(s => s.at === 11)).toBe(true);
    // The demo queues come back as soon as no real printer is left.
    installed.rows = [];
    expect((await listStatusPrinters()).printers.map(p => p.name)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
  });

  it('defaultFocusPrinter prefers paper queues, the Windows default among them', () => {
    const row = (name: string, isDefault = false, port = 'USB001', driver = 'Driver') =>
      ({ name, port, driver, isDefault, isNetwork: false, status: 'idle', isEpson: false });
    const queues = [
      ...virtualPrinterRows(),
      row('Microsoft Print to PDF', true, 'PORTPROMPT:', 'Microsoft Print To PDF'),
      row('OneNote', false, 'PORTPROMPT:', 'OneNote'),
      row('HP LaserJet', false, '192.168.1.4', 'HP Universal'),
      row('Epson L3250', false, '192.168.1.5', 'EPSON'),
    ];
    // PDF is the Windows default but prints to a file: the first paper queue wins.
    expect(defaultFocusPrinter({ printers: queues })).toBe('HP LaserJet');
    // A paper queue that is the default leads the other paper queues.
    queues[6]!.isDefault = true;
    expect(defaultFocusPrinter({ printers: queues })).toBe('Epson L3250');
    // Only document printers installed: the default one, else the first.
    expect(defaultFocusPrinter({ printers: queues.slice(0, 5) })).toBe('Microsoft Print to PDF');
    // No printer at all: the demo queue.
    expect(defaultFocusPrinter({ printers: virtualPrinterRows() })).toBe(VIRTUAL_PRINTER_ID);
    expect(defaultFocusPrinter({ printers: [] })).toBe('');
    expect(isDocumentPrinter(row('Fax', false, 'SHRFAX:', 'Fax'))).toBe(true);
    expect(isDocumentPrinter(row('EPSON L3250 Series'))).toBe(false);
  });

  it('publishing a snapshot remembers the printer as the pick', async () => {
    setPrinterSnapshot(null);
    expect(loadPrinterStatusPrefs().printer).toBeUndefined();
    const s = await pollPrinterStatus({ ...V, now: 7_000 });
    setPrinterSnapshot(s);
    expect(loadPrinterStatusPrefs().printer).toBe(VIRTUAL_PRINTER_ID);
    // The same pick again does not rewrite the prefs on every tick (the per-printer cache may).
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    setPrinterSnapshot({ ...s, at: s.at + 15_000 });
    expect(writes.mock.calls.map(c => c[0])).not.toContain('vector.printer.status.prefs');
    writes.mockRestore();
  });

  it('builds one overview line per queue, from a reading where there is one and from the coarse word otherwise', async () => {
    const list = await listStatusPrinters();
    expect(list.printers.map(p => p.name)).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID, VIRTUAL_LASER_ID]);
    const first = await pollPrinterStatus(V);
    const rows = buildPrinterOverview(list, first.at + 5_000, (name) => (name === VIRTUAL_PRINTER_ID ? first : undefined));
    expect(rows.map(r => [r.printer, r.label, r.health, r.alerts, r.ink.length, r.ageMs])).toEqual([
      [VIRTUAL_PRINTER_ID, 'Virtual printer (demo)', 'ok', 0, 4, 5_000],
      [VIRTUAL_PRINTER_2_ID, 'Virtual printer 2 (demo)', 'ok', 0, 0, null],
      [VIRTUAL_LASER_ID, 'Virtual laser printer (demo)', 'ok', 0, 0, null],
    ]);
    expect(rows[1]!.coarse).toBe('idle');
    expect(rows.every(r => r.virtual)).toBe(true);
    expect(rows.map(r => r.isEpson)).toEqual([true, true, false]);
    // The compact cached copy is a valid source too (no coarse word of its own).
    const low = await pollPrinterStatus({ ...V, printer: VIRTUAL_PRINTER_2_ID });
    const fromCache = buildPrinterOverview(list, low.at + 1_000, (name) => (name === VIRTUAL_PRINTER_2_ID ? toCachedSnapshot(low) : undefined));
    expect(fromCache.map(r => [r.health, r.alerts, r.coarse, r.ink.length, r.ageMs])).toEqual([['ok', 0, 'idle', 0, null], ['warn', 1, 'idle', 4, 1_000], ['ok', 0, 'idle', 0, null]]);
  });

  it('ranks health and reads it off a coarse word', () => {
    expect(worstHealth(['ok', 'warn', null, 'offline'])).toBe('offline');
    expect(worstHealth(['offline', 'error'])).toBe('error');
    expect(worstHealth(['unknown', 'ok'])).toBe('unknown');
    expect(worstHealth([])).toBe('ok');
    expect(healthFromCoarse('paper-jam')).toBe('error');
    expect(healthFromCoarse('paper-out')).toBe('error');
    expect(healthFromCoarse('offline')).toBe('offline');
    expect(healthFromCoarse('paused')).toBe('warn');
    expect(healthFromCoarse('printing')).toBe('ok');
    expect(healthFromCoarse('unknown')).toBe('unknown');
    expect(healthFromCoarse(null)).toBe('unknown');
  });
});

describe('persistence', () => {
  it('round-trips prefs and keeps the auto-refresh choices', async () => {
    savePrinterStatusPrefs({ printer: 'X', transport: 'd4', autoRefreshMs: 30_000, readWaste: true });
    expect(loadPrinterStatusPrefs()).toEqual({ printer: 'X', transport: 'd4', autoRefreshMs: 30_000, readWaste: true });
    savePrinterStatusPrefs({ host: '10.0.0.5' });
    expect(loadPrinterStatusPrefs()).toMatchObject({ printer: 'X', host: '10.0.0.5' });
    expect([...AUTO_REFRESH_CHOICES]).toEqual([0, 15_000, 30_000, 60_000]);
  });

  it('caches a compact snapshot per printer and ignores corrupt cache', async () => {
    const s = await pollPrinterStatus({ ...V });
    setPrinterSnapshot(s);
    const cached = loadCachedSnapshot(VIRTUAL_PRINTER_ID)!;
    expect(cached.printer).toBe(VIRTUAL_PRINTER_ID);
    expect(cached.ink).toHaveLength(4);
    // The protocol block rides along (a spooler-only refresh re-derives the
    // issues it caused); the environment and job details do not.
    expect(cached.st2!.ink).toHaveLength(4);
    expect('jobs' in cached).toBe(false);
    expect(JSON.stringify(cached).length).toBeLessThan(4_000);
    expect(loadCachedSnapshot('never-read')).toBeNull();
    // A second printer keeps its own entry; both survive a cold start, and the
    // newest one is the chip's stand-in selection.
    setPrinterSnapshot(await pollPrinterStatus({ ...V, printer: VIRTUAL_PRINTER_2_ID }));
    expect([...loadCachedSnapshots().keys()].sort()).toEqual([VIRTUAL_PRINTER_ID, VIRTUAL_PRINTER_2_ID]);
    expect(latestCachedSnapshot()!.printer).toBe(VIRTUAL_PRINTER_2_ID);
    localStorage.setItem('vector.printer.status.last', '{not json');
    expect(loadCachedSnapshots().size).toBe(0);
    localStorage.setItem('vector.printer.status.last', JSON.stringify({ nope: 1 }));
    expect(loadCachedSnapshots().size).toBe(0);
  });

  it('a cold start keeps the cached protocol data through the first spooler tick', async () => {
    getVirtualPrinter().loadScenario('ink-low');
    setPrinterSnapshot(await pollPrinterStatus(V));
    // New session: memory is gone, the cache stays.
    setPrinterSnapshot(null);
    const s = await pollSpoolerTier(VIRTUAL_PRINTER_ID, 9_000);
    expect(s.ink.map(i => i.level)).toEqual([14, 9, 52, 63]);
    expect(s.health).toBe('warn');
    expect(s.issues.map(i => i.id)).toEqual(['epson-st2.ink-low']);
    // Not re-queried: the block is the cached one, dated now by the merge.
    expect(s.queried).toBe(true);
    expect(s.st2!.ink[0]!.level).toBe(14);
    // A printer that was never read starts empty.
    expect((await pollSpoolerTier(VIRTUAL_PRINTER_2_ID, 9_000)).ink).toEqual([]);
  });

  it('toCachedSnapshot keeps at most eight issues', () => {
    const s: PrinterSnapshot = {
      at: 0, printer: 'Q', printerLabel: 'Q', port: '', driver: '', isEpson: true, virtual: false, transport: 'bare',
      vendor: 'epson', answeredVia: null, host: null, hostSource: null, mib: null, network: null, probeError: null,
      coarse: null, spooler: null, jobs: null, st2: null, identity: '', firmware: '', model: '', serial: '', waste: null,
      ink: [], maintenanceBoxes: [], health: 'error', queried: false, gotReply: false, error: null, noPrinters: false,
      issues: Array.from({ length: 12 }, (_, i) => ({
        id: `x.${i}`, family: 'app' as const, code: 'c', severity: 'info' as const, title: 't', cause: 'c', fixes: ['f'], source: 'app' as const,
      })),
    };
    expect(toCachedSnapshot(s).issues).toHaveLength(8);
  });
});

describe('buildPrinterStatusReport', () => {
  it('writes a plain-text bundle with environment, printer, issues, queue and log', async () => {
    getVirtualPrinter().loadScenario('waste-overflow');
    const s = await pollPrinterStatus({ printer: VIRTUAL_PRINTER_ID, transport: 'virtual', readWaste: true, now: Date.UTC(2026, 10, 30), shell: 'tauri' });
    const text = buildPrinterStatusReport({
      snapshot: s, env: [['Shell', 'web']], spoolerStatus: getVirtualPrinter().spoolerStatus(), jobs: [],
      selfTestSteps: [{ label: 'Runtime', status: 'pass', detail: 'x', ms: 3 }], logLines: ['TX 73 74', 'RX 12 B'],
      now: new Date(Date.UTC(2026, 10, 30, 0, 0, 5)),
    });
    expect(text).toContain('Anchorworks printer status report');
    expect(text).toContain('- Shell: web');
    expect(text).toContain('(virtual printer)');
    expect(text).toContain('Health: error');
    expect(text).toContain('Waste ink pad counter overflow');
    expect(text).toContain('· ');
    expect(text).toContain('Print self-test (1 steps)');
    expect(text).toContain('[pass] Runtime (3 ms) — x');
    expect(text).toContain('Windows queue (0 jobs)');
    expect(text).toContain('TX 73 74');
    expect(text).toContain('Snapshot age: 5 s');
  });

  it('handles no snapshot and empty logs', () => {
    const text = buildPrinterStatusReport({ snapshot: null, env: [], spoolerStatus: null, jobs: [], logLines: [] });
    expect(text).toContain('(no snapshot');
    expect(text).toContain('(empty)');
  });

  it('reports a real queue in the web shell as unanswered, not as a crash', async () => {
    // A web shell with a real (non-virtual) queue: no spooler, the protocol
    // query throws because no RAW channel exists.
    const s = await pollPrinterStatus({ printer: 'EPSON Real', transport: 'bare' });
    expect(s.queried).toBe(true);
    expect(s.gotReply).toBe(false);
    expect(s.issues.map(i => i.id)).toContain('app.no-reply');
    expect(s.issues.map(i => i.id)).toContain('app.web-shell');
  });
});
