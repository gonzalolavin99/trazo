import type { ShapeState } from '@trazo/crdt';
import { describe, expect, it } from 'vitest';
import { exportBounds, exportSvg, wrapText } from './exporter';

const shape = (
  id: string,
  type: ShapeState['type'],
  props: ShapeState['props'],
  extra: Partial<ShapeState> = {},
): ShapeState => ({ id, type, z: 'a0', props, ...extra });

const scene: ShapeState[] = [
  shape('1@a', 'frame', {
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    fill: '#ffffff',
    stroke: '#c4c9d4',
    strokeWidth: 1,
    name: 'Plan <A>',
  }),
  shape('2@a', 'rect', {
    x: 20,
    y: 20,
    w: 100,
    h: 60,
    fill: '#bfdbfe',
    stroke: '#1f2937',
    rotation: 30,
  }),
  shape('3@a', 'ellipse', { x: 200, y: 20, w: 80, h: 40, opacity: 0.5 }),
  shape('4@a', 'arrow', { x1: 120, y1: 50, x2: 200, y2: 40, stroke: '#3157d5', strokeWidth: 2 }),
  shape(
    '5@a',
    'path',
    { x: 20, y: 200, w: 100, h: 50, stroke: '#dc2626' },
    {
      points: [
        [0, 0],
        [0.5, 1],
        [1, 0],
      ],
    },
  ),
  shape(
    '6@a',
    'sticky',
    { x: 200, y: 150, w: 150, h: 100, fill: '#fde68a', stroke: 'transparent', fontSize: 20 },
    { text: 'Ship it & celebrate\nFriday' },
  ),
];

describe('export', () => {
  it('produces a standalone SVG of the scene (snapshot)', () => {
    const out = exportSvg(scene);
    expect(out?.svg).toMatchSnapshot();
    expect(out).toMatchObject({ width: 448, height: 369 });
  });

  it('escapes text and labels', () => {
    const svg = exportSvg(scene)?.svg ?? '';
    expect(svg).toContain('Plan &#60;A&#62;');
    expect(svg).toContain('Ship it &#38;');
    expect(svg).not.toContain('<A>');
  });

  it('crops to the shapes plus padding, label included, and can drop the background', () => {
    expect(exportBounds(scene.slice(0, 1))).toEqual({ x: 0, y: -21, w: 400, h: 321 });
    const out = exportSvg([scene[2] as ShapeState], { background: null, padding: 0 });
    expect(out?.svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" viewBox="200 20 80 40"><g opacity="0.5"><ellipse cx="240" cy="40" rx="40" ry="20" fill="transparent" stroke="#1f2937" stroke-width="2"/></g></svg>',
    );
    expect(exportSvg([])).toBeNull();
  });

  it('wraps words, keeps newlines and breaks long words', () => {
    expect(wrapText('one two three', 60, 10)).toEqual(['one two', 'three']);
    expect(wrapText('a\nb', 100, 10)).toEqual(['a', 'b']);
    expect(wrapText('abcdefghijkl', 30, 10)).toEqual(['abcde', 'fghij', 'kl']);
  });
});
