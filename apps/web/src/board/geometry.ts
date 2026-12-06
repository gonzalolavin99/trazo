/** Reads typed geometry and style from a shape's props, with safe defaults. */
import type { ShapeState } from '@trazo/crdt';

export interface Geometry {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rotation: number;
}

export interface Style {
  readonly fill: string;
  readonly stroke: string;
  readonly strokeWidth: number;
  readonly opacity: number;
}

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

export function geometryOf(shape: ShapeState): Geometry {
  const p = shape.props;
  return {
    x: num(p.x, 0),
    y: num(p.y, 0),
    w: Math.max(0, num(p.w, 0)),
    h: Math.max(0, num(p.h, 0)),
    rotation: num(p.rotation, 0),
  };
}

export function styleOf(shape: ShapeState): Style {
  const p = shape.props;
  return {
    fill: str(p.fill, 'transparent'),
    stroke: str(p.stroke, 'currentColor'),
    strokeWidth: num(p.strokeWidth, 2),
    opacity: Math.min(1, Math.max(0, num(p.opacity, 1))),
  };
}
