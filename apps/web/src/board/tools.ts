/** Pure helpers for drawing tools, kept out of components so they are easy to test. */

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Normalized box spanned by a drag from `a` to `b`; `square` keeps a 1:1 ratio (shift). */
export function boxFromDrag(a: Point, b: Point, square = false): Box {
  let w = b.x - a.x;
  let h = b.y - a.y;
  if (square) {
    const side = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * side;
    h = Math.sign(h || 1) * side;
  }
  return {
    x: Math.min(a.x, a.x + w),
    y: Math.min(a.y, a.y + h),
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

/** Converts a pointer position to board coordinates for a camera. */
export function toBoard(
  client: Point,
  origin: Point,
  camera: { x: number; y: number; zoom: number },
): Point {
  return {
    x: (client.x - origin.x) / camera.zoom + camera.x,
    y: (client.y - origin.y) / camera.zoom + camera.y,
  };
}

/** Rounds to 0.01 board units so ops stay small and deterministic across devices. */
export const round = (n: number): number => Math.round(n * 100) / 100;
