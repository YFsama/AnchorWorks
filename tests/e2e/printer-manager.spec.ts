import { test, expect, toolsToolbar, type Locator, type Page } from './fixtures';

// Printer manager + print-then-cut, end to end (2026-12, printer management
// wave). The libraries (printerProfiles, printJobs, printCutHandoff) and the
// dialogs' own logic are covered by vitest; this spec drives the workflow a
// shop actually runs, on the built app:
//
//   ① Production ▸ Printer manager… → a card is saved (name, a 15 mm hardware
//      margin, roll media with a 610 mm width) and shows up in the list;
//   ② the Print dialog follows the picked card: its page sizes join the
//      picker, the hardware-margin warning shows while the page margin is
//      inside the printer's unprintable band and clears when it is not;
//   ③ print then cut: a sticker (Make Sticker) prints with Graphtec marks,
//      the ARMS 50 mm rule is reported and fixed with one click, the job is
//      logged, and the toast's hand-off opens the plotter lined up on the
//      printed sheet's marks; the print queue lists the sheet as to-cut.
//
// Nothing reaches a printer: window.print is stubbed (the iframe path is
// exercised, the OS dialog never opens). Console policy: no page errors.

const errors: string[] = [];

function watchErrors(page: Page): void {
  page.on('pageerror', (e) => errors.push(`PAGEERROR ${String(e).slice(0, 300)}`));
}

async function stubPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { print: () => void };
    w.print = () => { /* the sheet is drawn, the OS dialog never opens */ };
  });
}

function outputToolbar(page: Page): Locator {
  return page.getByRole('toolbar', { name: 'Output actions' });
}

function printDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Print', exact: true });
}

function managerDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Printer manager', exact: true });
}

function plotterDialog(page: Page): Locator {
  return page.locator('[aria-labelledby="plotter-dialog-title"]');
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await expect(toolsToolbar(page)).toBeVisible();
}

async function openPrint(page: Page): Promise<Locator> {
  await outputToolbar(page).getByRole('button', { name: 'Print…', exact: true }).click();
  const dialog = printDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  return dialog;
}

function managerAction(dialog: Locator, name: string): Locator {
  return dialog.locator('[data-printer-manager-action]').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) });
}

/** Drag-draw a single rectangle (drawing.spec.ts's canonical sequence). */
async function drawOneRect(page: Page): Promise<void> {
  await page.keyboard.press('r');
  await expect(toolsToolbar(page).locator('button[aria-label^="Rectangle"]')).toHaveAttribute('aria-pressed', 'true');
  const box = (await page.locator('#main-canvas').boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 350, box.y + 325);
  await page.mouse.move(box.x + 500, box.y + 450);
  await page.mouse.up();
}

/** Make Sticker on the fresh rectangle: the die-cut contour becomes the
 *  document's one cut path (StatusBar chip appears). */
async function makeSticker(page: Page): Promise<void> {
  await page.keyboard.press('v');
  await page.keyboard.press('Control+Alt+k');
  const dialog = page.getByRole('dialog', { name: 'Make Sticker', exact: true });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: /^1 cut paths/ })).toBeVisible();
}

// Intent: the manager opens from the command palette, a card is saved with
// the fields a shop knows about its printer, and the card list shows it.
// Anchors: palette option by text, dialog by name, "Add printer" button,
// fields by aria-label, Media group buttons by name, footer actions, the
// Production menu's entry by aria-label.
test('① Printer manager: a printer card is added and saved', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-list [role="option"]').filter({ hasText: 'Printer manager' }).first().click();
  const manager = managerDialog(page);
  await expect(manager).toBeVisible({ timeout: 10_000 });
  await expect(manager).toContainText('No printers saved yet.');

  await manager.getByRole('button', { name: 'Add printer' }).click();
  await expect(manager).toContainText('New printer — not saved yet.');
  // Saving without a name is refused: nothing is stored.
  await managerAction(manager, 'Save').click();
  await expect(manager).toContainText('New printer — not saved yet.');

  await manager.getByRole('textbox', { name: 'Printer name' }).fill('Roland BN-20');
  await manager.getByRole('spinbutton', { name: 'Left margin (mm)' }).fill('15');
  await manager.getByRole('group', { name: 'Media', exact: true }).getByRole('button', { name: 'Roll' }).click();
  // Roll media offers the common widths; 610 mm becomes one of the card's page sizes.
  await manager.getByRole('group', { name: 'Common roll widths' }).getByRole('button', { name: '610', exact: true }).click();
  await expect(manager.locator('[data-paper-size]')).toContainText('610 mm roll');

  await managerAction(manager, 'Save').click();
  const card = manager.locator('[data-printer-card]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Roland BN-20');
  await expect(card).toHaveAttribute('aria-current', 'true');
  await expect(managerAction(manager, 'Save')).toBeDisabled();

  // Also an entry in the Production menu (next to Print Prep and Epson
  // maintenance) and the top bar's More… dropdown, opening the same dialog.
  await managerAction(manager, 'Close').click();
  await expect(manager).toBeHidden();
  await page.getByRole('menuitem', { name: 'Production', exact: true }).first().hover();
  await page.waitForTimeout(350); // dropdown open animation (card-behavior.spec)
  await page.locator('button[role="menuitem"][aria-label="Printer manager…"]:visible').click({ timeout: 5_000 });
  await expect(manager).toBeVisible();
  await expect(manager.locator('[data-printer-card]')).toContainText('Roland BN-20');
  await managerAction(manager, 'Close').click();
});

// Intent: a saved card drives the Print dialog. Picking it adds its page
// sizes to the picker and shows the hardware-margin warning while the page
// margin leaves marks inside the printer's unprintable band; widening the
// margin clears it. The summary names the printer.
// Anchors: Printer combobox by name, Page size listbox options + the custom
// row's data attribute, margin spinbutton, the warning's data attribute.
test('② the Print dialog follows the saved printer: page sizes and the hardware-margin warning', async ({ page }) => {
  await boot(page);
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-list [role="option"]').filter({ hasText: 'Printer manager' }).first().click();
  const manager = managerDialog(page);
  await expect(manager).toBeVisible({ timeout: 10_000 });
  await manager.getByRole('button', { name: 'Add printer' }).click();
  await manager.getByRole('textbox', { name: 'Printer name' }).fill('Roland BN-20');
  await manager.getByRole('group', { name: 'Margin presets' }).getByRole('button', { name: 'Inkjet 5 mm' }).click();
  await manager.getByRole('spinbutton', { name: 'Left margin (mm)' }).fill('15');
  await manager.getByRole('group', { name: 'Media', exact: true }).getByRole('button', { name: 'Roll' }).click();
  await manager.getByRole('group', { name: 'Common roll widths' }).getByRole('button', { name: '610', exact: true }).click();
  await managerAction(manager, 'Save').click();
  await managerAction(manager, 'Close').click();

  const dialog = await openPrint(page);
  const printer = dialog.getByRole('combobox', { name: 'Printer', exact: true });
  await expect(printer.locator('option')).toHaveText(['System print dialog', 'Roland BN-20']);
  await printer.selectOption({ label: 'Roland BN-20' });

  const sizes = dialog.getByRole('listbox', { name: 'Page size' });
  await expect(sizes.getByRole('option')).toHaveCount(5);
  await expect(sizes.locator('[data-page-size-custom]')).toHaveText(/610 mm roll/);

  // The default 10 mm margin is inside the printer's 15 mm unprintable band.
  const warning = dialog.locator('[data-print-hardware-warning]');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('15 mm');
  await expect(dialog.getByRole('img', { name: 'Print preview' }).locator('[data-print-preview-unprintable]')).toHaveCount(1);

  const margin = dialog.getByRole('spinbutton', { name: 'Margin (mm)' });
  await margin.fill('20');
  await expect(warning).toBeHidden();

  await expect(dialog.locator('[title="Final print summary before PDF or Print"]')).toContainText('Roland BN-20');
  // Settings persist with the dialog: reopen on the same printer.
  await dialog.getByRole('toolbar', { name: 'Print output actions' }).getByRole('button', { name: 'Cancel' }).click();
  const again = await openPrint(page);
  await expect(again.getByRole('combobox', { name: 'Printer', exact: true }).locator('option:checked')).toHaveText('Roland BN-20');
  await expect(again.getByRole('spinbutton', { name: 'Margin (mm)' })).toHaveValue('20');
});

// Intent: the print-then-cut workflow. With a cut path on the canvas the
// Print then cut switch turns the Graphtec marks on, queues the path with
// the sheet and reports the ARMS edge rule; one click widens the mark margin
// to the 50 mm Graphtec asks for. Print logs the job and the toast hands the
// sheet to the plotter, which lines up on its marks; the manager's queue
// lists it as waiting for the cut.
// Anchors: 'Print then cut' checkbox, data attributes on the block and the
// problem row, 'Set 50 mm mark margin' button, the summary line, the toast's
// action button, the plotter dialog's data-print-sheet card, the queue tab.
test('③ print then cut: marks on, ARMS rule fixed, the printed sheet is handed to the plotter', async ({ page }) => {
  errors.length = 0;
  watchErrors(page);
  await stubPrint(page);
  await boot(page);
  await drawOneRect(page);
  await makeSticker(page);

  const dialog = await openPrint(page);
  const block = dialog.locator('[data-print-then-cut]');
  await expect(block).toHaveAttribute('data-print-then-cut', 'off');
  await dialog.getByRole('checkbox', { name: 'Print then cut', exact: true }).check();
  await expect(block).toHaveAttribute('data-print-then-cut', 'on');
  // The marks it switched on live in the (collapsed) Print Prep section.
  // (its accessible name gains an “on” suffix while the section is closed)
  const prepToggle = dialog.locator('button[aria-controls="print-prep-body"]');
  if ((await prepToggle.getAttribute('aria-expanded')) !== 'true') await prepToggle.click();
  await expect(dialog.getByRole('checkbox', { name: 'Registration marks' })).toBeChecked();
  await expect(block).toContainText('1 cut paths queued with this sheet');
  const summary = dialog.locator('[title="Final print summary before PDF or Print"]');
  await expect(summary).toContainText('Print then cut');

  // A4's default mark margin is inside the 50 mm Graphtec ARMS needs.
  const problem = dialog.locator('[data-arms-problem="ARMS marks are too close to the sheet edge"]');
  await expect(problem).toBeVisible();
  await dialog.getByRole('button', { name: 'Set 50 mm mark margin' }).click();
  await expect(problem).toBeHidden();
  await expect(dialog.locator('[data-arms-problem]')).toHaveCount(0);

  await dialog.getByRole('toolbar', { name: 'Print output actions' }).getByRole('button', { name: 'Print', exact: true }).click();
  await expect(dialog).toBeHidden();
  const toast = page.getByRole('status').filter({ hasText: 'Print job submitted' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Send to plotter' }).click();

  const plotter = plotterDialog(page);
  await expect(plotter).toBeVisible({ timeout: 10_000 });
  // 0.22: the dialog lands on the Cutting tab, and a handed-over sheet pins
  // page placement there — its paths cut where they were printed, never at
  // the blade. The sheet's own card is on Job & output.
  await expect(plotter.locator('[data-testid="plotter-placement"]')).toHaveAttribute('data-placement-mode', 'page');
  await plotter.locator('#plotter-tab-output').click();
  const sheet = plotter.locator('[data-print-sheet="loaded"]');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Cutting the printed sheet');
  await expect(sheet).toContainText('1 paths lined up on a 210 × 297 mm mark rectangle');
  await expect(sheet).toContainText('ARMS 4-mark');
  await page.keyboard.press('Escape');
  await expect(plotter).toBeHidden();

  // The queue: one job, still waiting for the cut (the hand-off loaded it,
  // nothing was sent to a cutter).
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-list [role="option"]').filter({ hasText: 'Printer manager' }).first().click();
  const manager = managerDialog(page);
  await expect(manager).toBeVisible({ timeout: 10_000 });
  await manager.getByRole('tab', { name: /Print queue/ }).click();
  const job = manager.locator('[data-print-job]');
  await expect(job).toHaveCount(1);
  await expect(job).toHaveAttribute('data-cut', 'pending');
  await expect(job).toContainText('To cut');
  await expect(job.getByRole('button', { name: 'Send to plotter' })).toBeVisible();
  await expect(job.getByRole('button', { name: 'Skip cut' })).toBeVisible();

  expect(errors, errors.join('\n')).toEqual([]);
});
