/**
 * Freehand strokes (TZ-21): Ramer–Douglas–Peucker simplification and the
 * normalized storage format of a `path` shape (PLAN §3, r2).
 */
import type { Point as CrdtPoint } from '@trazo/crdt';
import type { Box, Point } from './tools';
import { round } from './tools';
import { aabb } from './transform';

/** Distance from `p` to the segment `a`–`b`. */
export function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Ramer–Douglas–Peucker: keeps the first and last points and every point
 * farther than `epsilon` from the simplified polyline. Iterative, so a long
 * stroke cannot overflow the stack.
 */
export function simplify(points: readonly Point[], epsilon: number): Point[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop() as [number, number];
    let index = -1;
    let max = epsilon;
    const a = points[first] as Point;
    const b = points[last] as Point;
    for (let i = first + 1; i < last; i++) {
      const d = segmentDistance(points[i] as Point, a, b);
      if (d > max) {
        max = d;
        index = i;
      }
    }
    if (index !== -1) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/** Stored points are fractions of the box, rounded to 1e-4. */
const unit = (n: number): number => Math.round(n * 10_000) / 10_000;

/** A stroke in board coordinates → the box and normalized points of a `path`. */
export function normalizeStroke(points: readonly Point[]): {
  box: Box;
  points: CrdtPoint[];
} {
  const raw = aabb(points);
  const box = { x: round(raw.x), y: round(raw.y), w: round(raw.w), h: round(raw.h) };
  return {
    box,
    points: points.map(
      (p) =>
        [
          box.w === 0 ? 0 : unit((p.x - box.x) / box.w),
          box.h === 0 ? 0 : unit((p.y - box.y) / box.h),
        ] as const,
    ),
  };
}

/** SVG path data for normalized points drawn into `box`. */
export function pathData(points: readonly CrdtPoint[], box: Box): string {
  return points
    .map(
      ([u, v], i) =>
        `${i === 0 ? 'M' : 'L'}${round(box.x + u * box.w)} ${round(box.y + v * box.h)}`,
    )
    .join(' ');
}
