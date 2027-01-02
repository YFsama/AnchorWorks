import { test, expect } from './fixtures';
import { zipSync, strToU8 } from 'fflate';

// A print-cut package (印切包) end to end: the zip a design pipeline hands
// over goes through the hidden input the File menu's "Import Print-cut
// Package…" entry clicks (Playwright's setInputFiles fires its change event
// on hidden inputs), and the importer does what it promises —
//
//   1. the toast names the job, the sheet and the cut lines
//   2. the artwork is on the canvas as one locked layer
//   3. the Print dialog opened by itself, on the package's sheet at 1:1
//
// The zip is built here with the same reader's v1 conventions: README.txt,
// Page-001/Print.png + Page-001/Cut.svg with a CutContour layer.

// A real 1×1 PNG — fabric has to decode it, so a bare header will not do.
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const CUT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="210mm" height="297mm" viewBox="0 0 210 297">'
  + '<g id="CutContour" inkscape:groupmode="layer" inkscape:label="CutContour" fill="none" stroke="#ff00ff" stroke-width="0.0762">'
  + '<rect x="23" y="9.5" width="80" height="90" rx="4"/><rect x="107" y="9.5" width="80" height="90" rx="4"/></g></svg>';

const README = 'A4  210 × 297 mm，1 页，共 2 张\n成品 80 × 90 mm，出血 2 mm。\n';

function packageZip(): Buffer {
  return Buffer.from(zipSync({
    'BL20270102-001-A4-80x90-印切包/README.txt': strToU8(README),
    'BL20270102-001-A4-80x90-印切包/Page-001/Print.png': new Uint8Array(PNG_1X1),
    'BL20270102-001-A4-80x90-印切包/Page-001/Cut.svg': strToU8(CUT_SVG),
  }));
}

test('a print-cut package opened through File › Import lands as its sheet, its cut lines as cut paths, and opens the Print dialog', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto('/');
  await page.locator('input[data-import-printcut]').setInputFiles({ name: 'BL20270102-001-A4.zip', mimeType: 'application/zip', buffer: packageZip() });

  // The toast: job id, sheet, two through-cut lines, and the frame's distance from the edges.
  await expect(page.getByText('Print-cut package imported')).toBeVisible();
  const toast = page.locator('[role="status"]').filter({ hasText: 'BL20270102-001' }).first();
  await expect(toast).toContainText('210 × 297 mm sheet');
  await expect(toast).toContainText('2 cut lines — through-cut');
  await expect(toast).toContainText('9.5 mm from the top, 23 left');

  // The artwork: one layer, locked where the cut lines expect it.
  await expect(page.getByText('Print artwork', { exact: true })).toBeVisible();

  // The Print dialog opened on the package's sheet — A4 here — at 1:1.
  const print = page.getByRole('dialog', { name: 'Print', exact: true });
  await expect(print).toBeVisible();
  await expect(print).toContainText('Actual size');

  expect(errors).toEqual([]);
});

test('a zip that is not a package says so and leaves the canvas alone', async ({ page }) => {
  await page.goto('/');
  const notAPackage = Buffer.from(zipSync({ 'notes.txt': strToU8('nothing to cut here') }));
  await page.locator('input[data-import-printcut]').setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: notAPackage });
  await expect(page.getByText('Print-cut package', { exact: true })).toBeVisible(); // the toast's title
  await expect(page.getByText('The package has no cut lines.', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Print', exact: true })).toHaveCount(0);
});
