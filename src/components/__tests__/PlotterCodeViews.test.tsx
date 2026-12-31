import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AnnotatedCode } from '../PlotterCodeViews';
import { simulateMachineCode } from '../../lib/hpglDebug';
import { useI18n, ensureZhLoaded } from '../../lib/i18n';

/**
 * The Code tab's "annotated" view is the operator's disassembly of what
 * will reach the machine. Two things matter: it reads in the operator's
 * language, and a statement with a side effect an operator would not guess
 * (an origin reset, a negative coordinate, the sheet feed) says so.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AnnotatedCode', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    useI18n.setState({ lang: 'zh' });
    await ensureZhLoaded();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useI18n.setState({ lang: 'en' });
  });

  it('explains every statement in the operator’s language and flags the ones to watch out for', async () => {
    const run = simulateMachineCode('hpgl', 'IN;\nPU;PA400,800;\nPD-40,0;\n!PG;', 'mm');
    await act(async () => { root.render(<AnnotatedCode run={run} unit="mm" />); });
    const text = host.textContent ?? '';
    expect(text).toContain('初始化');
    expect(text).toContain('抬刀移动到 (10.00, 20.00) mm');
    expect(text).toContain('刻到 (-1.00, 0.00) mm');
    const cautions = [...host.querySelectorAll('[data-testid="plotter-code-caution"]')].map(e => e.textContent);
    expect(cautions).toEqual([
      '⚠复位机器：面板上设好的原点会丢失。',
      '⚠负坐标：部分国产主板会拒绝。',
      '⚠任务结束后走纸退出。',
    ]);
  });

  it('an ordinary job reads without a single caution', async () => {
    const run = simulateMachineCode('hpgl', 'SP1;\nPA;\nPU;PA400,800;\nPD800,800;\nPU;PA0,0;\nSP0;', 'mm');
    await act(async () => { root.render(<AnnotatedCode run={run} unit="mm" />); });
    expect(host.querySelectorAll('[data-testid="plotter-code-caution"]')).toHaveLength(0);
    expect(host.textContent).toContain('刻到 (20.00, 20.00) mm');
  });
});
