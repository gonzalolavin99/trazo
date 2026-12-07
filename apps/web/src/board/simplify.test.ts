import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { normalizeStroke, pathData, segmentDistance, simplify } from './simplify';
import type { Point } from './tools';

const pt = (x: number, y: number): Point => ({ x, y });

describe('simplify (Ramer–Douglas–Peucker)', () => {
  it('keeps the ends and drops points on a straight line', () => {
    const line = Array.from({ length: 50 }, (_, i) => pt(i, i * 2));
    expect(simplify(line, 0.5)).toEqual([pt(0, 0), pt(49, 98)]);
  });

  it('keeps corners farther than the tolerance', () => {
    const vee = [pt(0, 0), pt(5, 4.9), pt(10, 10), pt(15, 5.1), pt(20, 0)];
    expect(simplify(vee, 1)).toEqual([pt(0, 0), pt(10, 10), pt(20, 0)]);
  });

  it('handles degenerate strokes', () => {
    expect(simplify([], 1)).toEqual([]);
    expect(simplify([pt(1, 1)], 1)).toEqual([pt(1, 1)]);
    expect(simplify([pt(1, 1), pt(1, 1), pt(1, 1)], 1)).toEqual([pt(1, 1), pt(1, 1)]);
  });

  it('never moves the stroke farther than the tolerance (property)', () => {
    const point = fc.record({
      x: fc.double({ min: -1000, max: 1000, noNaN: true }),
      y: fc.double({ min: -1000, max: 1000, noNaN: true }),
    });
    fc.assert(
      fc.property(
        fc.array(point, { minLength: 2, maxLength: 200 }),
        fc.double({ min: 0.1, max: 20, noNaN: true }),
        (points, eps) => {
          const kept = simplify(points, eps);
          expect(kept[0]).toBe(points[0]);
          expect(kept[kept.length - 1]).toBe(points[points.length - 1]);
          // Every original point is within eps of the segment of the simplified
          // polyline that spans it.
          let segment = 0;
          for (const p of points) {
            while (
              kept[segment + 1] !== undefined &&
              points.indexOf(kept[segment + 1] as Point) < points.indexOf(p)
            ) {
              segment++;
            }
            const a = kept[segment] as Point;
            const b = kept[Math.min(segment + 1, kept.length - 1)] as Point;
            expect(segmentDistance(p, a, b)).toBeLessThanOrEqual(eps + 1e-9);
          }
        },
      ),
    );
  });

  it('handles long strokes without recursion', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => pt(i / 10, Math.sin(i / 100) * 50));
    const kept = simplify(long, 0.5);
    expect(kept.length).toBeGreaterThan(2);
    expect(kept.length).toBeLessThan(long.length);
  });
});

describe('normalizeStroke / pathData', () => {
  it('round-trips a stroke through its box', () => {
    const stroke = [pt(10, 20), pt(110, 70), pt(60, 20)];
    const { box, points } = normalizeStroke(stroke);
    expect(box).toEqual({ x: 10, y: 20, w: 100, h: 50 });
    expect(points).toEqual([
      [0, 0],
      [1, 1],
      [0.5, 0],
    ]);
    expect(pathData(points, box)).toBe('M10 20 L110 70 L60 20');
  });

  it('keeps flat strokes finite', () => {
    const { box, points } = normalizeStroke([pt(0, 5), pt(10, 5)]);
    expect(box.h).toBe(0);
    expect(points).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });
});
