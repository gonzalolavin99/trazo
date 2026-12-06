/**
 * Derived relations between shapes (docs/MERGE_RULES.md MR-11, MR-12): arrow
 * bindings and frame membership. Both are plain LWW props; these functions
 * decide, deterministically from a materialized state, what they mean.
 *
 * Nothing here is ever buffered or written back: a binding or parent that
 * points to a missing, deleted or unsuitable shape is simply ignored, and
 * becomes effective again if that shape appears or is restored.
 */
import type { BoardState, ShapeState } from './doc';
import type { ShapeId } from './ops';

export interface Vec {
  readonly x: number;
  readonly y: number;
}

/** Looks up visible shapes by id. */
export type ShapeLookup = (id: ShapeId) => ShapeState | undefined;

export function lookupOf(state: BoardState): ShapeLookup {
  const byId = new Map(state.shapes.map((s) => [s.id, s]));
  return (id) => byId.get(id);
}

const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** Shapes an arrow can attach to: anything with an area. */
export const isBindable = (shape: ShapeState): boolean =>
  shape.type !== 'arrow' && shape.type !== 'line';

// ───────────────────────────── frames (MR-12) ─────────────────────────────

/**
 * The frame a shape belongs to, or null. Valid only if the parent is a
 * visible frame other than the shape itself, and the shape is not a frame:
 * frames do not nest in v1, which also rules out cycles.
 */
export function parentFrameOf(shape: ShapeState, lookup: ShapeLookup): ShapeId | null {
  const parent = shape.props.parentFrame;
  if (typeof parent !== 'string' || parent === shape.id || shape.type === 'frame') return null;
  return lookup(parent)?.type === 'frame' ? parent : null;
}

/** Children of every frame, in paint order. Frames without children are absent. */
export function frameChildren(state: BoardState): Map<ShapeId, ShapeId[]> {
  const lookup = lookupOf(state);
  const out = new Map<ShapeId, ShapeId[]>();
  for (const shape of state.shapes) {
    const frame = parentFrameOf(shape, lookup);
    if (frame === null) continue;
    const list = out.get(frame);
    if (list) list.push(shape.id);
    else out.set(frame, [shape.id]);
  }
  return out;
}

// ───────────────────────────── bindings (MR-11) ─────────────────────────────

export interface ArrowEnds {
  readonly start: Vec;
  readonly end: Vec;
  /** Which ends follow a live binding. */
  readonly bound: { readonly start: boolean; readonly end: boolean };
}

/**
 * Where an arrow is drawn. A bound end sits on the outline of the shape it is
 * bound to, on the line towards the arrow's other end; an end whose binding
 * is missing, deleted, unsuitable or self-referencing falls back to the
 * stored `x1,y1` / `x2,y2` (kept up to date by the author, PLAN §5.5).
 */
export function arrowEnds(arrow: ShapeState, lookup: ShapeLookup): ArrowEnds {
  const p = arrow.props;
  const stored = {
    start: { x: num(p.x1), y: num(p.y1) },
    end: { x: num(p.x2), y: num(p.y2) },
  };
  const target = (key: 'bindStart' | 'bindEnd'): ShapeState | undefined => {
    const id = p[key];
    if (typeof id !== 'string' || id === arrow.id) return undefined;
    const shape = lookup(id);
    return shape && isBindable(shape) ? shape : undefined;
  };
  const a = target('bindStart');
  const b = target('bindEnd');
  // Aim each bound end at the other end's anchor: its shape's center, or its stored point.
  const aimA = b ? centerOf(b) : stored.end;
  const aimB = a ? centerOf(a) : stored.start;
  const sameShape = a !== undefined && a === b;
  return {
    start: a ? (sameShape ? stored.start : outlinePoint(a, aimA)) : stored.start,
    end: b ? (sameShape ? stored.end : outlinePoint(b, aimB)) : stored.end,
    bound: { start: a !== undefined && !sameShape, end: b !== undefined && !sameShape },
  };
}

const RAD = Math.PI / 180;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rotation: number;
}

function boxOf(shape: ShapeState): Box {
  const p = shape.props;
  return {
    x: num(p.x),
    y: num(p.y),
    w: Math.max(0, num(p.w)),
    h: Math.max(0, num(p.h)),
    rotation: num(p.rotation),
  };
}

export function centerOf(shape: ShapeState): Vec {
  const b = boxOf(shape);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}

/**
 * Point where the ray from the shape's center towards `toward` leaves the
 * shape's outline (rotated rectangle, or ellipse for ellipses). The center
 * itself when `toward` is the center or the shape has no area.
 */
export function outlinePoint(shape: ShapeState, toward: Vec): Vec {
  const b = boxOf(shape);
  const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  // Direction in the shape's local (unrotated) frame.
  const cos = Math.cos(-b.rotation * RAD);
  const sin = Math.sin(-b.rotation * RAD);
  const wx = toward.x - c.x;
  const wy = toward.y - c.y;
  const dx = wx * cos - wy * sin;
  const dy = wx * sin + wy * cos;
  const rx = b.w / 2;
  const ry = b.h / 2;
  if ((dx === 0 && dy === 0) || rx === 0 || ry === 0) return c;
  const t =
    shape.type === 'ellipse'
      ? 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry))
      : Math.min(dx === 0 ? Infinity : rx / Math.abs(dx), dy === 0 ? Infinity : ry / Math.abs(dy));
  // Back to world: rotate the local hit point by +rotation.
  const lx = dx * t;
  const ly = dy * t;
  return { x: c.x + lx * cos + ly * sin, y: c.y - lx * sin + ly * cos };
}
