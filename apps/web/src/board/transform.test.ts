import type { ShapeState } from '@trazo/crdt';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Frame, Handle } from './transform';
import {
  HANDLES,
  boundsOf,
  fromLocal,
  handlePoint,
  intersects,
  resizeFrame,
  resizePatch,
  rotatePatch,
  selectionFrame,
  snapDelta,
  sweep,
  translatePatch,
} from './transform';

const shape = (type: ShapeState['type'], props: ShapeState['props']): ShapeState => ({
  id: `${type}-1`,
  type,
  z: 'a0',
  props,
});

const rect = (x: number, y: number, w: number, h: number, rotation = 0) =>
  shape('rect', { x, y, w, h, rotation });

const OPPOSITE: Record<Handle, Handle> = {
  n: 's',
  s: 'n',
  e: 'w',
  w: 'e',
  ne: 'sw',
  sw: 'ne',
  nw: 'se',
  se: 'nw',
};

describe('frames and bounds', () => {
  it('a single shape keeps its rotated frame; several share axis-aligned bounds', () => {
    const a = rect(0, 0, 10, 10, 30);
    expect(selectionFrame([a])).toEqual({ x: 0, y: 0, w: 10, h: 10, rotation: 30 });
    const b = rect(20, 20, 10, 10);
    expect(selectionFrame([rect(0, 0, 10, 10), b])).toEqual({
      x: 0,
      y: 0,
      w: 30,
      h: 30,
      rotation: 0,
    });
    expect(selectionFrame([])).toBeNull();
  });

  it('rotated bounds grow to contain the corners', () => {
    const b = boundsOf(rect(0, 0, 10, 10, 45));
    expect(b.w).toBeCloseTo(Math.SQRT2 * 10);
    expect(b.x).toBeCloseTo(5 - (Math.SQRT2 * 10) / 2);
  });

  it('lines use their endpoints', () => {
    const line = shape('line', { x1: 10, y1: 40, x2: 30, y2: 0 });
    expect(boundsOf(line)).toEqual({ x: 10, y: 0, w: 20, h: 40 });
    expect(selectionFrame([line])?.rotation).toBe(0);
  });

  it('intersects includes touching edges', () => {
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 10, w: 1, h: 1 })).toBe(true);
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, { x: 11, y: 0, w: 1, h: 1 })).toBe(false);
  });
});

describe('move', () => {
  it('translates boxes and line endpoints', () => {
    expect(translatePatch(rect(1, 2, 3, 4), 10, -2)).toEqual({ x: 11, y: 0 });
    expect(translatePatch(shape('line', { x1: 0, y1: 0, x2: 5, y2: 5 }), 1, 1)).toEqual({
      x1: 1,
      y1: 1,
      x2: 6,
      y2: 6,
    });
  });
});

describe('resize', () => {
  const f: Frame = { x: 0, y: 0, w: 100, h: 50, rotation: 0 };

  it('drags the south-east corner', () => {
    expect(resizeFrame(f, 'se', { x: 150, y: 100 }).frame).toEqual({
      x: 0,
      y: 0,
      w: 150,
      h: 100,
      rotation: 0,
    });
  });

  it('edge handles change one axis only', () => {
    expect(resizeFrame(f, 'w', { x: -20, y: 999 }).frame).toEqual({
      x: -20,
      y: 0,
      w: 120,
      h: 50,
      rotation: 0,
    });
  });

  it('keeps the aspect ratio with shift and scales from the center with alt', () => {
    const r = resizeFrame(f, 'se', { x: 200, y: 60 }, { keepRatio: true });
    expect(r.frame).toEqual({ x: 0, y: 0, w: 200, h: 100, rotation: 0 });
    const c = resizeFrame(f, 'e', { x: 120, y: 0 }, { fromCenter: true });
    expect(c.frame).toEqual({ x: -20, y: 0, w: 140, h: 50, rotation: 0 });
  });

  it('flips when dragged past the opposite edge', () => {
    const r = resizeFrame(f, 'e', { x: -30, y: 0 });
    expect(r.frame).toEqual({ x: -30, y: 0, w: 30, h: 50, rotation: 0 });
    expect(r.sx).toBeLessThan(0);
  });

  it('the opposite handle stays put, whatever the rotation (property)', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.integer({ min: -500, max: 500 }),
          y: fc.integer({ min: -500, max: 500 }),
          w: fc.integer({ min: 1, max: 500 }),
          h: fc.integer({ min: 1, max: 500 }),
          rotation: fc.integer({ min: 0, max: 359 }),
        }),
        fc.constantFrom(...HANDLES),
        fc.record({
          x: fc.integer({ min: -900, max: 900 }),
          y: fc.integer({ min: -900, max: 900 }),
        }),
        fc.boolean(),
        (frame, handle, p, keepRatio) => {
          const anchor = handlePoint(frame, OPPOSITE[handle]);
          const r = resizeFrame(frame, handle, p, { keepRatio });
          // A flip relabels handles, so the anchor may now be any of them.
          return HANDLES.some((h) => {
            const q = handlePoint(r.frame, h);
            return Math.hypot(q.x - anchor.x, q.y - anchor.y) < 1e-6;
          });
        },
      ),
    );
  });

  it('applies a single-shape resize exactly, rotation included', () => {
    const s = rect(0, 0, 100, 50, 30);
    const frame = selectionFrame([s]) as Frame;
    const patch = resizePatch(s, resizeFrame(frame, 'se', fromLocal(frame, { x: 140, y: 70 })));
    expect(patch.w).toBeCloseTo(140);
    expect(patch.h).toBeCloseTo(70);
    expect(patch.rotation).toBe(30);
    // The north-west corner did not move.
    const after = { x: patch.x ?? 0, y: patch.y ?? 0, w: 140, h: 70, rotation: 30 };
    expect(handlePoint(after, 'nw').x).toBeCloseTo(handlePoint(frame, 'nw').x, 1);
    expect(handlePoint(after, 'nw').y).toBeCloseTo(handlePoint(frame, 'nw').y, 1);
  });

  it('scales every shape of a multi-selection around the anchor', () => {
    const a = rect(0, 0, 10, 10);
    const b = rect(90, 40, 10, 10);
    const frame = selectionFrame([a, b]) as Frame;
    const r = resizeFrame(frame, 'se', { x: 200, y: 100 });
    expect(resizePatch(a, r)).toEqual({ x: 0, y: 0, w: 20, h: 20, rotation: 0 });
    expect(resizePatch(b, r)).toEqual({ x: 180, y: 80, w: 20, h: 20, rotation: 0 });
    const line = shape('line', { x1: 0, y1: 0, x2: 100, y2: 50 });
    expect(resizePatch(line, r)).toEqual({ x1: 0, y1: 0, x2: 200, y2: 100 });
  });

  it('mirrors a rotated shape inside a flipped frame', () => {
    const s = rect(0, 0, 100, 50, 0);
    const r = resizeFrame({ x: -100, y: -100, w: 300, h: 300, rotation: 0 }, 'e', {
      x: -400,
      y: 0,
    });
    expect(resizePatch({ ...s, props: { ...s.props, rotation: 20 } }, r).rotation).toBe(340);
  });
});

describe('rotate', () => {
  it('measures the swept angle and snaps to 15°', () => {
    expect(sweep({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 })).toBeCloseTo(90);
    expect(snapDelta(10, 22)).toBe(20);
    expect(snapDelta(0, -8)).toBe(-15);
  });

  it('turns a box around the selection center and normalizes the angle', () => {
    const p = rotatePatch(rect(10, 0, 10, 10, 350), { x: 0, y: 5 }, 90);
    expect(p.rotation).toBe(80);
    expect(p.x).toBeCloseTo(-5);
    expect(p.y).toBeCloseTo(15);
  });

  it('turns line endpoints', () => {
    const p = rotatePatch(shape('line', { x1: 0, y1: 0, x2: 10, y2: 0 }), { x: 0, y: 0 }, 90);
    expect(p).toEqual({ x1: 0, y1: 0, x2: 0, y2: 10 });
  });
});
