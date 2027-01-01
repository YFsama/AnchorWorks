import { test, expect, type Locator, type Page } from './fixtures';
import * as fs from 'node:fs';

// Plotter dialog workflow (2026-11, Impl-A; re-anchored on the Cutting tab in
// 2026-12, 0.22): "connect → see where it cuts → test cut → send" and
// "check the preview" are the two real jobs of this card, so the spec drives
// exactly those, on the running app:
//
//   ① every open lands on Cutting (the main line: the placement picture) —
//      connected or not; the former preview is one tab to the right
//   ② the machine bar above every tab says "Not connected" and its
//      "Connect cutter" button lands on the Machine tab's connection card
//   ③ that connection card is on the Machine tab's FIRST screen — no
//      scrolling, nothing to expand
//   ④ Test cut / Start cut / Send via USB while unlinked never surface a raw
//      browser exception: a readable hint, and the Machine tab. Web Serial
//      cannot be driven by Playwright, so navigator.serial is stubbed per
//      test (requestPort rejecting = the user dismissed the chooser;
//      resolving a fake port = the user picked one). A picked port is
//      "open, unproven" (amber), never green: the fake machine never answers.
//   ⑤ the diagnostics card starts collapsed; once linked, the positioning
//      card (jog / origin / pen / test cuts) is on screen uncollapsed
//   ⑥ 960×600: the connection card still fits without scrolling and the
//      pinned footer action is hit-testable on first paint
//   ⑦ the cut line stays a thin line at any preview scale (rasterised and
//      measured), and the sheet no longer renders as a dark "black frame"
//
// Console policy: page errors must be zero. Console errors are asserted to
// contain nothing from the plotter files — one unrelated dev-mode React
// warning (PropertiesPanel → Toolbar render-phase update, owned elsewhere)
// is known to print as console.error.

const SHOTS = 'C:/tmp/aw_qa/implA';
const OUTLINE = 'CUT PREVIEW';

function attachErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR ${String(e).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  return errors;
}

function expectNoPlotterErrors(errors: string[]): void {
  const pageErrors = errors.filter((e) => e.startsWith('PAGEERROR'));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  const mine = errors.filter((e) => /PlotterDialog|PlotterConsole|CutPreview|plotterLink|plotterGuards/i.test(e));
  expect(mine, mine.join('\n')).toEqual([]);
}

/** navigator.serial stub: counts chooser requests, can "cancel", and records
 *  every byte written to a fake port. Installed before the app boots. */
async function stubSerial(page: Page, { cancel = false } = {}): Promise<void> {
  await page.addInitScript(({ cancel: doCancel }) => {
    type Stub = { requestPort: number; open: number; openArgs: unknown; written: string; cancel: boolean };
    const calls: Stub = { requestPort: 0, open: 0, openArgs: null, written: '', cancel: !!doCancel };
    (window as unknown as { __plotterStub: Stub }).__plotterStub = calls;
    const makePort = () => ({
      open: async (o: unknown) => { calls.open++; calls.openArgs = o; },
      close: async () => { /* released */ },
      setSignals: async () => { /* not needed */ },
      getInfo: () => ({}),
      readable: new ReadableStream<Uint8Array>({ start() { /* stays open */ } }),
      writable: new WritableStream<Uint8Array>({
        write(chunk: Uint8Array) { calls.written += new TextDecoder().decode(chunk); },
      }),
    });
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: async () => [],
        requestPort: () => {
          calls.requestPort++;
          if (calls.cancel) {
            return Promise.reject(new DOMException(
              "Failed to execute 'requestPort' on 'Serial': No port selected by the user.", 'NotFoundError'));
          }
          return Promise.resolve(makePort());
        },
      },
    });
  }, { cancel });
}

interface SerialStub { requestPort: number; open: number; openArgs: { baudRate: number } | null; written: string }
const stub = (page: Page): Promise<SerialStub> => page.evaluate(() => (window as unknown as { __plotterStub: SerialStub }).__plotterStub);

async function setupSession(page: Page, rects: Array<readonly [number, number, number, number]> = [[-60, -40, 140, 70]]): Promise<void> {
  await page.goto('/');
  await page.getByRole('menubar').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#main-canvas').waitFor({ state: 'attached', timeout: 20_000 });
  await page.waitForTimeout(600);
  const { width: vw, height: vh } = page.viewportSize()!;
  for (const [dx, dy, w, h] of rects) {
    await page.click('button[data-tool="rect"]');
    await page.mouse.move(vw / 2 + dx, vh / 2 + dy);
    await page.mouse.down();
    await page.mouse.move(vw / 2 + dx + w, vh / 2 + dy + h, { steps: 6 });
    await page.mouse.up();
  }
  await page.click('button[data-tool="select"]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  // The preview counts what is on the canvas — make sure the shapes landed
  // (a cold first load after a dev-server re-transform can swallow a drag).
  if (rects.length) await expect(page.getByText(new RegExp(`Objects\\s+${rects.length}\\b`)).first()).toBeVisible({ timeout: 10_000 });
}

async function openPlotter(page: Page): Promise<Locator> {
  await page.keyboard.press('Control+k');
  const input = page.locator('input[placeholder="Type a command or search…"]');
  await input.waitFor({ state: 'visible', timeout: 10_000 });
  await input.fill('Send to Plotter…');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Send to Plotter / Cutter' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(500); // palette close + dialog open transition
  return dialog;
}

const footer = (dialog: Locator, label: string) => dialog.locator('[aria-label="Plotter output actions"]').getByRole('button', { name: label, exact: true });
const selectedTabId = (dialog: Locator) => dialog.locator('[role="tablist"][aria-label="Plotter sections"] [aria-selected="true"]').getAttribute('id');
const bar = (dialog: Locator) => dialog.locator('[data-testid="plotter-link-strip"]');

async function shot(page: Page, dialog: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await dialog.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe('plotter dialog workflow', () => {
  test('① every open lands on Cutting with the placement picture; tabs read Cutting → Job & output → Cut settings → Calibrate & test → Machine & debug', async ({ page }) => {
    const errors = attachErrors(page);
    await setupSession(page); // one rect → the canvas-SVG fallback cuts its outline
    const dialog = await openPlotter(page);

    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
    const placement = dialog.locator('[data-testid="plotter-placement"]');
    await expect(placement).toBeVisible();
    // The main line's three actions are on the first screen.
    await expect(dialog.locator('[data-testid="plotter-home-test-cut"]')).toBeVisible();
    await expect(dialog.locator('[data-testid="plotter-start-cut"]')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save File', exact: true })).toBeVisible();
    // The default placement is "job at the blade", and the picture says what to do on the panel.
    await expect(placement).toHaveAttribute('data-placement-mode', 'job');
    await expect(dialog.locator('[data-testid="plotter-placement-hint"]')).toContainText('press Origin / Set on the machine’s panel');
    await expect(dialog.locator('[data-testid="plotter-home-placement-job"]')).toHaveAttribute('aria-checked', 'true');
    await shot(page, dialog, 'home-1440x900');
    // Display order = workflow order (and the arrow-key roaming order).
    const order = await dialog.locator('[role="tablist"][aria-label="Plotter sections"] [role="tab"]').allTextContents();
    expect(order.map((s) => s.trim())).toEqual(['Cutting', 'Job & output', 'Cut settings', 'Calibrate & test', 'Machine & debug']);

    // The former preview page, one tab to the right: unchanged in substance.
    await dialog.locator('#plotter-tab-output').click();
    await expect(dialog.locator('[data-plotter-pane="output"]')).toBeVisible();
    const preview = dialog.locator('svg[aria-label="Cut preview"]');
    await expect(preview).toBeVisible();
    // Exactly the rect's outline is drawn — the canvas background rect is not a cut path.
    await expect(preview.locator('polygon, polyline')).toHaveCount(1);
    // Pinned summary (and its screen-reader twin) count the paths that ship.
    await expect(dialog.getByText(/Canvas artwork · 1 paths/).first()).toBeVisible();
    // …and it sits ON the artwork (document space), not stacked on the page
    // origin: the rect was drawn around the viewport centre.
    const placed = await preview.evaluate((svg) => {
      const el = svg as unknown as SVGSVGElement;
      const sheet = el.querySelector('rect[fill^="url(#cut-checker)"]')!.getBoundingClientRect();
      const poly = el.querySelector('polygon, polyline')!.getBoundingClientRect();
      return {
        fx: (poly.left + poly.width / 2 - sheet.left) / sheet.width,
        fy: (poly.top + poly.height / 2 - sheet.top) / sheet.height,
        onSheet: poly.left > sheet.left + 4 && poly.top > sheet.top + 4,
      };
    });
    console.log(`    canvas-mode outline placement on the sheet: ${JSON.stringify(placed)}`);
    expect(placed.onSheet).toBe(true);
    expect(placed.fx).toBeGreaterThan(0.35);
    expect(placed.fx).toBeLessThan(0.7);
    expect(placed.fy).toBeGreaterThan(0.2);
    expect(placed.fy).toBeLessThan(0.7);
    await preview.screenshot({ path: `${SHOTS}/preview-canvas-mode.png` });

    // Roving tabindex: only the selected tab is in the Tab sequence; arrows roam.
    await expect(dialog.locator('#plotter-tab-output')).toHaveAttribute('tabindex', '0');
    await expect(dialog.locator('#plotter-tab-cut')).toHaveAttribute('tabindex', '-1');
    await dialog.locator('#plotter-tab-output').focus();
    await page.keyboard.press('ArrowRight');
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-cut');
    await expect(dialog.locator('#plotter-tab-cut')).toBeFocused();
    await page.keyboard.press('End');
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-machine');
    await page.keyboard.press('ArrowRight'); // wraps
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');

    // Reopening lands on Cutting again (the landing tab is not sticky).
    await dialog.locator('#plotter-tab-output').click(); // the legacy footer's Cancel lives here
    await footer(dialog, 'Cancel').click();
    await expect(dialog).toBeHidden();
    await openPlotter(page);
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
    expectNoPlotterErrors(errors);
  });

  test('② the machine bar reads "Not connected" on the first screen; "Connect cutter" lands on the Machine tab connection card', async ({ page }) => {
    await stubSerial(page, { cancel: true });
    await setupSession(page);
    const dialog = await openPlotter(page);
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'idle');
    await expect(bar(dialog).locator('[role="status"]')).toContainText('Not connected');
    // The bar is on the first screen, above the placement picture.
    const barBox = await bar(dialog).boundingBox();
    const placementBox = await dialog.locator('[data-testid="plotter-placement"]').boundingBox();
    expect(barBox!.y).toBeLessThan(placementBox!.y);
    expect(barBox!.y).toBeGreaterThanOrEqual(0);
    // …and it is the same bar on every tab.
    for (const id of ['output', 'cut', 'calibrate', 'machine']) {
      await dialog.locator(`#plotter-tab-${id}`).click();
      await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'idle');
    }

    // Connect opens the chooser on the operator's behalf; dismissing it is
    // explained in words — never the browser's raw text — and lands on the
    // connection card. It is not an error on the bar.
    await dialog.locator('#plotter-tab-home').click();
    await dialog.locator('[data-testid="plotter-connect"]').click();
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-machine');
    await expect(dialog.locator('[data-plotter-card="connect"]')).toBeVisible();
    await expect(dialog.locator('#plotter-connect-primary')).toBeFocused();
    await expect(page.getByText(/Port selection cancelled/).first()).toBeVisible();
    await expect(page.getByText(/Failed to execute|requestPort|No port selected by the user/)).toHaveCount(0);
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'idle');
  });

  for (const vp of [{ name: '1440x900', width: 1440, height: 900 }, { name: '960x600', width: 960, height: 600 }]) {
    test(`③ + ⑥ ${vp.name}: the connection card is on the Machine tab's first screen — no scrolling, nothing to expand`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setupSession(page);
      const dialog = await openPlotter(page);
      await dialog.locator('#plotter-tab-machine').click();

      // Geometry proof: the scroll container is at the top and the whole card
      // lies inside its visible box (which itself lies inside the viewport).
      const geo = await dialog.locator('[data-plotter-pane="machine"]').evaluate((pane) => {
        const scroller = pane.closest('.overflow-y-auto') as HTMLElement;
        const card = pane.querySelector('[data-plotter-card="connect"]') as HTMLElement;
        const s = scroller.getBoundingClientRect();
        const c = card.getBoundingClientRect();
        const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
        return {
          scrollTop: scroller.scrollTop,
          cardTopInScroller: Math.round(c.top - s.top),
          cardBottomInScroller: Math.round(s.bottom - c.bottom), // ≥ 0 → fully visible without scrolling
          cardHeight: Math.round(c.height),
          cardTopInViewport: Math.round(c.top),
          covered: !!(hit && card.contains(hit)),
          firstCard: pane.querySelector('[data-plotter-card]')?.getAttribute('data-plotter-card'),
          order: Array.from(pane.querySelectorAll('[data-plotter-card]')).map((el) => el.getAttribute('data-plotter-card')),
        };
      });
      console.log(`    connection-card geometry @${vp.name}: ${JSON.stringify(geo)}`);
      expect(geo.firstCard).toBe('connect');
      expect(geo.order).toEqual(['connect', 'diagnostics']); // no jog card while unlinked; setup grid is slotted (no data attr)
      expect(geo.scrollTop).toBe(0);
      expect(geo.cardTopInScroller).toBeGreaterThanOrEqual(0);
      expect(geo.cardBottomInScroller).toBeGreaterThanOrEqual(0); // the proof: visible WITHOUT scrolling
      expect(geo.cardTopInViewport).toBeGreaterThanOrEqual(0);
      expect(geo.covered).toBe(true);

      // Every connection control is visible and hit-testable on that first screen.
      for (const sel of ['#plotter-connect-primary', 'select[aria-label="Baud rate"]', 'select[aria-label="Flow control"]']) {
        const el = dialog.locator(`[data-plotter-card="connect"] ${sel}`);
        await expect(el).toBeVisible();
        expect(await el.evaluate((n) => { const r = (n as HTMLElement).getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (hit === n || n.contains(hit)); }), sel).toBe(true);
      }
      // Nothing had to be expanded: the diagnostics card is still collapsed.
      await expect(dialog.locator('#plotter-diagnostics-toggle')).toHaveAttribute('aria-expanded', 'false');

      // ⑥ The pinned footer action is clickable on first paint.
      const send = footer(dialog, 'Send via USB');
      await expect(send).toBeEnabled();
      expect(await send.evaluate((n) => { const r = (n as HTMLElement).getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.top >= 0 && r.bottom <= innerHeight && !!hit && (hit === n || n.contains(hit)); })).toBe(true);

      await shot(page, dialog, `machine-${vp.name}`);
      await dialog.locator('#plotter-tab-cut').click();
      await shot(page, dialog, `cut-${vp.name}`);
      await dialog.locator('#plotter-tab-output').click();
      await shot(page, dialog, `output-${vp.name}`);
    });
  }

  test('④ unlinked Test cut on the Cutting tab / Send via USB (chooser dismissed): readable hint, never the raw browser text, Machine tab', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 });
    await stubSerial(page, { cancel: true });
    await setupSession(page);
    const dialog = await openPlotter(page);

    await dialog.locator('[data-testid="plotter-home-test-cut"]').click();
    // The chooser was opened on the operator's behalf, exactly once…
    expect((await stub(page)).requestPort).toBe(1);
    // …and the dismissal is explained in plain words.
    await expect(page.getByText(/Port selection cancelled/).first()).toBeVisible();
    await expect(page.getByText(/Failed to execute|requestPort|No port selected by the user/)).toHaveCount(0);
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-machine');
    await expect(dialog.locator('[data-plotter-card="connect"]')).toBeVisible();
    // The status is "Not connected" — a dismissed chooser is not an error, on the card or on the bar.
    await expect(dialog.locator('[data-plotter-card="connect"]')).toContainText('Not connected');
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'idle');
    // Nothing reached a port.
    const after = await stub(page);
    expect(after.open).toBe(0);
    expect(after.written).toBe('');
    await shot(page, dialog, 'unlinked-test-cut-960x600');

    // Back to Job & output; Send via USB takes the same route.
    await dialog.locator('#plotter-tab-output').click();
    await footer(dialog, 'Send via USB').click();
    await expect(page.getByText(/Port selection cancelled/).first()).toBeVisible();
    expect((await stub(page)).requestPort).toBe(2);
    await expect(page.getByText(/Failed to execute|requestPort/)).toHaveCount(0);
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-machine');
    await expect(page.getByText(/Sent to plotter|Test cut sent/)).toHaveCount(0);
  });

  test('④ unlinked Start cut (port chosen): the chooser is opened, the port is opened at 9600 and asked once, the job streams from the blade — and the bar stays honest (amber)', async ({ page }) => {
    await stubSerial(page);
    await setupSession(page);
    const dialog = await openPlotter(page);
    const progress = page.getByText(/Sending \d+\/\d+ B/);

    await dialog.locator('[data-testid="plotter-start-cut"]').click();
    // The chooser was requested once…
    await expect.poll(async () => (await stub(page)).requestPort).toBe(1);
    // …the chosen port was opened at the HP-GL default and asked one question (area query), then the job streamed.
    await expect.poll(async () => (await stub(page)).open, { timeout: 8_000 }).toBe(1);
    expect((await stub(page)).openArgs?.baudRate).toBe(9600);
    await expect.poll(async () => (await stub(page)).written, { timeout: 8_000 }).toMatch(/^OH;[\s\S]*PU/);
    const wire = (await stub(page)).written;
    // Job placement "at the blade": the first pen-down sits on the machine origin, not at the rect's page position.
    // (Travels are `PU;PAx,y;` — the form every board moves on.)
    const firstMove = /PU;PA(-?\d+),(-?\d+);/.exec(wire)!;
    expect(Math.abs(Number(firstMove[1]))).toBeLessThan(60); // ≤ 1.5 mm of plotter units
    expect(Math.abs(Number(firstMove[2]))).toBeLessThan(60);
    await expect(page.getByText(/Sent to plotter/).first()).toBeVisible({ timeout: 8_000 });
    // Still on the Cutting tab; the bar says the port is open and the machine is NOT yet proven — amber, with the nudge on offer.
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'open');
    await expect(bar(dialog)).toContainText('Port open — machine not confirmed yet');
    await expect(bar(dialog)).toContainText(/@ 9600/);
    await expect(dialog.locator('[data-testid="plotter-nudge"]')).toBeVisible();
    await expect(progress).toHaveCount(0); // stream finished
    await shot(page, dialog, 'home-connected-open');

    // The nudge goes out (3 mm out and back, pen up), the operator answers, the bar turns green.
    const before = (await stub(page)).written.length;
    await dialog.locator('[data-testid="plotter-nudge"]').click();
    await expect.poll(async () => (await stub(page)).written.slice(before), { timeout: 5_000 }).toContain('PU;PA0,0;PA120,0;PA0,0;');
    await dialog.locator('[data-testid="plotter-nudge-yes"]').click();
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'verified');
    await expect(bar(dialog)).toContainText('Connected');
    await shot(page, dialog, 'home-connected-verified');
  });

  test('④ Test cut on the Cutting tab is a job in miniature: cut at the blade, no IN;, no sheet feed', async ({ page }) => {
    await stubSerial(page);
    await setupSession(page);
    const dialog = await openPlotter(page);

    await dialog.locator('[data-testid="plotter-home-test-cut"]').click();
    // The port was opened and asked once on the test's behalf, then the pattern streamed.
    await expect.poll(async () => (await stub(page)).written, { timeout: 8_000 }).toMatch(/^OH;[\s\S]*PD/);
    await expect(page.getByText(/Test cut sent/).first()).toBeVisible({ timeout: 8_000 });
    const wire = (await stub(page)).written;
    const pattern = wire.slice(wire.indexOf('OH;') + 3);
    // It never resets the machine and never feeds the sheet: the origin set on the panel survives the test.
    expect(pattern).not.toMatch(/(?<![A-Za-z])IN;/);
    expect(pattern).not.toContain('!PG');
    // And it is cut at the blade: a 20 mm square whose corner is the machine origin (40 plotter units to the mm).
    const coords = Array.from(pattern.matchAll(/P[UD]([\d.,-]+);/g)).flatMap(m => m[1].split(',').map(Number));
    expect(coords.length).toBeGreaterThan(8);
    expect(Math.min(...coords)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...coords)).toBeLessThanOrEqual(860);
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
  });

  test('⑤ diagnostics start collapsed; once linked the positioning card is on screen, uncollapsed, next to the test cuts', async ({ page }) => {
    await stubSerial(page);
    await setupSession(page);
    const dialog = await openPlotter(page);
    await dialog.locator('#plotter-tab-machine').click();

    // Collapsed by default, and no longer called "Debug console".
    const toggle = dialog.locator('#plotter-diagnostics-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveText(/Diagnostics & console/);
    await expect(dialog.getByText(/Debug console/)).toHaveCount(0);
    await expect(dialog.locator('#plotter-diagnostics-body')).toHaveCount(0);
    await expect(dialog.locator('[data-plotter-card="jog"]')).toHaveCount(0); // nothing to jog yet

    // Connect through the card's own action → the positioning card appears.
    await dialog.locator('#plotter-connect-primary').click();
    const jog = dialog.locator('#plotter-jog-card');
    await expect(jog).toBeVisible({ timeout: 8_000 });
    await expect(dialog.locator('[data-plotter-card="connect"]')).toContainText(/Disconnect/);
    for (const name of ['Move up', 'Move down', 'Move left', 'Move right', 'Set origin']) {
      await expect(jog.getByRole('button', { name, exact: true })).toBeEnabled();
    }
    for (const label of ['Home', 'Pen up', 'Blade tap', 'Feed 50 mm', 'Eject', 'Test cut', 'Force test', 'Corner tour']) {
      await expect(jog.getByRole('button', { name: label, exact: true })).toBeEnabled();
    }
    // Move to coordinates takes "X,Y"; Go lights up once a target is typed.
    await expect(jog.getByLabel('Move to coordinates')).toBeEnabled();
    await expect(jog.getByRole('button', { name: 'Go', exact: true })).toBeDisabled();
    await jog.getByLabel('Move to coordinates').fill('25,10');
    await expect(jog.getByRole('button', { name: 'Go', exact: true })).toBeEnabled();
    await expect(jog.getByRole('group', { name: 'Jog step' }).getByRole('button', { name: '10mm' })).toHaveAttribute('aria-pressed', 'true');
    // The card sits between the connection card and the diagnostics card.
    const order = await dialog.locator('[data-plotter-pane="machine"]').evaluate((pane) => Array.from(pane.querySelectorAll('[data-plotter-card]')).map((el) => el.getAttribute('data-plotter-card')));
    expect(order).toEqual(['connect', 'jog', 'diagnostics']);
    // Jogging from the pad sends machine text over the (fake) port. The
    // connect's own probes (OH;) can still be on the wire when the card
    // appears: wait for the first, so the jog is the first thing after the
    // mark — the page size is asked twice on connect (backlog), and the
    // second one may land after the mark.
    await expect.poll(async () => (await stub(page)).written.includes('OH;'), { timeout: 8_000 }).toBe(true);
    const before = (await stub(page)).written.length;
    await jog.getByRole('button', { name: 'Move up', exact: true }).click();
    await expect.poll(async () => ((await stub(page)).written.length - before), { timeout: 5_000 }).toBeGreaterThan(0);
    expect((await stub(page)).written.slice(before)).toMatch(/^(?:OH;)*PU;PR0,\d+;/);
    await shot(page, dialog, 'machine-connected-jog');

    // Diagnostics are still collapsed until asked for.
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const body = dialog.locator('#plotter-diagnostics-body');
    await expect(body).toBeVisible();
    await expect(body.getByLabel('Raw command')).toBeVisible();
    await expect(body.getByRole('log', { name: 'Serial traffic' })).toBeVisible();
    for (const label of ['Self-test', 'Detect baud', 'Identify machine', 'Download report', 'Save machine', 'Update machine', 'Delete machine']) {
      await expect(body.getByRole('button', { name: label, exact: true })).toHaveCount(1);
    }
    await expect(body.getByText(/Job history \(\d+\)/)).toBeVisible();
    await expect(body.getByRole('toolbar', { name: 'Quick machine commands' })).toBeVisible();
    await shot(page, dialog, 'machine-diagnostics-open');
  });

  // Formerly two defects in the canvas-mode path (a job shipped without cut
  // paths), both reproduced on the real wire and since fixed in plotter.ts:
  // the canvas BACKGROUND rect flattened into a NaN polyline, and fabric's
  // space-separated matrix() rejected so every object's position was dropped.
  // Kept as the regression test for both — read against the 0.22 placement:
  // the job is translated onto the machine origin ("job at the blade"), so
  // what the wire must keep is the job's SIZE, not its page position.
  test('canvas-mode job keeps the object geometry and carries no non-finite coordinates (plotter.ts)', async ({ page }) => {
    await stubSerial(page);
    await setupSession(page); // the default 140 × 70 px rect → the canvas-SVG fallback cuts its outline
    const dialog = await openPlotter(page);
    await dialog.locator('[data-testid="plotter-start-cut"]').click();
    await expect.poll(async () => (await stub(page)).written, { timeout: 8_000 }).toMatch(/^OH;[\s\S]*PU/);
    const wire = (await stub(page)).written;
    expect(wire).not.toContain('NaN');
    // Every coordinate of the job in plotter units (40 per mm) — a PD statement may carry many pairs.
    const coords: Array<readonly [number, number]> = [];
    for (const raw of wire.split(';')) {
      const stmt = raw.trim();
      if (!/^P[UD]/.test(stmt)) continue;
      const nums = (stmt.replace(/^P[UD]/, '').match(/-?\d+/g) ?? []).map(Number);
      for (let i = 0; i + 1 < nums.length; i += 2) coords.push([nums[i], nums[i + 1]]);
    }
    expect(coords.length).toBeGreaterThan(3);
    const xs = coords.map(([x]) => x), ys = coords.map(([, y]) => y);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    // A 140 × 70 px rect at 3.78 px/mm ≈ 37 × 18.5 mm ≈ 1 480 × 740 units (±15 % for the drag).
    console.log(`    canvas-mode job on the wire: ${coords.length} points, ${w} × ${h} plotter units`);
    expect(w).toBeGreaterThan(1250);
    expect(w).toBeLessThan(1700);
    expect(h).toBeGreaterThan(620);
    expect(h).toBeLessThan(850);
    // Job at the blade: the job's corner nearest the origin IS the origin.
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-1);
    expect(Math.min(...xs)).toBeLessThanOrEqual(1);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(-1);
    expect(Math.min(...ys)).toBeLessThanOrEqual(1);
  });
  test('⑦ the cut line is a thin line at any preview scale; the sheet follows the light theme (no dark "frame")', async ({ page }) => {
    const errors = attachErrors(page);
    /** Draw one rect of the given on-canvas size, open the dialog, and
     *  rasterise the preview SVG: reports the cut line's on-screen thickness,
     *  its dash period, and the sheet's corner colour. */
    const measure = async (w: number, h: number) => {
      await setupSession(page, [[-w / 2, -h / 2, w, h]]);
      const dialog = await openPlotter(page);
      await dialog.locator('#plotter-tab-output').click(); // the classic preview lives on Job & output since 0.22
      const m = await dialog.locator('svg[aria-label="Cut preview"]').evaluate(async (node) => {
        const svg = node as unknown as SVGSVGElement;
        const clone = svg.cloneNode(true) as SVGSVGElement;
        clone.removeAttribute('class'); clone.removeAttribute('style');
        clone.setAttribute('width', String(svg.clientWidth)); clone.setAttribute('height', String(svg.clientHeight));
        const xml = new XMLSerializer().serializeToString(clone);
        const img = new Image();
        await new Promise<void>((ok, fail) => { img.onload = () => ok(); img.onerror = () => fail(new Error('svg raster failed')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml); });
        const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
        const g = cv.getContext('2d')!; g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, cv.width, cv.height).data;
        const px = (x: number, y: number) => { const i = (y * cv.width + x) * 4; return [d[i], d[i + 1], d[i + 2]] as const; };
        // Magenta ink = red high, green low.
        const ink = (x: number, y: number) => { const [r, gg, b] = px(x, y); return r > 200 && gg < 150 && b > 90; };
        let thickness = 0;
        for (let x = 2; x < cv.width - 2 && !thickness; x++) for (let y = 1; y < cv.height - 1; y++) {
          if (ink(x, y) && ink(x + 1, y)) { // a dash long enough to sample across
            let up = y, down = y;
            while (up > 0 && ink(x + 1, up - 1)) up--;
            while (down < cv.height - 1 && ink(x + 1, down + 1)) down++;
            thickness = down - up + 1;
            break;
          }
        }
        const inkPx = (() => { let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 150 && d[i + 2] > 90) n++; return n; })();
        // Sheet colours are theme tokens: read them from the LIVE element (a
        // separate SVG image document cannot resolve the page's CSS variables).
        const tiles = Array.from(svg.querySelectorAll('pattern rect')).map((r) => getComputedStyle(r).fill);
        const cut = svg.querySelector('polygon, polyline')!;
        return { width: cv.width, height: cv.height, thickness, inkPx, sheet: tiles, strokeWidth: getComputedStyle(cut).strokeWidth, vectorEffect: cut.getAttribute('vector-effect') };
      });
      await footer(dialog, 'Cancel').click();
      return m;
    };
    const big = await measure(900, 420);   // low zoom  (≈ 0.7 px per mm)
    const tiny = await measure(26, 26);    // high zoom (≈ 8 px per mm)
    console.log(`    cut line @low zoom: ${JSON.stringify(big)}\n    cut line @high zoom: ${JSON.stringify(tiny)}`);
    // Thin at BOTH extremes: the same non-scaling 1.2 px stroke (≤ 3 px with antialiasing).
    expect(big.vectorEffect).toBe('non-scaling-stroke');
    expect(tiny.vectorEffect).toBe('non-scaling-stroke');
    expect(big.thickness).toBeGreaterThan(0);
    expect(tiny.thickness).toBeGreaterThan(0);
    expect(big.thickness).toBeLessThanOrEqual(3);
    expect(tiny.thickness).toBeLessThanOrEqual(3);
    expect(Math.abs(big.thickness - tiny.thickness)).toBeLessThanOrEqual(1);
    // Ink was really on the raster at both scales (the thickness above is not vacuous).
    expect(big.inkPx).toBeGreaterThan(0);
    expect(tiny.inkPx).toBeGreaterThan(0);
    // The sheet (checkerboard) follows the light theme: pale panel tones, not
    // the former hard-coded near-black board that read as a thick black frame.
    for (const m of [big, tiny]) {
      expect(m.sheet.length).toBeGreaterThanOrEqual(2);
      for (const fill of m.sheet) {
        const rgb = fill.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
        expect(rgb[0], fill).toBeGreaterThan(200);
        expect(rgb[1], fill).toBeGreaterThan(200);
        expect(rgb[2], fill).toBeGreaterThan(200);
        expect(fill).not.toBe('rgb(27, 27, 34)');
      }
    }
    expectNoPlotterErrors(errors);
  });
});
