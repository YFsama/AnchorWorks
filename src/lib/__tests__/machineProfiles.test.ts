import { describe, it, expect } from 'vitest';
import { MACHINE_PROFILES, getMachineProfile, profileConnectInit, profileForceSpeed } from '../machineProfiles';
import { zhDict } from '../i18n-zh';

describe('MACHINE_PROFILES', () => {
  it('has unique ids and valid dialect / baud / flow fields', () => {
    const ids = new Set<string>();
    for (const p of MACHINE_PROFILES) {
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      // dialect is optional — absent means a grbl (G-code) machine.
      expect(p.dialect === undefined || ['bare', 'roland-camm', 'graphtec-fc', 'dmpl'].includes(p.dialect)).toBe(true);
      expect(p.baud).toBeGreaterThanOrEqual(1200);
      expect(p.baud).toBeLessThanOrEqual(250000);
      expect(['none', 'hardware', 'software']).toContain(p.flowControl);
      expect(p.brand.length).toBeGreaterThan(0);
      expect(p.label.length).toBeGreaterThan(0);
      expect(p.quirks.length).toBeGreaterThan(0);
    }
    expect(MACHINE_PROFILES.length).toBeGreaterThanOrEqual(8);
  });

  it('covers the major real-world families', () => {
    const ids = new Set(MACHINE_PROFILES.map(p => p.id));
    for (const id of ['roland-camm1', 'graphtec-ce', 'graphtec-fc', 'china-clone', 'mimaki-cg', 'summa', 'gcc']) {
      expect(ids.has(id)).toBe(true);
    }
  });

  it('the Chinese families whose baud or board differs have a profile each', () => {
    const ids = new Set(MACHINE_PROFILES.map(p => p.id));
    for (const id of ['jinka-jk', 'liyu-tc', 'vicsign', 'creation-pcut']) expect(ids.has(id)).toBe(true);
    expect(getMachineProfile('liyu-tc')!.baud).toBe(19200);      // TC/TMC manual: fixed 19200
    expect(getMachineProfile('vicsign')!.baud).toBe(38400);      // HW/HS manuals
    expect(getMachineProfile('jinka-jk')!.baud).toBe(9600);
    expect(getMachineProfile('creation-pcut')!.baud).toBe(9600);
    for (const id of ['jinka-jk', 'liyu-tc', 'vicsign', 'creation-pcut']) {
      const p = getMachineProfile(id)!;
      expect(p.dialect).toBe('roland-camm');
      expect(p.flowControl).toBe('none'); // paced output works with or without CTS wiring
      expect(p.statusQueries).toBe(false);
    }
    // The field facts that made them separate profiles are in their notes.
    expect(getMachineProfile('jinka-jk')!.quirks.join(' ')).toMatch(/overflows the buffer/);
    expect(getMachineProfile('creation-pcut')!.quirks.join(' ')).toMatch(/PU;/);
    expect(getMachineProfile('vicsign')!.quirks.join(' ')).toMatch(/LOWER RIGHT/);
    expect(getMachineProfile('liyu-tc')!.quirks.join(' ')).toMatch(/CDC/);
  });

  it('every profile string reads in Chinese — brand, label, models and notes reach t() through data', () => {
    const missing: string[] = [];
    for (const p of MACHINE_PROFILES) {
      for (const s of [p.brand, p.label, p.models, ...p.quirks]) if (!(s in zhDict)) missing.push(`${p.id}: ${s}`);
    }
    expect(missing).toEqual([]);
  });

  it('the China-clone profile targets the 文泰/Artcut reality', () => {
    const clone = getMachineProfile('china-clone')!;
    expect(clone.dialect).toBe('roland-camm');
    expect(clone.baud).toBe(9600);
    expect(clone.flowControl).toBe('none');
    expect(clone.statusQueries).toBe(false);
  });

  it('Roland profiles eject with !PG and carry force/speed commands', () => {
    const roland = getMachineProfile('roland-camm1')!;
    expect(roland.eject).toBe('!PG;');
    expect(roland.forceCommand?.(50)).toBe('FS50;');
    expect(roland.speedCommand?.(30)).toBe('VS30;');
    expect(roland.panelOnly).toBe(false);
  });

  it('panel-only machines expose no force/speed commands', () => {
    const mimaki = getMachineProfile('mimaki-cg')!;
    expect(mimaki.panelOnly).toBe(true);
    expect(mimaki.forceCommand).toBeUndefined();
    expect(mimaki.speedCommand).toBeUndefined();
  });

  it('unknown ids resolve to null', () => {
    expect(getMachineProfile('')).toBeNull();
    expect(getMachineProfile('silhouette-cameo-42')).toBeNull();
  });
});

describe('profile command builders', () => {
  it('builds profile-aware force/speed statements', () => {
    const roland = getMachineProfile('roland-camm1')!;
    expect(profileForceSpeed(roland, 50, 30)).toBe('FS50;VS30;');
    // panel-only machines have nothing to send
    const mimaki = getMachineProfile('mimaki-cg')!;
    expect(profileForceSpeed(mimaki, 50, 30)).toBe('');
    // no profile selected → the generic FS/VS pair
    expect(profileForceSpeed(null, 50, 30)).toBe('FS50;VS30;');
  });

  it('builds post-connect init statements', () => {
    const roland = getMachineProfile('roland-camm1')!;
    expect(profileConnectInit(roland, 50, 30)).toBe('IN;PA;FS50;VS30;');
    const generic = getMachineProfile('generic-hpgl')!;
    expect(profileConnectInit(generic, 0, 0)).toBe('IN;');
    expect(profileConnectInit(null, 0, 0)).toBe('');
  });

  it('grbl (no-dialect) profiles prime nothing and emit no HP-GL force/speed', () => {
    expect(profileConnectInit(getMachineProfile('grbl-generic')!, 50, 30)).toBe('');
    expect(profileConnectInit(getMachineProfile('grbl-laser')!, 50, 30)).toBe('');
    expect(profileForceSpeed(getMachineProfile('grbl-generic')!, 50, 30)).toBe('');
    expect(profileForceSpeed(getMachineProfile('grbl-laser')!, 50, 30)).toBe('');
  });
});

describe('grbl (G-code) profiles', () => {
  it('ships grbl-generic and grbl-laser without an HP-GL dialect', () => {
    const generic = getMachineProfile('grbl-generic')!;
    expect(generic.dialect).toBeUndefined();
    expect(generic.baud).toBe(115200);
    expect(generic.flowControl).toBe('none');
    const laser = getMachineProfile('grbl-laser')!;
    expect(laser.dialect).toBeUndefined();
    expect(laser.baud).toBe(115200);
  });

  it('the laser profile documents $32=1 and the max-power mapping', () => {
    const notes = getMachineProfile('grbl-laser')!.quirks.join(' ');
    expect(notes).toMatch(/\$32=1/);
    expect(notes).toMatch(/\$30/);
  });

  it('HP-GL profiles keep their dialect (the option changes nothing for them)', () => {
    expect(getMachineProfile('roland-camm1')!.dialect).toBe('roland-camm');
    expect(getMachineProfile('generic-hpgl')!.dialect).toBe('bare');
  });
});

describe('Graphtec ARMS + blade-offset guidance', () => {
  it('graphtec-ce and graphtec-fc carry the ARMS mark specs and blade-offset tip', () => {
    for (const id of ['graphtec-ce', 'graphtec-fc']) {
      const p = getMachineProfile(id)!;
      const notes = p.quirks.join(' ');
      expect(notes).toMatch(/ARMS mark-reading supported/);
      expect(notes).toMatch(/Type 1 circle \/ Type 2 square/);
      expect(notes).toMatch(/arm length 4-20 mm/);
      expect(notes).toMatch(/at least 50 mm from the sheet edges/);
      expect(notes).toMatch(/at least 60x60 mm/);
      expect(notes).toMatch(/0\.25 mm is typical for a 45° blade/);
    }
  });
});
