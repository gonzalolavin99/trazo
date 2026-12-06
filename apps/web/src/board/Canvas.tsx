import type { ReactNode } from 'react';
import { t } from '../i18n/en';
import { ShapeView } from './ShapeView';
import type { BoardStore } from './store';
import { useShapeOrder } from './store';

export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

interface Props {
  readonly store: BoardStore;
  readonly camera?: Camera;
  /** Tool overlays (drafts, selection) drawn above the shapes, in board coordinates. */
  readonly children?: ReactNode;
  readonly onPointerDown?: React.PointerEventHandler<SVGSVGElement>;
  readonly onPointerMove?: React.PointerEventHandler<SVGSVGElement>;
  readonly onPointerUp?: React.PointerEventHandler<SVGSVGElement>;
}

const DEFAULT_CAMERA: Camera = { x: 0, y: 0, zoom: 1 };

/** The board: an SVG with every visible shape in paint order (PLAN §8.1). */
export function Canvas({ store, camera = DEFAULT_CAMERA, children, ...handlers }: Props) {
  const order = useShapeOrder(store);
  return (
    <svg
      className="canvas"
      role="application"
      aria-label={t.boardLabel}
      aria-roledescription="whiteboard"
      {...handlers}
    >
      <g
        transform={`translate(${-camera.x * camera.zoom} ${-camera.y * camera.zoom}) scale(${camera.zoom})`}
      >
        {order.map((id) => (
          <ShapeView key={id} store={store} id={id} />
        ))}
        {children}
      </g>
    </svg>
  );
}
