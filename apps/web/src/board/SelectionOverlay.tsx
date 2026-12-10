import { t } from '../i18n/en';
import type { Frame } from './transform';
import { HANDLES, arrowHead, cornersOf, handlePoint, rotateHandlePoint } from './transform';
import type { Draft } from './interaction';
import type { Box } from './tools';

const HANDLE_PX = 8;
const ROTATE_OFFSET_PX = 24;

interface Props {
  readonly frame: Frame | null;
  readonly draft: Draft | null;
  readonly marquee: Box | null;
  readonly zoom: number;
  /** Handles are shown only to editors and when no gesture is running. */
  readonly showHandles: boolean;
}

/** Selection frame, resize/rotate handles, marquee and creation draft (board coordinates). */
export function SelectionOverlay({ frame, draft, marquee, zoom, showHandles }: Props) {
  const px = 1 / zoom;
  return (
    <g className="overlay">
      {draft && <DraftView draft={draft} px={px} />}
      {marquee && (
        <rect
          className="marquee"
          x={marquee.x}
          y={marquee.y}
          width={marquee.w}
          height={marquee.h}
          strokeWidth={px}
        />
      )}
      {frame && (
        <g className="selection">
          <polygon
            className="selection-frame"
            points={cornersOf(frame)
              .map((p) => `${p.x},${p.y}`)
              .join(' ')}
            strokeWidth={1.5 * px}
          />
          {showHandles && <Handles frame={frame} px={px} />}
        </g>
      )}
    </g>
  );
}

function Handles({ frame, px }: { readonly frame: Frame; readonly px: number }) {
  const size = HANDLE_PX * px;
  const top = handlePoint(frame, 'n');
  const knob = rotateHandlePoint(frame, ROTATE_OFFSET_PX * px);
  // Tiny shapes keep only the corner handles so they stay grabbable.
  const tiny = Math.min(frame.w, frame.h) / px < HANDLE_PX * 3;
  return (
    <>
      <line
        className="rotate-stem"
        x1={top.x}
        y1={top.y}
        x2={knob.x}
        y2={knob.y}
        strokeWidth={px}
      />
      <circle
        className="handle rotate"
        data-handle="rotate"
        cx={knob.x}
        cy={knob.y}
        r={size / 2 + px}
        strokeWidth={px}
      >
        {/* A tooltip, not aria-label: a pointer-only handle has no role to label. */}
        <title>{t.rotate}</title>
      </circle>
      {HANDLES.filter((h) => !tiny || h.length === 2).map((h) => {
        const p = handlePoint(frame, h);
        return (
          <rect
            key={h}
            className={`handle resize-${h}`}
            data-handle={h}
            x={p.x - size / 2}
            y={p.y - size / 2}
            width={size}
            height={size}
            strokeWidth={px}
            transform={frame.rotation ? `rotate(${frame.rotation} ${p.x} ${p.y})` : undefined}
          />
        );
      })}
    </>
  );
}

function DraftView({ draft, px }: { readonly draft: Draft; readonly px: number }) {
  const common = {
    className: 'draft',
    strokeWidth: 1.5 * px,
    strokeDasharray: `${4 * px} ${4 * px}`,
  };
  switch (draft.tool) {
    case 'line':
      return <line x1={draft.a.x} y1={draft.a.y} x2={draft.b.x} y2={draft.b.y} {...common} />;
    case 'arrow':
      return (
        <>
          {draft.targets.map((f, i) => (
            <polygon
              key={i}
              className="bind-target"
              points={cornersOf(f)
                .map((p) => `${p.x},${p.y}`)
                .join(' ')}
              strokeWidth={2 * px}
            />
          ))}
          <line x1={draft.a.x} y1={draft.a.y} x2={draft.b.x} y2={draft.b.y} {...common} />
          <polygon className="draft-head" points={arrowHead(draft.a, draft.b, 2 * px * 4)} />
        </>
      );
    case 'pen':
      return (
        <polyline
          className="draft-pen"
          points={draft.points.map((p) => `${p.x},${p.y}`).join(' ')}
          strokeWidth={2}
        />
      );
    case 'ellipse': {
      const b = draft.box;
      return (
        <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...common} />
      );
    }
    case 'rect':
    case 'text':
    case 'sticky':
    case 'frame': {
      const b = draft.box;
      return <rect x={b.x} y={b.y} width={b.w} height={b.h} {...common} />;
    }
  }
}
