import { afterEach, describe, expect, it, vi } from 'vitest';

/** The defines are absent under vitest, as in a build without git. */
describe('buildInfo', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('names the version alone without a build hash, with it in parentheses when git was there', async () => {
    vi.stubGlobal('__APP_VERSION__', '0.21.1');
    vi.resetModules();
    let mod = await import('../buildInfo');
    expect(mod.APP_BUILD).toBe('');
    expect(mod.appVersionLabel()).toBe('0.21.1');

    vi.stubGlobal('__APP_BUILD__', 'abc1234+');
    vi.resetModules();
    mod = await import('../buildInfo');
    expect(mod.appVersionLabel()).toBe('0.21.1 (abc1234+)');
  });

  it('falls back to dev when even the version is not defined', async () => {
    vi.resetModules();
    const mod = await import('../buildInfo');
    expect(mod.appVersionLabel()).toBe('dev');
  });
});
