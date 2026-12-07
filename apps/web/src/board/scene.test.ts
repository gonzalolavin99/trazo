import type { ShapeState } from '@trazo/crdt';
import { describe, expect, it } from 'vitest';
import {
  bindTargetAt,
  childrenOf,
  containsPoint,
  frameAt,
  paintOrder,
  resolveShape,
} from './scene';

const shape = (id: string, type: ShapeState['type'], props: ShapeState['props']): ShapeState => ({
  id,
  type,
  z: 'a0',
  props,
});

describe('scene', () => {
  const rect = shape('1@a', 'rect', { x: 0, y: 0, w: 100, h: 50 });
  const ellipse = shape('2@a', 'ellipse', { x: 200, y: 0, w: 100, h: 50 });
  const frame = shape('3@a', 'frame', { x: -50, y: -50, w: 400, h: 200 });
  const line = shape('4@a', 'line', { x1: 0, y1: 0, x2: 10, y2: 10 });

  it('paints frames first, keeping the order otherwise', () => {
    const types: Record<string, string> = { a: 'rect', f: 'frame', b: 'ellipse', g: 'frame' };
    expect(paintOrder(['a', 'f', 'b', 'g'], (id) => types[id])).toEqual(['f', 'g', 'a', 'b']);
  });

  it('hit-tests rotated rectangles and real ellipses', () => {
    expect(containsPoint(rect, { x: 99, y: 49 })).toBe(true);
    expect(containsPoint(rect, { x: 101, y: 25 })).toBe(false);
    expect(
      containsPoint({ ...rect, props: { ...rect.props, rotation: 90 } }, { x: 50, y: -20 }),
    ).toBe(true);
    expect(containsPoint(ellipse, { x: 250, y: 25 })).toBe(true);
    expect(containsPoint(ellipse, { x: 202, y: 2 })).toBe(false); // corner of the box
    expect(containsPoint(line, { x: 5, y: 5 })).toBe(false);
  });

  it('binds to the topmost bindable shape, never to lines', () => {
    const shapes = [frame, rect, line];
    expect(bindTargetAt(shapes, { x: 5, y: 5 })?.id).toBe(rect.id);
    expect(bindTargetAt(shapes, { x: 150, y: 100 })?.id).toBe(frame.id);
    expect(bindTargetAt(shapes, { x: 5, y: 5 }, rect.id)?.id).toBe(frame.id);
    expect(bindTargetAt(shapes, { x: 1000, y: 0 })).toBeNull();
  });

  it('finds the frame a point lies in', () => {
    expect(frameAt([frame, rect], { x: 10, y: 10 })).toBe(frame.id);
    expect(frameAt([frame, rect], { x: 10, y: 10 }, frame.id)).toBeNull();
  });

  it('resolves bound arrows to where they are drawn', () => {
    const arrow = shape('5@a', 'arrow', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      bindStart: rect.id,
      bindEnd: ellipse.id,
    });
    const lookup = (id: string) => [rect, ellipse].find((s) => s.id === id);
    expect(resolveShape(arrow, lookup).props).toMatchObject({ x1: 100, y1: 25, x2: 200, y2: 25 });
    expect(resolveShape(rect, lookup)).toBe(rect);
  });

  it('lists effective children of frames', () => {
    const child = shape('6@a', 'rect', { parentFrame: frame.id });
    const orphan = shape('7@a', 'rect', { parentFrame: '99@z' });
    const lookup = (id: string) => (id === frame.id ? frame : undefined);
    expect(childrenOf([frame, child, orphan], new Set([frame.id]), lookup)).toEqual([child.id]);
  });
});
