import type { ShapeId, ShapeLookup, ShapeState } from '@trazo/crdt';
import { arrowEnds } from '@trazo/crdt';
import { memo } from 'react';
import { t } from '../i18n/en';
import { geometryOf, styleOf } from './geometry';
import { pathData } from './simplify';
import { arrowHead, endpointsOf } from './transform';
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
    case 'arrow':
      return <ArrowView store={store} arrow={shape} />;
    case 'path': {
      const d = pathData(shape.points ?? [], { x, y, w, h });
      return (
        <g data-shape-id={id} data-shape-type="path" opacity={opacity} transform={common.transform}>
          <path
            d={d}
            fill="none"
            stroke={stroke}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path className="hit" d={d} strokeWidth={Math.max(12, strokeWidth + 8)} />
        </g>
      );
    }
    case 'frame': {
      const name = typeof shape.props.name === 'string' ? shape.props.name : t.frameLabel;
      return (
        <g
          data-shape-id={id}
          data-shape-type="frame"
          opacity={opacity}
          transform={common.transform}
        >
          <text className="frame-label" x={x} y={y - 6}>
            {name}
          </text>
          <rect
            className="frame"
            x={x}
            y={y}
            width={w}
            height={h}
            fill={fill}
            stroke={stroke}
            strokeWidth={strokeWidth}
          />
        </g>
      );
    }
    case 'line': {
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

/** Visible shapes as drawn, for the shapes an arrow is bound to. */
function useBound(store: BoardStore, id: unknown): ShapeState | undefined {
  const key = typeof id === 'string' ? id : '';
  const shape = useShape(store, key);
  return shape && key !== '' && store.doc.isVisible(key) ? shape : undefined;
}

/** An arrow follows the shapes it is bound to (MR-11), so it subscribes to them too. */
function ArrowView({ store, arrow }: { readonly store: BoardStore; readonly arrow: ShapeState }) {
  const start = useBound(store, arrow.props.bindStart);
  const end = useBound(store, arrow.props.bindEnd);
  const lookup: ShapeLookup = (id) => (id === start?.id ? start : id === end?.id ? end : undefined);
  const { start: a, end: b } = arrowEnds(arrow, lookup);
  const { stroke, strokeWidth, opacity } = styleOf(arrow);
  return (
    <g data-shape-id={arrow.id} data-shape-type="arrow" opacity={opacity}>
      <line
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        stroke={stroke}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      <polygon points={arrowHead(a, b, 8 + strokeWidth * 2)} fill={stroke} />
      <line className="hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={12} />
    </g>
  );
}
