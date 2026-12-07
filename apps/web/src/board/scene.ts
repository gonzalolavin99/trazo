/**
 * Scene queries for tools (TZ-21): what is under a point, which frame holds a
 * shape, and where a bound arrow is drawn. Pure; the caller supplies the shapes.
 */
import type { ShapeId, ShapeLookup, ShapeState } from '@trazo/crdt';
import { arrowEnds, isBindable, parentFrameOf } from '@trazo/crdt';
import type { Point } from './tools';
import { round } from './tools';
import { centerOf, frameOf, isLineLike, toLocal } from './transform';

/** Paint order on screen: frames first (always behind), then everything else (MR-12). */
export function paintOrder(
  order: readonly ShapeId[],
  typeOf: (id: ShapeId) => string | undefined,
): ShapeId[] {
  const frames = order.filter((id) => typeOf(id) === 'frame');
  return frames.length === 0
    ? [...order]
    : [...frames, ...order.filter((id) => typeOf(id) !== 'frame')];
}

/** True when `p` lies inside the shape's area (rotation included; ellipses are ellipses). */
export function containsPoint(shape: ShapeState, p: Point, margin = 0): boolean {
  if (isLineLike(shape)) return false;
  const f = frameOf(shape);
  const l = toLocal(f, p);
  if (shape.type === 'ellipse') {
    const rx = f.w / 2 + margin;
    const ry = f.h / 2 + margin;
    if (rx <= 0 || ry <= 0) return false;
    const dx = l.x - f.w / 2;
    const dy = l.y - f.h / 2;
    return (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry) <= 1;
  }
  return l.x >= -margin && l.y >= -margin && l.x <= f.w + margin && l.y <= f.h + margin;
}

/** Topmost shape an arrow end at `p` binds to, or null. */
export function bindTargetAt(
  shapes: readonly ShapeState[],
  p: Point,
  exclude?: ShapeId,
): ShapeState | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i] as ShapeState;
    if (shape.id !== exclude && isBindable(shape) && containsPoint(shape, p)) return shape;
  }
  return null;
}

/** Topmost frame whose area holds `p` (shapes join the frame their center lands in). */
export function frameAt(
  shapes: readonly ShapeState[],
  p: Point,
  exclude?: ShapeId,
): ShapeId | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i] as ShapeState;
    if (shape.type === 'frame' && shape.id !== exclude && containsPoint(shape, p)) return shape.id;
  }
  return null;
}

/** The point a shape uses to decide its frame. */
export function anchorOf(shape: ShapeState): Point {
  return centerOf(frameOf(shape));
}

/**
 * The shape as drawn: a bound arrow gets its effective end points in
 * `x1,y1,x2,y2` (MR-11), so selection, move and resize work on what the user sees.
 */
export function resolveShape(shape: ShapeState, lookup: ShapeLookup): ShapeState {
  if (shape.type !== 'arrow') return shape;
  const ends = arrowEnds(shape, lookup);
  if (!ends.bound.start && !ends.bound.end) return shape;
  return {
    ...shape,
    props: {
      ...shape.props,
      x1: round(ends.start.x),
      y1: round(ends.start.y),
      x2: round(ends.end.x),
      y2: round(ends.end.y),
    },
  };
}

/** Effective children of each of `frames`, among `shapes`. */
export function childrenOf(
  shapes: readonly ShapeState[],
  frames: ReadonlySet<ShapeId>,
  lookup: ShapeLookup,
): ShapeId[] {
  if (frames.size === 0) return [];
  return shapes
    .filter((s) => {
      const parent = parentFrameOf(s, lookup);
      return parent !== null && frames.has(parent);
    })
    .map((s) => s.id);
}
