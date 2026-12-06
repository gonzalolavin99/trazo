import type { ShapeId } from '@trazo/crdt';
import { memo } from 'react';
import { geometryOf, styleOf } from './geometry';
import type { BoardStore } from './store';
import { useShape } from './store';

interface Props {
  readonly store: BoardStore;
  readonly id: ShapeId;
}

/** Renders one shape; re-renders only when that shape changes. */
export const ShapeView = memo(function ShapeView({ store, id }: Props) {
  const shape = useShape(store, id);
  if (!shape) return null;
  const { x, y, w, h, rotation } = geometryOf(shape);
  const { fill, stroke, strokeWidth, opacity } = styleOf(shape);
  const common = {
    fill,
    stroke,
    strokeWidth,
    opacity,
    transform: rotation ? `rotate(${rotation} ${x + w / 2} ${y + h / 2})` : undefined,
    'data-shape-id': id,
    'data-shape-type': shape.type,
  };

  switch (shape.type) {
    case 'ellipse':
      return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />;
    case 'rect':
      return <rect x={x} y={y} width={w} height={h} rx={2} {...common} />;
    default:
      // Shape types without a renderer yet (TZ-20/21) show their bounds.
      return <rect x={x} y={y} width={w} height={h} {...common} strokeDasharray="4 4" />;
  }
});
