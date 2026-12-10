import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { t } from '../i18n/en';
import type { Camera } from './camera';
import { DEFAULT_CAMERA } from './camera';
import { paintOrder } from './scene';
import { ShapeView } from './ShapeView';
import type { BoardStore } from './store';
import { useShapeOrder } from './store';

export type { Camera } from './camera';

interface Props {
  readonly store: BoardStore;
  readonly camera?: Camera;
  /** Tool overlays (drafts, selection) drawn above the shapes, in board coordinates. */
  readonly children?: ReactNode;
  readonly onPointerDown?: React.PointerEventHandler<SVGSVGElement>;
  readonly onPointerMove?: React.PointerEventHandler<SVGSVGElement>;
  readonly onPointerUp?: React.PointerEventHandler<SVGSVGElement>;
  readonly onPointerCancel?: React.PointerEventHandler<SVGSVGElement>;
  readonly onDoubleClick?: React.MouseEventHandler<SVGSVGElement>;
  readonly onPointerLeave?: React.PointerEventHandler<SVGSVGElement>;
  readonly svgRef?: React.Ref<SVGSVGElement>;
  /** Drives the cursor (see app.css). */
  readonly cursor?: string;
  /** Shape whose text is being edited in place. */
  readonly editing?: string | null;
}

/** The board: an SVG with every visible shape in paint order (PLAN §8.1). */
export function Canvas({
  store,
  camera = DEFAULT_CAMERA,
  children,
  svgRef,
  cursor,
  editing = null,
  ...handlers
}: Props) {
  const stored = useShapeOrder(store);
  // A shape's type never changes, so the order only needs recomputing with the ids.
  const order = useMemo(
    () => paintOrder(stored, (id) => store.doc.getShape(id)?.type),
    [store, stored],
  );
  return (
    <svg
      ref={svgRef}
      className="canvas"
      data-cursor={cursor}
      role="application"
      tabIndex={0}
      aria-label={t.boardLabel}
      aria-roledescription="whiteboard"
      {...handlers}
    >
      <g
        transform={`translate(${-camera.x * camera.zoom} ${-camera.y * camera.zoom}) scale(${camera.zoom})`}
      >
        {order.map((id) => (
          <ShapeView key={id} store={store} id={id} editing={id === editing} />
        ))}
        {children}
      </g>
    </svg>
  );
}
