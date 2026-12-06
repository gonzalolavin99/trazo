import { describe, expect, it } from 'vitest';
import type { ShapeState } from './doc';
import { arrowEnds, frameChildren, lookupOf, outlinePoint, parentFrameOf } from './relations';
import { makeDoc, syncInto } from './testing';

const shape = (type: ShapeState['type'], props: ShapeState['props'], id = type): ShapeState => ({
  id,
  type,
  z: 'a0',
  props,
});

describe('outline points', () => {
  const box = shape('rect', { x: 0, y: 0, w: 100, h: 50 });

  it('hits the rectangle edge towards the target', () => {
    expect(outlinePoint(box, { x: 500, y: 25 })).toEqual({ x: 100, y: 25 });
    expect(outlinePoint(box, { x: 50, y: -500 })).toEqual({ x: 50, y: 0 });
    const corner = outlinePoint(box, { x: 150, y: 75 });
    expect(corner.x).toBeCloseTo(100);
    expect(corner.y).toBeCloseTo(50);
  });

  it('follows rotation and ellipses', () => {
    const turned = shape('rect', { x: 0, y: 0, w: 100, h: 50, rotation: 90 });
    const p = outlinePoint(turned, { x: 50, y: 500 }); // straight down: the long side now
    expect(p.x).toBeCloseTo(50);
    expect(p.y).toBeCloseTo(75);
    const e = outlinePoint(shape('ellipse', { x: 0, y: 0, w: 100, h: 50 }), { x: 100, y: 50 });
    expect(((e.x - 50) / 50) ** 2 + ((e.y - 25) / 25) ** 2).toBeCloseTo(1);
  });

  it('degenerates to the center', () => {
    expect(outlinePoint(box, { x: 50, y: 25 })).toEqual({ x: 50, y: 25 });
    expect(outlinePoint(shape('rect', { x: 10, y: 10, w: 0, h: 0 }), { x: 0, y: 0 })).toEqual({
      x: 10,
      y: 10,
    });
  });
});

describe('arrow bindings (MR-11)', () => {
  it('a bound arrow follows a shape moved concurrently by someone else', () => {
    const a = makeDoc('a');
    const box = a.create('rect', { x: 0, y: 0, w: 100, h: 100 });
    const b = makeDoc('b');
    syncInto(a, b);
    // a draws an arrow from a point to the box; b moves the box at the same time.
    const arrow = a.create('arrow', { x1: 300, y1: 50, x2: 100, y2: 50, bindEnd: box });
    b.setMany(box, { x: 400, y: 0 });
    syncInto(a, b);
    syncInto(b, a);
    for (const doc of [a, b]) {
      const state = doc.materialize();
      const ends = arrowEnds(
        state.shapes.find((s) => s.id === arrow) as ShapeState,
        lookupOf(state),
      );
      expect(ends.bound).toEqual({ start: false, end: true });
      expect(ends.end).toEqual({ x: 400, y: 50 }); // left edge of the moved box, facing the start
    }
  });

  it('falls back to stored endpoints when the bound shape is deleted, and re-binds on restore', () => {
    const a = makeDoc('a');
    const box = a.create('rect', { x: 0, y: 0, w: 10, h: 10 });
    const arrow = a.create('arrow', { x1: 50, y1: 5, x2: 10, y2: 5, bindEnd: box });
    a.delete(box);
    const lookup = () => lookupOf(a.materialize());
    const get = () => a.getShape(arrow) as ShapeState;
    expect(arrowEnds(get(), lookup())).toMatchObject({
      end: { x: 10, y: 5 },
      bound: { end: false },
    });
    a.restore(box);
    a.setMany(box, { x: -100 });
    expect(arrowEnds(get(), lookup())).toMatchObject({
      end: { x: -90, y: 5 },
      bound: { end: true },
    });
  });

  it('ignores bindings to unknown shapes, to itself, to arrows and lines', () => {
    const a = makeDoc('a');
    const line = a.create('line', { x1: 0, y1: 0, x2: 1, y2: 1 });
    const other = a.create('arrow', { x1: 0, y1: 0, x2: 1, y2: 1 });
    const arrow = a.create('arrow', {
      x1: 1,
      y1: 2,
      x2: 3,
      y2: 4,
      bindStart: line,
      bindEnd: other,
    });
    const self = a.create('arrow', { x1: 1, y1: 2, x2: 3, y2: 4, bindStart: '99@nobody' });
    a.set(self, 'bindEnd', self);
    const lookup = lookupOf(a.materialize());
    for (const id of [arrow, self]) {
      expect(arrowEnds(a.getShape(id) as ShapeState, lookup)).toEqual({
        start: { x: 1, y: 2 },
        end: { x: 3, y: 4 },
        bound: { start: false, end: false },
      });
    }
  });

  it('both ends on the same shape keep their stored points', () => {
    const a = makeDoc('a');
    const box = a.create('rect', { x: 0, y: 0, w: 10, h: 10 });
    const arrow = a.create('arrow', { x1: 0, y1: 0, x2: 10, y2: 10, bindStart: box, bindEnd: box });
    expect(arrowEnds(a.getShape(arrow) as ShapeState, lookupOf(a.materialize()))).toMatchObject({
      start: { x: 0, y: 0 },
      end: { x: 10, y: 10 },
    });
  });

  it('two bound ends aim at each other’s centers', () => {
    const a = makeDoc('a');
    const left = a.create('rect', { x: 0, y: 0, w: 10, h: 10 });
    const right = a.create('ellipse', { x: 100, y: 0, w: 10, h: 10 });
    const arrow = a.create('arrow', {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      bindStart: left,
      bindEnd: right,
    });
    const ends = arrowEnds(a.getShape(arrow) as ShapeState, lookupOf(a.materialize()));
    expect(ends.start).toEqual({ x: 10, y: 5 });
    expect(ends.end.x).toBeCloseTo(100);
    expect(ends.end.y).toBeCloseTo(5);
  });

  it('concurrent re-binds resolve by LWW, the same everywhere', () => {
    const a = makeDoc('a');
    const x = a.create('rect', { x: 0, y: 0, w: 10, h: 10 });
    const y = a.create('rect', { x: 100, y: 0, w: 10, h: 10 });
    const arrow = a.create('arrow', { x1: 50, y1: 50, x2: 0, y2: 0 });
    const b = makeDoc('b');
    syncInto(a, b);
    a.set(arrow, 'bindEnd', x);
    b.set(arrow, 'bindEnd', y);
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getProp(arrow, 'bindEnd')).toBe(y); // same Lamport, 'b' > 'a'
    expect(arrowEnds(a.getShape(arrow) as ShapeState, lookupOf(a.materialize()))).toEqual(
      arrowEnds(b.getShape(arrow) as ShapeState, lookupOf(b.materialize())),
    );
  });
});

describe('frames (MR-12)', () => {
  it('membership needs a visible frame; frames never nest', () => {
    const a = makeDoc('a');
    const frame = a.create('frame', { x: 0, y: 0, w: 500, h: 500 });
    const inner = a.create('frame', { parentFrame: frame });
    const note = a.create('sticky', { parentFrame: frame });
    const orphan = a.create('rect', { parentFrame: '42@gone' });
    const wrong = a.create('rect', { parentFrame: note });
    const self = a.create('frame', {});
    a.set(self, 'parentFrame', self);
    const state = a.materialize();
    const lookup = lookupOf(state);
    const get = (id: string) => a.getShape(id) as ShapeState;
    expect(parentFrameOf(get(note), lookup)).toBe(frame);
    expect([inner, orphan, wrong, self].map((id) => parentFrameOf(get(id), lookup))).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(frameChildren(state)).toEqual(new Map([[frame, [note]]]));
  });

  it('children of a deleted frame become top-level and come back on restore', () => {
    const a = makeDoc('a');
    const frame = a.create('frame', {});
    const r1 = a.create('rect', { parentFrame: frame });
    const r2 = a.create('rect', { parentFrame: frame });
    a.delete(frame);
    expect(frameChildren(a.materialize()).size).toBe(0);
    a.restore(frame);
    expect(frameChildren(a.materialize()).get(frame)).toEqual([r1, r2]);
  });

  it('a shape moved into two frames concurrently ends in one, the same everywhere', () => {
    const a = makeDoc('a');
    const f1 = a.create('frame', {});
    const f2 = a.create('frame', {});
    const r = a.create('rect', {});
    const b = makeDoc('b');
    syncInto(a, b);
    a.set(r, 'parentFrame', f1);
    b.set(r, 'parentFrame', f2);
    syncInto(a, b);
    syncInto(b, a);
    expect(frameChildren(a.materialize())).toEqual(frameChildren(b.materialize()));
    expect(frameChildren(a.materialize()).get(f2)).toEqual([r]);
  });
});
