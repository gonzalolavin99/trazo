/**
 * Selection geometry (TZ-16): frames, hit boxes, and the move / resize /
 * rotate transforms, as pure functions that return prop patches. Rotation is
 * in degrees around the shape's center; lines are stored as endpoints.
 */
import type { ShapeState } from '@trazo/crdt';
import { geometryOf } from './geometry';
import type { Box, Point } from './tools';
import { round } from './tools';

export interface Frame extends Box {
  /** Degrees, around the frame's center. */
  readonly rotation: number;
}

export type Patch = Readonly<Record<string, number>>;

export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const HANDLE_UV: Readonly<Record<Handle, readonly [number, number]>> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};

const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const RAD = Math.PI / 180;

export const isLineLike = (shape: ShapeState): boolean =>
  shape.type === 'line' || shape.type === 'arrow';

export function endpointsOf(shape: ShapeState): readonly [Point, Point] {
  const p = shape.props;
  return [
    { x: num(p.x1), y: num(p.y1) },
    { x: num(p.x2), y: num(p.y2) },
  ];
}

export function rotatePoint(p: Point, center: Point, degrees: number): Point {
  if (degrees === 0) return p;
  const cos = Math.cos(degrees * RAD);
  const sin = Math.sin(degrees * RAD);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
}

export const centerOf = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export function aabb(points: readonly Point[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function frameOf(shape: ShapeState): Frame {
  if (isLineLike(shape)) return { ...aabb(endpointsOf(shape)), rotation: 0 };
  return geometryOf(shape);
}

export function cornersOf(f: Frame): Point[] {
  const c = centerOf(f);
  return [
    { x: f.x, y: f.y },
    { x: f.x + f.w, y: f.y },
    { x: f.x + f.w, y: f.y + f.h },
    { x: f.x, y: f.y + f.h },
  ].map((p) => rotatePoint(p, c, f.rotation));
}

/** Axis-aligned bounds of a shape as drawn (rotation included). */
export function boundsOf(shape: ShapeState): Box {
  return isLineLike(shape) ? aabb(endpointsOf(shape)) : aabb(cornersOf(frameOf(shape)));
}

/** One shape keeps its own rotated frame; several share their axis-aligned bounds. */
export function selectionFrame(shapes: readonly ShapeState[]): Frame | null {
  const [first] = shapes;
  if (!first) return null;
  if (shapes.length === 1 && !isLineLike(first)) return frameOf(first);
  return {
    ...aabb(shapes.flatMap((s) => cornersOf({ ...boundsOf(s), rotation: 0 }))),
    rotation: 0,
  };
}

export const intersects = (a: Box, b: Box): boolean =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** World point → frame-local point (origin at the frame's unrotated top-left). */
export function toLocal(f: Frame, p: Point): Point {
  const q = rotatePoint(p, centerOf(f), -f.rotation);
  return { x: q.x - f.x, y: q.y - f.y };
}

export function fromLocal(f: Frame, p: Point): Point {
  return rotatePoint({ x: p.x + f.x, y: p.y + f.y }, centerOf(f), f.rotation);
}

export function handlePoint(f: Frame, handle: Handle): Point {
  const [u, v] = HANDLE_UV[handle];
  return fromLocal(f, { x: u * f.w, y: v * f.h });
}

/** Where the rotate handle sits: above the top edge, `offset` board units away. */
export function rotateHandlePoint(f: Frame, offset: number): Point {
  return fromLocal(f, { x: f.w / 2, y: -offset });
}

// ───────────────────────────── move ─────────────────────────────

export function translatePatch(shape: ShapeState, dx: number, dy: number): Patch {
  if (isLineLike(shape)) {
    const [a, b] = endpointsOf(shape);
    return { x1: round(a.x + dx), y1: round(a.y + dy), x2: round(b.x + dx), y2: round(b.y + dy) };
  }
  const g = geometryOf(shape);
  return { x: round(g.x + dx), y: round(g.y + dy) };
}

// ───────────────────────────── resize ─────────────────────────────

/** A scale in the frame's local space around `anchor`; `frame` is the result. */
export interface Resize {
  readonly from: Frame;
  readonly frame: Frame;
  readonly sx: number;
  readonly sy: number;
  readonly anchor: Point;
}

export interface ResizeOptions {
  /** Keep the aspect ratio (shift). */
  readonly keepRatio?: boolean;
  /** Scale around the center instead of the opposite handle (alt). */
  readonly fromCenter?: boolean;
}

const EPSILON = 1e-9;

/** The resize produced by dragging `handle` of `f` to the world point `p`. */
export function resizeFrame(
  f: Frame,
  handle: Handle,
  p: Point,
  { keepRatio = false, fromCenter = false }: ResizeOptions = {},
): Resize {
  const [u, v] = HANDLE_UV[handle];
  const local = toLocal(f, p);
  const anchor = {
    x: fromCenter || u === 0.5 ? f.w / 2 : (1 - u) * f.w,
    y: fromCenter || v === 0.5 ? f.h / 2 : (1 - v) * f.h,
  };
  const scale = (pointer: number, edge: number, a: number): number => {
    const den = edge - a;
    return Math.abs(den) < EPSILON ? 1 : (pointer - a) / den;
  };
  let sx = u === 0.5 ? 1 : scale(local.x, u * f.w, anchor.x);
  let sy = v === 0.5 ? 1 : scale(local.y, v * f.h, anchor.y);
  if (keepRatio) {
    if (u !== 0.5 && v !== 0.5) {
      const s = Math.max(Math.abs(sx), Math.abs(sy));
      sx = Math.sign(sx || 1) * s;
      sy = Math.sign(sy || 1) * s;
    } else if (u !== 0.5) {
      sy = Math.abs(sx);
    } else {
      sx = Math.abs(sy);
    }
  }
  const left = anchor.x - anchor.x * sx;
  const right = anchor.x + (f.w - anchor.x) * sx;
  const top = anchor.y - anchor.y * sy;
  const bottom = anchor.y + (f.h - anchor.y) * sy;
  const w = Math.abs(right - left);
  const h = Math.abs(bottom - top);
  const c = fromLocal(f, { x: (left + right) / 2, y: (top + bottom) / 2 });
  return {
    from: f,
    frame: { x: c.x - w / 2, y: c.y - h / 2, w, h, rotation: f.rotation },
    sx,
    sy,
    anchor,
  };
}

function mapPoint(r: Resize, p: Point): Point {
  const l = toLocal(r.from, p);
  return fromLocal(r.from, {
    x: r.anchor.x + (l.x - r.anchor.x) * r.sx,
    y: r.anchor.y + (l.y - r.anchor.y) * r.sy,
  });
}

const normalizeDegrees = (d: number): number => round(((d % 360) + 360) % 360);

export function resizePatch(shape: ShapeState, r: Resize): Patch {
  if (isLineLike(shape)) {
    const [a, b] = endpointsOf(shape).map((p) => mapPoint(r, p)) as [Point, Point];
    return { x1: round(a.x), y1: round(a.y), x2: round(b.x), y2: round(b.y) };
  }
  const g = geometryOf(shape);
  const c = mapPoint(r, centerOf(g));
  const relative = g.rotation - r.from.rotation;
  // A shape turned ~90° inside the frame swaps which frame axis scales its width.
  const swap = Math.abs(Math.sin(relative * RAD)) > Math.abs(Math.cos(relative * RAD));
  const w = g.w * Math.abs(swap ? r.sy : r.sx);
  const h = g.h * Math.abs(swap ? r.sx : r.sy);
  // Mirroring along one axis mirrors the shape's angle inside the frame.
  const mirrored = r.sx < 0 !== r.sy < 0;
  const rotation = r.from.rotation + (mirrored ? -relative : relative);
  return {
    x: round(c.x - w / 2),
    y: round(c.y - h / 2),
    w: round(w),
    h: round(h),
    rotation: normalizeDegrees(rotation),
  };
}

// ───────────────────────────── rotate ─────────────────────────────

export const SNAP_DEGREES = 15;

/** Angle swept around `center` from `start` to `current`, in degrees. */
export function sweep(center: Point, start: Point, current: Point): number {
  const a0 = Math.atan2(start.y - center.y, start.x - center.x);
  const a1 = Math.atan2(current.y - center.y, current.x - center.x);
  return (a1 - a0) / RAD;
}

/** Delta that lands `base + delta` on a multiple of `step` degrees. */
export function snapDelta(base: number, delta: number, step = SNAP_DEGREES): number {
  return Math.round((base + delta) / step) * step - base;
}

export function rotatePatch(shape: ShapeState, center: Point, degrees: number): Patch {
  if (isLineLike(shape)) {
    const [a, b] = endpointsOf(shape).map((p) => rotatePoint(p, center, degrees)) as [Point, Point];
    return { x1: round(a.x), y1: round(a.y), x2: round(b.x), y2: round(b.y) };
  }
  const g = geometryOf(shape);
  const c = rotatePoint(centerOf(g), center, degrees);
  return {
    x: round(c.x - g.w / 2),
    y: round(c.y - g.h / 2),
    rotation: normalizeDegrees(g.rotation + degrees),
  };
}

// ───────────────────────────── arrows ─────────────────────────────

/** Triangle (SVG `points`) of an arrowhead at `b`, pointing away from `a`. */
export function arrowHead(a: Point, b: Point, size: number): string {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const spread = Math.PI / 7;
  const left = {
    x: b.x - size * Math.cos(angle - spread),
    y: b.y - size * Math.sin(angle - spread),
  };
  const right = {
    x: b.x - size * Math.cos(angle + spread),
    y: b.y - size * Math.sin(angle + spread),
  };
  return [b, left, right].map((p) => `${round(p.x)},${round(p.y)}`).join(' ');
}
