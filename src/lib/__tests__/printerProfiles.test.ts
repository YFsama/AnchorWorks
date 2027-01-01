import { beforeEach, describe, expect, it } from 'vitest';
import {
  builtInPaperSizes,
  defaultPrinterPrefs,
  deletePrinterProfile,
  duplicatePrinterProfile,
  getPrinterProfile,
  HARDWARE_MARGIN_PRESETS,
  isValidLinkInfo,
  listPrinterProfiles,
  loadPrinterPrefs,
  maxHardwareMarginMm,
  newPaperSizePreset,
  newPrinterProfileDraft,
  paperSizeFor,
  printerProfileDraft,
  profilePrintOptions,
  savePrinterProfile,
  savePrinterPrefs,
  sanitizePrintOptions,
  sanitizePrintPrep,
  type PrinterProfile,
  type PrinterProfileDraft,
} from '../printerProfiles';

/**
 * printerProfiles — the per-printer cards and the Print dialog's persisted
 * settings. Same contract as plotterRecords: fail-soft reads, entry-by-entry
 * sanitation, ids preserved on update.
 */

const draft = (name: string, extra: Partial<PrinterProfileDraft> = {}): PrinterProfileDraft => ({
  ...newPrinterProfileDraft({ name }),
  systemPrinter: 'EPSON SC-F5006',
  ...extra,
});

beforeEach(() => {
  window.localStorage.clear();
});

describe('printer profiles', () => {
  it('saves, lists and trims names, stamping created / updated times', () => {
    const rec = savePrinterProfile(draft('  主打印机  '));
    expect(rec.name).toBe('主打印机');
    expect(rec.id).toMatch(/^printer-/);
    expect(typeof rec.createdAt).toBe('number');
    expect(listPrinterProfiles()).toHaveLength(1);
    expect(getPrinterProfile(rec.id)?.systemPrinter).toBe('EPSON SC-F5006');
  });

  it('updates in place through a draft, keeping id and createdAt', () => {
    const rec = savePrinterProfile(draft('L3250'));
    const edited = savePrinterProfile({ ...printerProfileDraft(rec), margins: { left: 0, top: 0, right: 0, bottom: 0 } });
    expect(edited.id).toBe(rec.id);
    expect(edited.createdAt).toBe(rec.createdAt);
    expect(edited.margins.left).toBe(0);
    expect(listPrinterProfiles()).toHaveLength(1);
  });

  it('refuses a nameless card', () => {
    expect(() => savePrinterProfile(draft('   '))).toThrow(/needs a name/);
    expect(listPrinterProfiles()).toHaveLength(0);
  });

  it('duplicates and deletes', () => {
    const rec = savePrinterProfile(draft('Epson'));
    const copy = duplicatePrinterProfile(rec.id)!;
    expect(copy.id).not.toBe(rec.id);
    expect(copy.name).toBe('Epson (2)');
    expect(listPrinterProfiles()).toHaveLength(2);
    expect(duplicatePrinterProfile('nope')).toBeNull();
    deletePrinterProfile(rec.id);
    expect(listPrinterProfiles().map((p) => p.name)).toEqual(['Epson (2)']);
    deletePrinterProfile('nope');
    expect(listPrinterProfiles()).toHaveLength(1);
  });

  it('drops corrupt and duplicate rows on load', () => {
    window.localStorage.setItem('vector.printer.profiles', JSON.stringify([
      { id: 'printer-a', name: 'Good' },
      { id: 'printer-a', name: 'Duplicate id' },
      { id: '', name: 'No id' },
      { id: 'printer-b' },
      'junk',
      null,
    ]));
    expect(listPrinterProfiles().map((p) => [p.id, p.name])).toEqual([['printer-a', 'Good']]);
  });

  it('sanitises every field of a hand-edited card', () => {
    const [p] = listPrinterProfilesHelper({
      id: 'printer-x', name: 'X', systemPrinter: 42, margins: { left: -5, top: 'a', right: 1e9, bottom: 2 },
      media: 'vinyl', maxWidthMm: -1, maxLengthMm: 'x', regMarkStyle: 'laser', cutterMachineId: 7,
      printThenCut: 'yes', notes: 'n'.repeat(3000),
      paperSizes: [
        { id: 'paper-a', name: 'Roll 610', w: 610, h: 1000 },
        { id: 'A4', name: 'Steals a built-in', w: 1, h: 1 },
        { id: 'paper-b', name: '', w: 'nan', h: 10 },
        { id: '', name: 'no id', w: 10, h: 10 },
      ],
      defaults: { opts: { pageSize: 'zzz', fit: 'stretch', marginMm: -4 }, prep: { bleedMm: 'x', regMarkStyle: 'nope', regMarkArmMm: 9 } },
    });
    expect(p.systemPrinter).toBe('');
    expect(p.margins).toEqual({ left: 0, top: 0, right: 100, bottom: 2 });
    expect(p.media).toBe('sheet');
    expect([p.maxWidthMm, p.maxLengthMm]).toEqual([0, 0]);
    expect(p.regMarkStyle).toBe('graphtec-arms');
    expect(p.cutterMachineId).toBe('');
    expect(p.printThenCut).toBe(false);
    expect(p.notes).toHaveLength(2000);
    expect(p.paperSizes).toEqual([{ id: 'paper-a', name: 'Roll 610', w: 610, h: 1000 }]);
    expect(p.defaults.opts).toEqual({ pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 0 });
    // generic style carries no arm/stroke overrides
    expect(p.defaults.prep).toEqual({ bleedMm: 0, cropMarks: false, registrationMarks: false, pageInfo: false, regMarkStyle: 'generic', scaleCheck: false });
  });
});

function listPrinterProfilesHelper(raw: unknown): ReturnType<typeof listPrinterProfiles> {
  window.localStorage.setItem('vector.printer.profiles', JSON.stringify([raw]));
  return listPrinterProfiles();
}

describe('profile paper sizes', () => {
  it('round-trip through a card and resolve in profilePrintOptions with their current size', () => {
    const roll = newPaperSizePreset('Roll 610 mm', 610, 1000);
    const rec = savePrinterProfile(draft('Roland', {
      media: 'roll',
      maxWidthMm: 1370,
      paperSizes: [roll],
      defaults: { opts: { pageSize: roll.id, orientation: 'landscape', fit: 'actual', marginMm: 0 }, prep: { ...newPrinterProfileDraft().defaults.prep } },
    }));
    expect(rec.paperSizes[0].id).toMatch(/^paper-/);
    expect(rec.defaults.opts.pageSize).toBe(roll.id);
    // the options carry the size that travelled with them …
    expect(rec.defaults.opts.pageMm).toEqual([610, 1000]);
    // … and always take the card's CURRENT paper size
    const resized = savePrinterProfile({ ...printerProfileDraft(rec), paperSizes: [{ ...roll, w: 300 }] });
    expect(profilePrintOptions(resized).pageMm).toEqual([300, 1000]);
    expect(paperSizeFor(resized, roll.id)?.w).toBe(300);
    expect(paperSizeFor(resized, 'A4')).toBeUndefined();
    expect(profilePrintOptions(null)).toEqual({ pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 });
  });

  it('names an untitled paper by its size', () => {
    expect(newPaperSizePreset('  ', 330, 483).name).toBe('330 × 483 mm');
    expect(builtInPaperSizes().map((p) => p.id)).toEqual(['A4', 'A3', 'Letter', 'Legal']);
  });
});

describe('option / prep sanitation', () => {
  it('keeps a profile page only while its size travels with it', () => {
    expect(sanitizePrintOptions({ pageSize: 'paper-x', pageMm: [300, 1000] })).toEqual({
      pageSize: 'paper-x', orientation: 'portrait', fit: 'fit', marginMm: 10, pageMm: [300, 1000],
    });
    expect(sanitizePrintOptions({ pageSize: 'paper-x' }).pageSize).toBe('A4');
    expect(sanitizePrintOptions({ pageSize: 'paper-x', pageMm: [0, 1000] }).pageSize).toBe('A4');
    expect(sanitizePrintOptions(null)).toEqual({ pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 10 });
    expect(sanitizePrintOptions({ pageSize: 'A3', orientation: 'landscape', fit: 'fill', marginMm: 999 }).marginMm).toBe(100);
  });

  it('drops an unusable barcode band and clamps the mark margin', () => {
    expect(sanitizePrintPrep({ barcodeBand: { linkInfo: 'G-reserved' } }).barcodeBand).toBeUndefined();
    expect(sanitizePrintPrep({ barcodeBand: { linkInfo: 'ANCHOR01' } }).barcodeBand).toEqual({ linkInfo: 'ANCHOR01' });
    expect(sanitizePrintPrep({ markMarginMm: -3 }).markMarginMm).toBeUndefined();
    expect(sanitizePrintPrep({ markMarginMm: 50 }).markMarginMm).toBe(50);
    expect(sanitizePrintPrep({ markMarginMm: 1e9 }).markMarginMm).toBe(200);
  });

  it('keeps arm / stroke overrides only on a vendor style', () => {
    expect(sanitizePrintPrep({ regMarkStyle: 'roland', regMarkArmMm: 25, regMarkStrokeMm: 0.5 }))
      .toMatchObject({ regMarkStyle: 'roland', regMarkArmMm: 25, regMarkStrokeMm: 0.5 });
    expect(sanitizePrintPrep({ regMarkStyle: 'generic', regMarkArmMm: 25 })).not.toHaveProperty('regMarkArmMm');
  });

  it('validates Data-Link link info', () => {
    expect(isValidLinkInfo('ANCHOR01')).toBe(true);
    expect(isValidLinkInfo('A')).toBe(true);
    expect(isValidLinkInfo('ABCDEFGHIX')).toBe(false); // 10 chars
    expect(isValidLinkInfo('GABC')).toBe(false); // reserved prefix
    expect(isValidLinkInfo('ab-c')).toBe(false); // lowercase is not CODE39
    expect(isValidLinkInfo('')).toBe(false);
  });
});

describe('print dialog settings', () => {
  it('starts from the defaults and round-trips a partial patch over what is stored', () => {
    expect(loadPrinterPrefs()).toEqual(defaultPrinterPrefs());
    savePrinterPrefs({ profileId: 'printer-a', printThenCut: true });
    savePrinterPrefs({ barcodeLink: 'SHOP01' });
    expect(loadPrinterPrefs()).toEqual({ ...defaultPrinterPrefs(), profileId: 'printer-a', printThenCut: true, barcodeLink: 'SHOP01' });
  });

  it('sanitises a corrupt blob field by field', () => {
    window.localStorage.setItem('vector.printer.prefs', JSON.stringify({
      profileId: 7, opts: { fit: 'stretch', marginMm: -1 }, prep: 'junk', regMarkCustom: 'yes', sendToPlotterAfter: false,
    }));
    expect(loadPrinterPrefs()).toEqual({
      ...defaultPrinterPrefs(),
      opts: { pageSize: 'A4', orientation: 'portrait', fit: 'fit', marginMm: 0 },
      sendToPlotterAfter: false,
    });
    window.localStorage.setItem('vector.printer.prefs', '{not json');
    expect(loadPrinterPrefs()).toEqual(defaultPrinterPrefs());
  });

  it('falls back to the built-in list for a profile page whose size is gone', () => {
    savePrinterPrefs({ opts: { pageSize: 'paper-gone', orientation: 'portrait', fit: 'fit', marginMm: 5 } });
    expect(loadPrinterPrefs().opts.pageSize).toBe('A4');
    savePrinterPrefs({ opts: { pageSize: 'paper-kept', pageMm: [300, 1000], orientation: 'portrait', fit: 'fit', marginMm: 5 } });
    expect(loadPrinterPrefs().opts.pageSize).toBe('paper-kept');
  });
});

describe('hardware margins', () => {
  it('exposes the largest side and offers the common presets', () => {
    expect(maxHardwareMarginMm(null)).toBe(0);
    const uneven: Pick<PrinterProfile, 'margins'> = { margins: { left: 3, top: 5, right: 3, bottom: 6.35 } };
    expect(maxHardwareMarginMm(uneven as PrinterProfile)).toBe(6.35);
    expect(HARDWARE_MARGIN_PRESETS[0]).toEqual({ label: 'Borderless', value: { left: 0, top: 0, right: 0, bottom: 0 } });
    expect(HARDWARE_MARGIN_PRESETS.map((p) => p.value.top)).toEqual([0, 3, 4.2, 5, 6.35]);
  });
});
