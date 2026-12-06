import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, applyWheel, panBy, zoomAt, zoomToFit } from './camera';
import { toBoard } from './tools';

const origin = { x: 0, y: 0 };

describe('camera', () => {
  it('zooming keeps the board point under the pointer fixed', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
          y: fc.double({ min: -1e4, max: 1e4, noNaN: true }),
          zoom: fc.double({ min: 0.2, max: 4, noNaN: true }),
        }),
        fc.record({ x: fc.integer({ min: 0, max: 2000 }), y: fc.integer({ min: 0, max: 2000 }) }),
        fc.double({ min: 0.5, max: 2, noNaN: true }),
        (camera, screen, factor) => {
          const before = toBoard(screen, origin, camera);
          const after = toBoard(screen, origin, zoomAt(camera, screen, factor));
          expect(after.x).toBeCloseTo(before.x, 6);
          expect(after.y).toBeCloseTo(before.y, 6);
        },
      ),
    );
  });

  it('clamps the zoom', () => {
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, origin, 1000).zoom).toBe(MAX_ZOOM);
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, origin, 1e-6).zoom).toBe(MIN_ZOOM);
  });

  it('pans in screen pixels regardless of zoom', () => {
    expect(panBy({ x: 10, y: 10, zoom: 2 }, 20, -40)).toEqual({ x: 0, y: 30, zoom: 2 });
  });

  it('wheel pans; ctrl/cmd + wheel zooms at the pointer', () => {
    const c = { x: 0, y: 0, zoom: 1 };
    const wheel = { deltaX: 5, deltaY: 10, deltaMode: 0, ctrlKey: false, metaKey: false };
    expect(applyWheel(c, wheel, origin)).toEqual({ x: 5, y: 10, zoom: 1 });
    expect(applyWheel(c, { ...wheel, deltaMode: 1 }, origin)).toEqual({ x: 80, y: 160, zoom: 1 });
    expect(applyWheel(c, { ...wheel, ctrlKey: true, deltaY: -100 }, origin).zoom).toBeGreaterThan(
      1,
    );
    expect(applyWheel(c, { ...wheel, metaKey: true, deltaY: 100 }, origin).zoom).toBeLessThan(1);
    // One mouse notch zooms at most ×1.5, however large its delta.
    expect(applyWheel(c, { ...wheel, ctrlKey: true, deltaY: -1000 }, origin).zoom).toBeCloseTo(
      Math.exp(0.4),
    );
  });

  it('fits bounds in the viewport without zooming past 100 %', () => {
    const fit = zoomToFit({ x: 0, y: 0, w: 2000, h: 1000 }, { w: 1096, h: 600 }, 48);
    expect(fit.zoom).toBeCloseTo(0.5);
    // The bounds' center lands on the viewport's center.
    expect(toBoard({ x: 548, y: 300 }, origin, fit)).toEqual({ x: 1000, y: 500 });
    expect(zoomToFit({ x: 0, y: 0, w: 10, h: 10 }, { w: 800, h: 600 }).zoom).toBe(1);
  });
});
