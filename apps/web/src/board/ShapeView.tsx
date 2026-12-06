import type { ShapeId } from '@trazo/crdt';
import { memo } from 'react';
import { geometryOf, styleOf } from './geometry';
import { endpointsOf } from './transform';
import type { BoardStore } from './store';
import { useShape } from './store';

interface Props {
  readonly store: BoardStore;
  readonly id: ShapeId;
  /** The in-place editor draws this shape's text instead. */
  readonly editing?: boolean;
}

/** Renders one shape; re-renders only when that shape changes. */
export const ShapeView = memo(function ShapeView({ store, id, editing = false }: Props) {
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
    case 'line':
    case 'arrow': {
      const [a, b] = endpointsOf(shape);
      return (
        <g data-shape-id={id} data-shape-type={shape.type} opacity={opacity}>
          <line
            x1={a.x}
            y1={a.y}
            x2={b.x}
            y2={b.y}
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
          />
          {/* Wider invisible stroke so thin lines are easy to pick. */}
          <line className="hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={12} />
        </g>
      );
    }
    case 'text':
    case 'sticky': {
      const fontSize = typeof shape.props.fontSize === 'number' ? shape.props.fontSize : 20;
      return (
        <g
          data-shape-id={id}
          data-shape-type={shape.type}
          opacity={opacity}
          transform={common.transform}
        >
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx={shape.type === 'sticky' ? 4 : 0}
            fill={fill}
            stroke={stroke}
            strokeWidth={strokeWidth}
            className={shape.type === 'sticky' ? 'sticky' : undefined}
          />
          {!editing && (
            <foreignObject x={x} y={y} width={w} height={h}>
              <div className={`shape-text ${shape.type}`} style={{ fontSize }}>
                {shape.text ?? ''}
              </div>
            </foreignObject>
          )}
        </g>
      );
    }
    case 'ellipse':
      return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />;
    case 'rect':
      return <rect x={x} y={y} width={w} height={h} rx={2} {...common} />;
    default:
      // Shape types without a renderer yet (TZ-20/21) show their bounds.
      return <rect x={x} y={y} width={w} height={h} {...common} strokeDasharray="4 4" />;
  }
});
