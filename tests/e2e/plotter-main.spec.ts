import { test, expect, type Locator, type Page } from './fixtures';
import * as fs from 'node:fs';

// The cutter main line (2026-12, 0.22): connect → see where it cuts → start.
// Walked end to end on the running app with the built-in virtual plotter —
// a cutter that answers like a real one and never reaches a serial port:
//
//   ① the dialog lands on Cutting: machine bar "Not connected", the placement
//      picture in "job at the blade" mode saying what to do on the panel
//   ② Connect cutter from the bar, with the virtual plotter picked, opens the
//      rehearsal: the bar turns green ("Rehearsal mode") because the machine
//      ANSWERED — the one case where green is earned without the nudge
//   ③ copies and the start point redraw the picture the way the output will
//      be cut; a material width too small for the job is flagged
//   ④ Start cut sends the job; the virtual plotter runs it; the card ends in
//      "Cut complete — the machine reports idle" and offers Cut again
//   ⑤ Show on canvas outlives the dialog; the canvas badge takes it off
//
// Console policy: page errors must be zero; console errors must contain
// nothing from the plotter files.

const SHOTS = 'C:/tmp/aw_qa/plotter-main';
const CUT_OVERLAY = '#main-canvas canvas[data-cut-preview]';

function attachErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR ${String(e).slice(0, 300)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  return errors;
}

function expectNoPlotterErrors(errors: string[]): void {
  const pageErrors = errors.filter((e) => e.startsWith('PAGEERROR'));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  const mine = errors.filter((e) => /PlotterDialog|PlotterConsole|PlotterHomePane|PlotterPlacement|PlotterLinkStrip|CutPathLayer|plotterLink|plotterConnect/i.test(e));
  expect(mine, mine.join('\n')).toEqual([]);
}

/** navigator.serial without an authorized port and with a chooser the test never raises:
 *  the virtual plotter needs neither. */
async function stubSerialNone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: async () => [],
        requestPort: () => Promise.reject(new DOMException(
          "Failed to execute 'requestPort' on 'Serial': No port selected by the user.", 'NotFoundError')),
      },
    });
  });
}

async function setupSession(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('menubar').waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('#main-canvas').waitFor({ state: 'attached', timeout: 20_000 });
  await page.waitForTimeout(600);
  const { width: vw, height: vh } = page.viewportSize()!;
  // One 160 × 90 px rect around the viewport centre (≈ 42 × 24 mm).
  await page.click('button[data-tool="rect"]');
  await page.mouse.move(vw / 2 - 80, vh / 2 - 45);
  await page.mouse.down();
  await page.mouse.move(vw / 2 + 80, vh / 2 + 45, { steps: 6 });
  await page.mouse.up();
  await page.click('button[data-tool="select"]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await expect(page.getByText(/Objects\s+1\b/).first()).toBeVisible({ timeout: 10_000 });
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

const bar = (dialog: Locator) => dialog.locator('[data-testid="plotter-link-strip"]');
const placement = (dialog: Locator) => dialog.locator('[data-testid="plotter-placement"]');
const jobCard = (dialog: Locator) => dialog.locator('[role="status"][data-plotter-job]');
const selectedTabId = (dialog: Locator) => dialog.locator('[role="tablist"][aria-label="Plotter sections"] [aria-selected="true"]').getAttribute('id');

async function shot(page: Page, dialog: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true });
  await dialog.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function pickVirtualPlotter(dialog: Locator): Promise<void> {
  await dialog.locator('#plotter-tab-machine').click();
  const select = dialog.locator('[data-testid="plotter-port-select"]');
  await expect(select).toBeVisible();
  await expect(select.locator('option').first()).toHaveText('Virtual plotter (rehearsal mode)');
  await select.selectOption({ label: 'Virtual plotter (rehearsal mode)' });
  await expect(select).toHaveValue(/virtual:/);
  await dialog.locator('#plotter-tab-home').click();
  await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
}

async function setNumber(page: Page, input: Locator, value: string): Promise<void> {
  await input.fill(value);
  await input.dispatchEvent('input');
  await page.waitForTimeout(150);
}

test.describe('the cutter main line (virtual plotter)', () => {
  test('① lands on Cutting: the bar says Not connected, the picture says where it will start and what to press', async ({ page }) => {
    const errors = attachErrors(page);
    await stubSerialNone(page);
    await setupSession(page);
    const dialog = await openPlotter(page);

    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'idle');
    await expect(bar(dialog).locator('[role="status"]')).toContainText('Not connected');
    await expect(bar(dialog).locator('[data-testid="plotter-connect"]')).toContainText('Connect cutter');
    // The picture: the job at the blade (default), the start point on the job's corner, the instruction underneath.
    await expect(placement(dialog)).toHaveAttribute('data-placement-mode', 'job');
    expect(await placement(dialog).getAttribute('data-placement-outside')).toBeNull();
    await expect(dialog.locator('[data-testid="plotter-placement-hint"]')).toContainText('press Origin / Set on the machine’s panel');
    await expect(dialog.locator('[data-testid="plotter-placement-note"]')).toContainText('bottom-left corner starts here');
    await expect(dialog.locator('[data-testid="plotter-home-placement-job"]')).toHaveAttribute('aria-checked', 'true');
    // The instruction under the picture is wholly on screen and clear of the buttons below it, at the suite's window and at the minimum one. (It used to overflow the picture box and slide under the buttons — the one sentence that says what to do was covered.)
    const hintIsClear = () => dialog.evaluate((d) => {
      const hint = d.querySelector('[data-testid="plotter-placement-hint"]')!.getBoundingClientRect();
      const scroller = d.querySelector('[data-testid="plotter-start-cut"]')!.closest('.shrink-0')!.previousElementSibling!.getBoundingClientRect();
      const buttons = d.querySelector('[data-testid="plotter-home-test-cut"]')!.parentElement!.getBoundingClientRect();
      return hint.height > 0 && hint.top >= scroller.top && hint.bottom <= scroller.bottom && hint.bottom <= buttons.top;
    });
    expect(await hintIsClear(), 'hint clear at 1280×720').toBe(true);
    await page.setViewportSize({ width: 960, height: 600 });
    await page.waitForTimeout(250);
    expect(await hintIsClear(), 'hint clear at 960×600').toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(250);
    // Start is the primary action; the everyday settings are on the same screen.
    await expect(dialog.locator('[data-testid="plotter-start-cut"]')).toBeEnabled();
    for (const id of ['plotter-home-material', 'plotter-home-speed', 'plotter-home-force', 'plotter-home-copies', 'plotter-home-material-width', 'plotter-home-material-length', 'plotter-home-mirror', 'plotter-home-show-on-canvas']) {
      await expect(dialog.locator(`[data-testid="${id}"]`)).toBeVisible();
    }
    await shot(page, dialog, 'home-idle');
    expectNoPlotterErrors(errors);
  });

  test('②③④⑤ connect from the bar → copies / start point / material width → Start cut runs on the virtual plotter → Cut again → the canvas overlay outlives the dialog', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = attachErrors(page);
    await stubSerialNone(page);
    await setupSession(page);
    const dialog = await openPlotter(page);

    // ② The virtual plotter is the chosen "port"; Connect cutter on the bar opens it.
    await pickVirtualPlotter(dialog);
    expect(await bar(dialog).getAttribute('data-plotter-link-phase')).toBe('idle'); // picking is not connecting
    await bar(dialog).locator('[data-testid="plotter-connect"]').click();
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'verified', { timeout: 10_000 });
    await expect(bar(dialog)).toContainText('Rehearsal mode');
    await expect(bar(dialog)).toContainText('nothing is sent to a real device');
    await expect(bar(dialog).locator('[data-testid="plotter-disconnect"]')).toBeVisible();
    // Still on the Cutting tab: connecting never pulls the operator off the main line.
    await expect(selectedTabId(dialog)).resolves.toBe('plotter-tab-home');
    await shot(page, dialog, 'home-rehearsal');

    // ③ Copies: two faint outlines to the right, the size line says "3 ×".
    const copies = dialog.locator('[data-testid="plotter-home-copies"]');
    await setNumber(page, copies, '3');
    await expect(placement(dialog).locator('polyline[stroke-dasharray="3 3"]')).toHaveCount(2);
    await expect(placement(dialog).locator('[data-testid="plotter-placement-size"]')).toContainText('3 ×');
    // Rows: two rows of three — five faint copies in the picture and the size line says 3 × 2; back to one row.
    await setNumber(page, dialog.locator('[data-testid="plotter-home-rows"]'), '2');
    await expect(placement(dialog).locator('polyline[stroke-dasharray="3 3"]')).toHaveCount(5);
    await expect(placement(dialog).locator('[data-testid="plotter-placement-size"]')).toContainText('3 × 2');
    await shot(page, dialog, 'home-rows');
    await setNumber(page, dialog.locator('[data-testid="plotter-home-rows"]'), '1');
    await expect(placement(dialog).locator('polyline[stroke-dasharray="3 3"]')).toHaveCount(2);
    // Start point: at its page position — the note changes, the panel instruction goes.
    await dialog.locator('[data-testid="plotter-home-placement-page"]').click();
    await expect(placement(dialog)).toHaveAttribute('data-placement-mode', 'page');
    await expect(dialog.locator('[data-testid="plotter-placement-hint"]')).toHaveCount(0);
    await expect(dialog.locator('[data-testid="plotter-placement-note"]')).toContainText('page’s bottom-left corner is here');
    await dialog.locator('[data-testid="plotter-home-placement-job"]').click();
    await expect(placement(dialog)).toHaveAttribute('data-placement-mode', 'job');
    // Material width narrower than the job: flagged before anything is sent, in words.
    expect(await placement(dialog).getAttribute('data-placement-outside')).toBeNull();
    await setNumber(page, dialog.locator('[data-testid="plotter-home-material-width"]'), '10');
    await expect(placement(dialog).locator('[data-testid="plotter-placement-size"]')).toHaveCount(1); // still drawn
    expect(Number(await placement(dialog).getAttribute('data-placement-outside'))).toBeGreaterThanOrEqual(1);
    await expect(dialog.locator('[data-testid="plotter-placement-note"]')).toContainText('outside the material');
    await setNumber(page, dialog.locator('[data-testid="plotter-home-material-width"]'), '600');
    expect(await placement(dialog).getAttribute('data-placement-outside')).toBeNull();
    await setNumber(page, copies, '1');

    // ④ Start cut: the job goes out, the virtual plotter runs it, the card ends by the machine's own report.
    await dialog.locator('[data-testid="plotter-start-cut"]').click();
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', /sending|sent|busy/, { timeout: 10_000 });
    await expect(jobCard(dialog)).toContainText(/Sending to the cutter…|Cutting…|Virtual plotter running|Cut complete/);
    await shot(page, dialog, 'home-cutting');
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', 'done', { timeout: 60_000 });
    await expect(jobCard(dialog)).toContainText('Cut complete — the machine reports idle');
    // The one-click re-cut is right there — same bytes, same settings.
    await expect(dialog.locator('[data-testid="plotter-job-again"]')).toBeVisible();
    await shot(page, dialog, 'home-done');
    await dialog.locator('[data-testid="plotter-job-again"]').click();
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', /sending|sent|busy|done/, { timeout: 10_000 });
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', 'done', { timeout: 60_000 });

    // ⑤ Show on canvas: on, close the dialog — the overlay is still there behind the design, with its own off switch.
    await dialog.locator('[data-testid="plotter-home-show-on-canvas"]').click();
    await expect(dialog.locator('[data-testid="plotter-home-show-on-canvas"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(CUT_OVERLAY)).toHaveAttribute('data-cut-preview', /.*/, { timeout: 5_000 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(dialog).toBeHidden();
    const overlay = page.locator(CUT_OVERLAY);
    await expect(overlay).toBeAttached();
    expect(Number(await overlay.getAttribute('data-cut-preview'))).toBe(1); // the rect's outline: one path
    const badge = page.locator('[data-testid="cut-preview-badge"]');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('from the start point ⊕');
    await page.screenshot({ path: `${SHOTS}/canvas-overlay-after-close.png` });
    await page.locator('[data-testid="cut-preview-hide"]').click();
    await expect(page.locator(CUT_OVERLAY)).toHaveCount(0);
    await expect(badge).toHaveCount(0);
    // Reopening agrees: the switch is off and the overlay is not put back.
    const again = await openPlotter(page);
    await expect(again.locator('[data-testid="plotter-home-show-on-canvas"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator(CUT_OVERLAY)).toHaveCount(0);
    expectNoPlotterErrors(errors);
  });

  test('⑥ the DM-PL command type: the notice says it is unverified, and the virtual plotter cuts the DM/PL job', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = attachErrors(page);
    await stubSerialNone(page);
    await setupSession(page);
    const dialog = await openPlotter(page);
    await pickVirtualPlotter(dialog);

    // Machine & debug → command type → DM-PL. The notice is the honesty rule made visible.
    await dialog.locator('#plotter-tab-machine').click();
    const dialect = dialog.locator('div[aria-label="Cutter dialect"]');
    await expect(dialect.locator('button')).toHaveCount(4);
    await expect(dialog.locator('[data-testid="plotter-dmpl-notice"]')).toHaveCount(0);
    await dialect.locator('button[data-value="dmpl"]').click();
    await expect(dialect.locator('button[data-value="dmpl"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.locator('[data-testid="plotter-dmpl-notice"]')).toContainText('has not run on a real board yet');
    await shot(page, dialog, 'machine-dmpl');

    // Connect (the nudge goes out in DM/PL), then the job — the virtual plotter reads it with the same lexer.
    await dialog.locator('#plotter-tab-home').click();
    await bar(dialog).locator('[data-testid="plotter-connect"]').click();
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'verified', { timeout: 10_000 });
    await dialog.locator('[data-testid="plotter-start-cut"]').click();
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', /sending|sent|busy/, { timeout: 10_000 });
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', 'done', { timeout: 60_000 });
    await expect(jobCard(dialog)).toContainText('Cut complete');
    await shot(page, dialog, 'home-dmpl-done');
    expectNoPlotterErrors(errors);
  });

  test('⑦ cut records keep the job with its bytes and cut it again from the list; Fill the material; the page edges', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = attachErrors(page);
    await stubSerialNone(page);
    await setupSession(page);
    const dialog = await openPlotter(page);
    await pickVirtualPlotter(dialog);

    // Fill the material: the note names the array the generator would lay
    // out, and the button applies exactly that.
    await setNumber(page, dialog.locator('[data-testid="plotter-home-material-width"]'), '600');
    await setNumber(page, dialog.locator('[data-testid="plotter-home-material-length"]'), '1000');
    const note = dialog.locator('[data-testid="plotter-home-fill-note"]');
    await expect(note).toContainText('pieces on 600 × 1000 mm');
    const named = /(\d+) across × (\d+) rows = (\d+) pieces/.exec((await note.textContent())!)!;
    await dialog.locator('[data-testid="plotter-home-fill"]').click();
    await expect(dialog.locator('[data-testid="plotter-home-copies"]')).toHaveValue(named[1]);
    await expect(dialog.locator('[data-testid="plotter-home-rows"]')).toHaveValue(named[2]);
    await expect(dialog.locator('[data-testid="plotter-placement-size"]')).toContainText(`${named[1]} × ${named[2]}`);
    await shot(page, dialog, 'home-filled');
    // Back to one piece — the rehearsal does not need the array.
    await setNumber(page, dialog.locator('[data-testid="plotter-home-copies"]'), '1');
    await setNumber(page, dialog.locator('[data-testid="plotter-home-rows"]'), '1');

    // Page placement: how far the design sits from the page's right and
    // bottom edges; the job placement has no page to measure from.
    await dialog.locator('[data-testid="plotter-home-placement-page"]').click();
    const edges = dialog.locator('[data-testid="plotter-placement-edges"]');
    await expect(edges).toContainText(/^Right edge \d+ mm · Bottom edge \d+ mm$/);
    await dialog.locator('[data-testid="plotter-home-placement-job"]').click();
    await expect(edges).toHaveCount(0);

    // The job, then its record: kept with the bytes, listed with what it is.
    await bar(dialog).locator('[data-testid="plotter-connect"]').click();
    await expect(bar(dialog)).toHaveAttribute('data-plotter-link-phase', 'verified', { timeout: 10_000 });
    const toggle = dialog.locator('[data-testid="plotter-records-toggle"]');
    await expect(toggle).toContainText('Cut records (0)');
    await dialog.locator('[data-testid="plotter-start-cut"]').click();
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', 'done', { timeout: 60_000 });
    await expect(toggle).toContainText('Cut records (1)');
    await toggle.click();
    const records = dialog.locator('[data-testid="plotter-record"]');
    await expect(records).toHaveCount(1);
    await expect(records.first()).toHaveAttribute('data-result', 'ok');
    await expect(records.first()).toContainText('Untitled');
    await expect(records.first()).toContainText('1 × 1');
    await shot(page, dialog, 'home-records');

    // Cut again from the list — the same bytes, and a second record.
    await dialog.locator('[data-testid="plotter-record-again"]').click();
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', /sending|sent|busy|done/, { timeout: 10_000 });
    await expect(jobCard(dialog)).toHaveAttribute('data-plotter-job', 'done', { timeout: 60_000 });
    await expect(records).toHaveCount(2);

    // Delete one, clear the rest.
    await dialog.locator('[data-testid="plotter-record-delete"]').first().click();
    await expect(records).toHaveCount(1);
    await dialog.locator('[data-testid="plotter-records-clear"]').click();
    await expect(dialog.locator('[data-testid="plotter-records-empty"]')).toContainText('No cut records yet');
    await expect(toggle).toContainText('Cut records (0)');
    expectNoPlotterErrors(errors);
  });
});
