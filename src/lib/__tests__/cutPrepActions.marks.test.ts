import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEditor, type CutPath } from '../../store/editor';
import { addPlotterRegistrationMarks } from '../cutPrepActions';
import { toast } from '../toast';

/**
 * "Add positioning marks" with a stand-off from the artwork (AIDCut's
 * 水平 / 垂直偏移值): the L corners sit exactly the gap outside the
 * artwork's box, arms still pointing at it; 0 keeps the pre-0.23 behaviour
 * (corners on the box). Against the real editor store (io.test.ts pattern).
 */
const t = (key: string) => key;

function rectCutPath(id: string, x: number, y: number, w: number, h: number): CutPath {
  return { id, closed: true, kind: 'outline', points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] };
}

const marks = () => useEditor.getState().cutPaths.filter(p => p.kind === 'regmark');
const markBox = () => {
  const xs = marks().flatMap(p => p.points.map(([x]) => x));
  const ys = marks().flatMap(p => p.points.map(([, y]) => y));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

afterEach(() => {
  vi.restoreAllMocks();
  useEditor.getState().setCutPaths([]);
});

describe('addPlotterRegistrationMarks — the gap from the artwork', () => {
  it('0 (the default) puts the L corners on the artwork box, as before', () => {
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    useEditor.getState().setCutPaths([rectCutPath('a', 20, 30, 100, 60)]);
    addPlotterRegistrationMarks(t, 'L', 10);
    // Corner at the box corner, the arms running inward along its edges.
    expect(markBox()).toEqual({ x0: 20, x1: 120, y0: 30, y1: 90 });
    expect(marks()).toHaveLength(4);
  });

  it('a gap moves the corners out by exactly that much on each axis; the arms still point at the artwork', () => {
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    useEditor.getState().setCutPaths([rectCutPath('a', 20, 30, 100, 60)]);
    addPlotterRegistrationMarks(t, 'L', 10, 5, 8, 4);
    expect(markBox()).toEqual({ x0: 12, x1: 128, y0: 26, y1: 94 });
    // Top-left L: corner at (20 − 8, 30 − 4), vertical arm down 10, horizontal arm right 10.
    const tl = marks().find(p => p.id === 'regmark-tl')!;
    expect(tl.points).toEqual([[12, 36], [12, 26], [22, 26]]);
    // The toast still names the 5 mm box it always did.
    expect(toast.success).toHaveBeenCalledWith('4-corner registration marks added. 110×70 mm · L corner 10 mm', { title: 'Reg marks' });
  });

  it('square and cross marks move with the gap too', () => {
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    useEditor.getState().setCutPaths([rectCutPath('a', 0, 0, 100, 60)]);
    addPlotterRegistrationMarks(t, 'square', 4, 5, 6, 0);
    // Centres keep their inset from the 5 mm box grown by 6 sideways: the left
    // square's outer edge lands 6 mm outside the artwork's.
    expect(markBox()).toEqual({ x0: -6, x1: 106, y0: 0, y1: 60 });
  });
});
