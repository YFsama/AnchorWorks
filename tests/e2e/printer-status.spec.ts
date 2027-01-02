import { test, expect, toolsToolbar, type Locator, type Page } from './fixtures';

// Printer status tool, end to end (2026-12, printer status wave). The
// libraries (printerSimulator, printerStatus, printerErrors, printDebug) are
// covered by vitest; this spec drives the operator's path on the built app,
// against the built-in virtual printer — nothing reaches a real queue and
// no test-page button is ever clicked (window.print is stubbed anyway):
//
//   ① Production ▸ Printer status… opens the tool; the virtual printer is the
//      first queue; a refresh reads the ST2 block → health banner, four ink
//      rows, model / serial / firmware from the status block.
//   ② switching the scenario re-diagnoses: ink low → warning with the low
//      tanks; waste ink pad overflow → error, tab badge, the issue card lists
//      step-by-step fixes and jumps to the reset tools.
//   ③ the error-code lookup works without a printer answering: 0x97, E-01
//      and a light description resolve to their knowledge-base entries.
//   ④ the reset flow is double-confirmed and Cancel backs out untouched;
//      reading the waste counters is the safe action and shows the readings.
//   ⑤ the Print debug tab: environment rows, five test-page buttons, a
//      self-test that passes on the virtual printer, the raw console.
//   ⑥ the status-bar chip follows the shared snapshot: health dot, ink bars,
//      alert count, and its popover opens the full tool.
//   ⑦ several printers: the chip and the dialog's strip list every queue; a
//      click moves the focus (here and in the dialog), each queue keeps its
//      own scenario and reading.
//   ⑧ the virtual laser (a Konica Minolta bizhub): toner and tray cards
//      instead of ink, a trouble code on the panel diagnosed and looked up.
//
// Console policy: no page errors.

const errors: string[] = [];

function watchErrors(page: Page): Promise<void> {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(`PAGEERROR ${String(e).slice(0, 300)}`));
  return page.addInitScript(() => {
    const w = window as unknown as { print: () => void };
    w.print = () => { /* a stray test-page click draws the sheet, the OS dialog never opens */ };
  });
}

function statusDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Printer status', exact: true });
}

async function boot(page: Page): Promise<void> {
  await page.goto('/');
  await expect(toolsToolbar(page)).toBeVisible();
}

/** Production ▸ Printer status… (the top-bar menu next to Printer manager…). */
async function openViaMenu(page: Page): Promise<Locator> {
  await page.getByRole('menuitem', { name: 'Production', exact: true }).first().hover();
  await page.waitForTimeout(350); // dropdown open animation (printer-manager.spec)
  await page.locator('button[role="menuitem"][aria-label="Printer status…"]:visible').click({ timeout: 5_000 });
  const dialog = statusDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  return dialog;
}

function pane(dialog: Locator, id: 'status' | 'errors' | 'tools' | 'debug'): Locator {
  return dialog.locator(`[data-printer-pane="${id}"]`);
}

async function pickScenario(dialog: Locator, label: string): Promise<void> {
  await dialog.locator('[data-printer-scenario]').selectOption({ label });
}

test('① Printer status opens from the Production menu and reads the virtual printer', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);

  // The virtual printer is the first queue, selected by default, with its scenario picker.
  const picker = dialog.locator('[data-printer-picker]');
  await expect(picker.locator('option').first()).toHaveText('Virtual printer (demo)');
  await expect(picker).toHaveValue(/virtual:/);
  await expect(dialog.locator('[data-printer-scenario]')).toBeVisible();
  await expect(dialog.locator('[data-printer-scenario] option').first()).toHaveText('Healthy');

  // The first poll runs on open; a manual Refresh re-reads the same block.
  const health = dialog.locator('[data-printer-health]');
  await expect(health).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });
  await dialog.locator('[data-printer-refresh]').click();
  await expect(health).toHaveAttribute('data-printer-health', 'ok');
  await expect(health).toContainText('Idle (ready)');
  await expect(health).toContainText('Updated');

  // Four tanks with their levels and colours.
  const inks = pane(dialog, 'status').locator('[data-ink]');
  await expect(inks).toHaveCount(4);
  await expect(pane(dialog, 'status').locator('[data-ink="Black"]')).toHaveAttribute('data-ink-level', '78');
  await expect(pane(dialog, 'status').locator('[data-ink="Yellow"]')).toHaveAttribute('data-ink-level', '90');
  await expect(pane(dialog, 'status')).toContainText('Ink levels');

  // Identity comes from the status block, not from a dialog field.
  await expect(pane(dialog, 'status')).toContainText('ET-2800');
  await expect(pane(dialog, 'status')).toContainText('V5TN072411');
  await expect(pane(dialog, 'status')).toContainText('AW23K5');

  // Tabs: roving tabindex, one pane at a time, arrows switch sections.
  const tabs = dialog.getByRole('tablist', { name: 'Printer status sections' });
  await expect(tabs.getByRole('tab')).toHaveCount(4);
  await expect(tabs.getByRole('tab', { name: 'Status', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(pane(dialog, 'errors')).toHaveCount(0);
  await tabs.getByRole('tab', { name: 'Status', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Errors & fixes', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(pane(dialog, 'errors')).toBeVisible();
  await expect(pane(dialog, 'status')).toHaveCount(0);
  await expect(pane(dialog, 'errors')).toContainText('Nothing to fix');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(errors).toEqual([]);
});

test('② scenarios re-diagnose live: ink low warns, a waste ink pad overflow errors and points at the reset tools', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });

  // Ink low: Black 14 % / Cyan 9 % are flagged, the verdict drops to a warning.
  await pickScenario(dialog, 'Ink low');
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'warn', { timeout: 10_000 });
  const status = pane(dialog, 'status');
  await expect(status.locator('[data-issue-id="epson-st2.ink-low"]')).toBeVisible();
  await expect(status.locator('[data-issue-id="epson-st2.ink-low"]')).toContainText('Ink low');
  await expect(status.locator('[data-ink="Black"]')).toHaveAttribute('data-ink-level', '14');

  // Waste ink pad overflow: an ST2 error, the badge counts it, the card carries the fixes.
  await pickScenario(dialog, 'Waste ink pad overflow');
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'error', { timeout: 10_000 });
  const card = status.locator('[data-issue-id="epson-st2.waste-overflow"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-issue-severity', 'error');
  // Four errors in this scenario: the pad, the full maintenance box, and the
  // spooler's error / needs-attention flags — the badge counts them all.
  await expect(dialog.getByRole('tab', { name: /Errors & fixes/ })).toContainText('4');

  // "All issues and fixes →" lands on the errors tab with the full card.
  await status.getByRole('button', { name: /All issues and fixes/ }).click();
  const errorsPane = pane(dialog, 'errors');
  await expect(errorsPane).toBeVisible();
  const full = errorsPane.locator('[data-issue-id="epson-st2.waste-overflow"]');
  await expect(full).toBeVisible();
  await expect(full.locator('ol li').first()).toBeVisible();
  // The recommended handling ends in the built-in reset tools.
  await expect(full.locator('[data-printer-tool="read-waste"]')).toBeVisible();
  await expect(full.locator('[data-printer-tool="temp-reset"]')).toBeVisible();
  await expect(full.locator('[data-printer-tool="factory-reset"]')).toBeVisible();

  // A tool button on the card jumps straight to the reset tools pane.
  await full.locator('[data-printer-tool="temp-reset"]').click();
  const alert = page.getByRole('alertdialog');
  await expect(alert).toBeVisible({ timeout: 5_000 });
  await expect(alert).toContainText('Temporary reset');
  await alert.getByRole('toolbar', { name: 'Confirm actions' }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(alert).toBeHidden();

  // Back to healthy: the live diagnosis clears with the scenario, and the
  // status banner (behind the errors pane) agrees.
  await pickScenario(dialog, 'Healthy');
  await expect(pane(dialog, 'errors').locator('[data-issue-id]')).toHaveCount(0, { timeout: 10_000 });
  await expect(pane(dialog, 'errors')).toContainText('Nothing to fix');
  await dialog.getByRole('tab', { name: 'Status', exact: true }).click();
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok');
  expect(errors).toEqual([]);
});

test('③ the error-code lookup resolves panel codes, hex codes and light patterns without a printer', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);
  await dialog.getByRole('tab', { name: 'Errors & fixes', exact: true }).click();
  const lookup = dialog.locator('[data-printer-lookup]');
  await expect(lookup).toBeVisible();

  await lookup.fill('0x97');
  const hex = dialog.locator('[data-entry-id="epson-panel.0x97"]');
  await expect(hex).toBeVisible();
  await expect(hex).toContainText('Printer error 0x97 (hardware fault)');
  await expect(hex).toContainText('Epson panel code');
  await expect(hex.locator('ol li').first()).toBeVisible();

  // However the panel shows it: "error 0xEA", "E-01", a six-digit code.
  await lookup.fill('error 0xEA');
  await expect(dialog.locator('[data-entry-id="epson-panel.0xEA"]')).toBeVisible();
  await lookup.fill('E-01');
  await expect(dialog.locator('[data-entry-id="epson-panel.E-01"]')).toContainText('Printer error (E-01)');
  await lookup.fill('000031');
  await expect(dialog.locator('[data-entry-id="epson-panel.000031"]')).toContainText('Error 000031');

  // A description offers suggestions instead of a single entry.
  await lookup.fill('ink pad service life');
  await expect(dialog.locator('[data-entry-id="epson-panel.0x97"]')).toHaveCount(0);
  await expect(dialog.locator('[data-entry-id]')).not.toHaveCount(0);

  // Nonsense says so.
  await lookup.fill('zzzz qqqq');
  await expect(pane(dialog, 'errors')).toContainText('No matching code');

  // Windows-side numbers resolve too — the lookup does not need a printer.
  await lookup.fill('Windows error 1722');
  await expect(dialog.locator('[data-entry-id="windows-print.spooler-stopped"]')).toContainText('Print Spooler service is not running');
  expect(errors).toEqual([]);
});

test('④ reset tools are double-confirmed; Cancel backs out and reading the counters is the safe action', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });
  await dialog.getByRole('tab', { name: 'Reset tools', exact: true }).click();
  const tools = pane(dialog, 'tools');
  await expect(tools).toBeVisible();
  await expect(tools).toContainText('Run a reset only right after servicing the pads');

  // The virtual printer's model is picked from its status block; the serial too.
  await expect(dialog.locator('[data-printer-model]')).toHaveValue('ET-2800');
  await expect(tools.getByRole('textbox', { name: 'Serial number' })).toHaveValue('V5TN072411');

  // Temporary reset → confirm → Cancel: nothing is sent.
  await tools.locator('[data-printer-tool="temp-reset"]').click();
  const alert = page.getByRole('alertdialog');
  await expect(alert).toBeVisible({ timeout: 5_000 });
  await expect(alert).toContainText('Temporary reset');
  await expect(alert).toContainText('power-cycled');
  const actions = alert.getByRole('toolbar', { name: 'Confirm actions' });
  await expect(actions.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await actions.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(alert).toBeHidden();

  // Factory reset asks twice; the second prompt names the EEPROM write. Cancel both.
  await tools.locator('[data-printer-tool="factory-reset"]').click();
  await expect(alert).toBeVisible({ timeout: 5_000 });
  await expect(alert).toContainText('Factory reset');
  await expect(alert).toContainText('ONLY right after replacing');
  await actions.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(alert).toContainText('Really write to the EEPROM now?');
  await actions.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(alert).toBeHidden();

  // Reading the counters is a read-only action: no confirm, the readings show.
  await tools.locator('[data-printer-tool="read-waste"]').click();
  await expect(tools.getByRole('status').filter({ hasText: 'Main waste pad' })).toBeVisible({ timeout: 10_000 });
  await expect(tools).toContainText('Borderless waste');
  await expect(alert).toBeHidden();

  // Head cleaning asks before it uses ink.
  await tools.locator('[data-printer-tool="head-clean"]').click();
  await expect(alert).toContainText('Run a head cleaning cycle now?');
  await actions.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(alert).toBeHidden();
  expect(errors).toEqual([]);
});

test('⑤ the Print debug tab lists the environment, test pages, a passing self-test and the raw console', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);
  await dialog.getByRole('tab', { name: 'Print debug', exact: true }).click();
  const debug = pane(dialog, 'debug');
  await expect(debug).toBeVisible();

  // Environment: which shell, which transport, the window.
  const env = debug.locator('[data-printer-env]');
  await expect(env).toContainText('Shell');
  await expect(env).toContainText('Browser (PWA)');
  await expect(env).toContainText('Print transport');
  await expect(env).toContainText('Hidden frame + window.print()');
  await expect(env).toContainText('Operating system');

  // Five test pages, present and never clicked by this spec.
  await expect(debug.locator('[data-test-page]')).toHaveCount(5);
  await expect(debug.locator('[data-test-page="nozzle"]')).toContainText('Nozzle check');
  await expect(debug.locator('[data-test-page="ruler"]')).toBeVisible();
  await expect(debug).toContainText('print at 100% / Actual size');

  // Self-test on the virtual printer: every step runs, none fails.
  await debug.locator('[data-printer-selftest]').click();
  const steps = debug.locator('[data-printer-selftest-steps] li');
  await expect(steps.first()).toBeVisible({ timeout: 15_000 });
  // Runtime, Printer, Queue list, Queue flags, Bidirectional support, Raw
  // channel, Status query, Queue, Paper trays (driver), Test page — none
  // fails on the simulator.
  await expect(steps).toHaveCount(10, { timeout: 15_000 });
  await expect(debug.locator('[data-printer-selftest-steps] [data-step-status="fail"]')).toHaveCount(0);
  await expect(debug.locator('[data-printer-selftest-steps]')).toContainText('Raw channel (@EJL ID probe)');
  await expect(debug.locator('[data-printer-selftest-steps]')).toContainText('MFG:EPSON');
  await expect(debug.locator('[data-printer-selftest-steps]')).toContainText('Status query (ST2)');
  await expect(debug.locator('[data-printer-selftest-steps]')).toContainText('Black 78%');
  await expect(debug.locator('[data-printer-selftest-steps]')).toContainText('Test page');

  // Queue section (virtual: empty) and the raw console log with the traffic so far.
  await expect(debug.locator('[data-printer-jobs="empty"]')).toBeVisible();
  const consoleLog = debug.getByRole('log', { name: 'Console' });
  await expect(consoleLog).toContainText('TX');
  await expect(consoleLog).toContainText('RX');
  expect(errors).toEqual([]);
});

test('⑥ the status-bar chip follows the shared snapshot and opens the full tool', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const chip = page.locator('[data-printer-chip]');
  await expect(chip).toBeVisible({ timeout: 15_000 });

  // On its own the chip already read every queue: the first one is the
  // focus (the "+1" counts the other), nothing to alert.
  await expect(chip).toHaveAttribute('data-printer-chip', 'ok');
  await expect(chip).toContainText('Virtual printer (demo)');
  await chip.locator('button').first().click();
  const popover = page.locator('[data-printer-popover]');
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Ready');

  // The popover's link opens the dialog, which polls the virtual printer.
  await popover.getByRole('button', { name: 'Printer status…' }).click();
  const dialog = statusDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The chip now carries the same snapshot for printer 1 — and, since the
  // dialog read printer 2 in the background, that one's low ink as well: the
  // dot is the worse of the two, the badge counts printer 2's warning.
  await expect(chip).toContainText('Virtual printer (demo)');
  await expect(chip).toHaveAttribute('data-printer-chip', 'warn');
  await expect(chip.locator('[data-printer-alerts]')).toHaveText('1');

  // An error scenario shows up as an alert count and a "Fix…" jump.
  const again = await openViaMenu(page);
  await again.locator('[data-printer-scenario]').selectOption({ label: 'Waste ink pad overflow' });
  await expect(again.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'error', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(again).toBeHidden();
  await expect(chip).toHaveAttribute('data-printer-chip', 'error');
  await expect(chip.locator('[data-printer-alerts]')).toHaveText('5');

  await chip.locator('button').first().click();
  await expect(popover).toBeVisible();
  await expect(popover.locator('[data-ink]')).toHaveCount(4);
  await expect(popover.locator('[data-ink="Black"]')).toHaveAttribute('data-ink-level', '66');
  await expect(popover).toContainText('Waste ink pad counter overflow');
  await popover.getByRole('button', { name: 'Fix…' }).click();
  await expect(statusDialog(page)).toBeVisible();
  await expect(pane(statusDialog(page), 'errors')).toBeVisible();
  expect(errors).toEqual([]);
});

test('⑦ several printers: the chip and the dialog strip list every queue, a click moves the focus', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const chip = page.locator('[data-printer-chip]');
  await expect(chip).toBeVisible({ timeout: 15_000 });

  // Every virtual queue is watched: the first one is the focus, the other two are counted.
  await expect(chip).toHaveAttribute('data-printer-chip', 'ok');
  await expect(chip.locator('[data-printer-others]')).toHaveText('+2');
  await chip.locator('button').first().click();
  const popover = page.locator('[data-printer-popover]');
  await expect(popover.locator('[data-printer-option]')).toHaveCount(3);
  const second = popover.locator('[data-printer-option="virtual:printer-2"]');
  await expect(second).toContainText('Virtual printer 2 (demo)');
  await expect(second).toContainText('Idle');
  await expect(second).toHaveAttribute('aria-selected', 'false');

  // A click focuses printer 2; the dialog opens on it and reads its low tanks.
  await second.click();
  await expect(chip).toContainText('Virtual printer 2 (demo)');
  await popover.getByRole('button', { name: 'Printer status…' }).click();
  const dialog = statusDialog(page);
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.locator('[data-printer-picker]')).toHaveValue('virtual:printer-2');
  const strip = dialog.locator('[data-printer-strip]');
  await expect(strip).toBeVisible();
  await expect(strip.locator('[data-printer-card]')).toHaveCount(3);
  await expect(strip.locator('[data-printer-card="virtual:printer-2"]')).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'warn', { timeout: 10_000 });
  await expect(dialog.locator('[data-printer-scenario]')).toHaveValue('ink-low');
  await expect(dialog.locator('[data-ink="Black"]')).toHaveAttribute('data-ink-level', '14');

  // A strip card switches back to printer 1 — its own scenario and data —
  // while printer 2's reading (low on ink) stays on its card.
  await strip.locator('[data-printer-card="virtual:printer"]').click();
  await expect(dialog.locator('[data-printer-picker]')).toHaveValue('virtual:printer');
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });
  await expect(dialog.locator('[data-printer-scenario]')).toHaveValue('healthy');
  await expect(dialog.locator('[data-ink="Black"]')).toHaveAttribute('data-ink-level', '78');
  await expect(strip.locator('[data-printer-card="virtual:printer-2"]')).toHaveAttribute('data-printer-card-health', 'warn');
  await expect(strip.locator('[data-printer-card="virtual:printer-2"]')).toHaveAttribute('data-printer-card-alerts', '1');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The chip follows the dialog's last pick; the fleet shows printer 2's warning.
  await expect(chip).toContainText('Virtual printer (demo)');
  await expect(chip).toHaveAttribute('data-printer-chip', 'warn');
  await expect(chip.locator('[data-printer-alerts]')).toHaveText('1');
  expect(errors).toEqual([]);
});

test('⑧ the virtual laser: toner and trays instead of ink, a Konica Minolta trouble code diagnosed and looked up', async ({ page }) => {
  await watchErrors(page);
  await boot(page);
  const dialog = await openViaMenu(page);
  await dialog.locator('[data-printer-picker]').selectOption('virtual:laser');
  const status = pane(dialog, 'status');

  // A laser has no ink table: the supplies card carries the four toners, the
  // waste box and the drum; the tray card the two cassettes and the bypass.
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'ok', { timeout: 10_000 });
  await expect(dialog.locator('[data-printer-picker]')).toHaveValue('virtual:laser');
  await expect(dialog.locator('[data-printer-scenario]')).toHaveValue('healthy');
  await expect(status.locator('[data-ink]')).toHaveCount(0);
  await expect(status).toContainText('No ink table');
  const supplies = status.locator('[data-printer-pane="supplies"]');
  await expect(supplies.locator('[data-supply]')).toHaveCount(6);
  await expect(supplies.locator('[data-supply="Toner Cartridge Cyan TN-328C"]')).toHaveAttribute('data-supply-level', '23');
  await expect(supplies.locator('[data-supply="Waste Toner Box WX-107"]')).toHaveAttribute('data-supply-kind', 'receptacle');
  await expect(supplies).toContainText('Toner');
  const trays = status.locator('[data-printer-pane="trays"]');
  await expect(trays.locator('[data-tray]')).toHaveCount(3);
  await expect(trays.locator('[data-tray="Tray 1"]')).toHaveAttribute('data-tray-level', '62');
  await expect(trays.locator('[data-tray="Tray 1"]')).toHaveAttribute('data-tray-media', 'A4');
  await expect(trays.locator('[data-tray="Tray 2"]')).toContainText('500/500');
  await expect(trays).toContainText('Bypass tray');
  await expect(status).toContainText('184,223');

  // The panel shows a trouble code: the diagnosis names it and the entry's
  // procedure is one click away on the Errors tab.
  await pickScenario(dialog, 'Trouble code on the panel');
  await expect(dialog.locator('[data-printer-health]')).toHaveAttribute('data-printer-health', 'error', { timeout: 10_000 });
  await expect(dialog.locator('[data-printer-network]')).toHaveAttribute('data-printer-network', 'snmp');
  await expect(status.locator('[data-issue-id="km-panel.trouble"]')).toContainText('C-0202');
  await dialog.getByRole('tab', { name: 'Errors & fixes' }).click();
  const errorsPane = pane(dialog, 'errors');
  await expect(errorsPane.locator('[data-issue-id="km-panel.trouble"]')).toBeVisible();
  await errorsPane.locator('[data-printer-lookup]').fill('C0202');
  await expect(errorsPane).toContainText('Trouble C-0202: Tray 1 feeder up/down abnormality');
  await expect(errorsPane).toContainText('Trouble Reset');
  // A code the list does not carry still gets the generic procedure.
  await errorsPane.locator('[data-printer-lookup]').fill('C-9999');
  await expect(errorsPane).toContainText('Konica Minolta trouble code');

  // Tray 2 empty and toner low read into the matching issues.
  await pickScenario(dialog, 'Tray 2 out of paper');
  await expect(errorsPane.locator('[data-issue-id="printer-mib.inputTrayEmpty"]')).toBeVisible();
  await pickScenario(dialog, 'Toner low');
  await expect(errorsPane.locator('[data-issue-id="printer-mib.lowToner"]')).toBeVisible();

  // The panel's words for a consumable become the specific card with the
  // bizhub's own step on it; the Tools tab carries the bizhub guide (and no
  // web page button for a demo address).
  await pickScenario(dialog, 'Waste toner box full');
  const wasteCard = errorsPane.locator('[data-issue-id="printer-mib.waste-full"]');
  await expect(wasteCard).toBeVisible();
  await expect(wasteCard).toContainText('Waste Toner Box WX-107 100%'); // the supplies reading's detail; the alert wording does not repeat it
  await expect(wasteCard).toContainText('WX-107');
  await dialog.locator('#printer-status-tab-tools').click();
  const guide = pane(dialog, 'tools').locator('[data-km-guide]');
  await expect(guide).toBeVisible();
  await expect(guide.locator('[data-km-guide-section]')).toHaveCount(6);
  await expect(guide).toContainText('Not verified by this app on a real C360i');
  await guide.locator('[data-km-guide-section="service-mode"] > button').click();
  await expect(guide).toContainText('Stop → 0 → 0 → Stop → 0 → 1');
  await expect(dialog.locator('[data-printer-webpage]')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const chip = page.locator('[data-printer-chip]');
  // The chip's bars are the toner now, and the popover lists supplies and trays.
  await expect(chip.locator('[data-printer-bars]')).toHaveAttribute('data-printer-bars', 'supplies', { timeout: 10_000 });
  await chip.locator('button').first().click();
  const popover = page.locator('[data-printer-popover]');
  await expect(popover.locator('[data-supply]')).toHaveCount(6);
  await expect(popover.locator('[data-tray]')).toHaveCount(3);
  expect(errors).toEqual([]);
});
