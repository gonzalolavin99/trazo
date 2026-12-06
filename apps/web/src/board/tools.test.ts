import { describe, expect, it } from 'vitest';
import { boxFromDrag, round, toBoard } from './tools';

describe('drawing helpers', () => {
  it('normalizes drags in any direction', () => {
    expect(boxFromDrag({ x: 10, y: 10 }, { x: 0, y: 30 })).toEqual({ x: 0, y: 10, w: 10, h: 20 });
    expect(boxFromDrag({ x: 0, y: 0 }, { x: 5, y: -20 }, true)).toEqual({
      x: 0,
      y: -20,
      w: 20,
      h: 20,
    });
    expect(boxFromDrag({ x: 0, y: 0 }, { x: 0, y: 0 }, true)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('maps screen to board coordinates through the camera', () => {
    expect(toBoard({ x: 110, y: 60 }, { x: 10, y: 10 }, { x: 5, y: 0, zoom: 2 })).toEqual({
      x: 55,
      y: 25,
    });
    expect(round(1.23456)).toBe(1.23);
  });
});
