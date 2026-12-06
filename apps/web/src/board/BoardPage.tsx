import { Doc } from '@trazo/crdt';
import { useMemo, useRef, useState } from 'react';
import { t } from '../i18n/en';
import { loadIdentity, syncUrl } from '../sync/identity';
import { useSync } from '../sync/useSync';
import { resolveAccess } from './access';
import type { Camera } from './Canvas';
import { Canvas } from './Canvas';
import { cryptoRandom, newReplicaId } from './replica';
import { StatusBadge } from './StatusBadge';
import type { Box, Point } from './tools';
import { boxFromDrag, round, toBoard } from './tools';

type Tool = 'select' | 'rect' | 'ellipse';
const TOOLS: readonly Tool[] = ['select', 'rect', 'ellipse'];
const CAMERA: Camera = { x: 0, y: 0, zoom: 1 };
const MIN_SIZE = 3;

export function BoardPage({ boardId }: { readonly boardId: string }) {
  const access = useMemo(() => resolveAccess(boardId, location, localStorage), [boardId]);
  const identity = useMemo(() => loadIdentity(localStorage, cryptoRandom), []);
  const { store, status } = useSync({
    url: syncUrl(location, import.meta.env.VITE_SYNC_URL as string | undefined),
    boardId,
    token: access?.token,
    identity,
    createDoc: () => new Doc({ replicaId: newReplicaId(), random: cryptoRandom }),
    random: cryptoRandom,
  });

  const [tool, setTool] = useState<Tool>('rect');
  const [draft, setDraft] = useState<Box | null>(null);
  const start = useRef<Point | null>(null);

  if (!access) {
    return (
      <p className="board-message" role="alert">
        {t.missingToken}
      </p>
    );
  }
  const canEdit = access.role === 'edit' && status.kind !== 'error';

  const pointer = (e: React.PointerEvent<SVGSVGElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return toBoard({ x: e.clientX, y: e.clientY }, { x: rect.left, y: rect.top }, CAMERA);
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!canEdit || tool === 'select' || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = pointer(e);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (start.current) setDraft(boxFromDrag(start.current, pointer(e), e.shiftKey));
  };
  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!start.current || tool === 'select') return;
    const box = boxFromDrag(start.current, pointer(e), e.shiftKey);
    start.current = null;
    setDraft(null);
    if (box.w < MIN_SIZE || box.h < MIN_SIZE) return;
    store.doc.create(tool, {
      x: round(box.x),
      y: round(box.y),
      w: round(box.w),
      h: round(box.h),
      fill: 'transparent',
      stroke: '#3157d5',
      strokeWidth: 2,
    });
  };

  return (
    <div className="board">
      <header className="board-bar">
        {canEdit ? (
          <div className="toolbar" role="toolbar" aria-label="Tools">
            {TOOLS.map((name) => (
              <button
                key={name}
                aria-pressed={tool === name}
                onClick={() => {
                  setTool(name);
                }}
              >
                {t.tools[name]}
              </button>
            ))}
          </div>
        ) : (
          <span>{t.errors.READ_ONLY}</span>
        )}
        <span className="spacer" />
        <StatusBadge status={status} />
      </header>
      <Canvas
        store={store}
        camera={CAMERA}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        {draft &&
          tool !== 'select' &&
          (tool === 'ellipse' ? (
            <ellipse
              className="draft"
              cx={draft.x + draft.w / 2}
              cy={draft.y + draft.h / 2}
              rx={draft.w / 2}
              ry={draft.h / 2}
              fill="none"
              stroke="currentColor"
              strokeDasharray="4 4"
            />
          ) : (
            <rect
              className="draft"
              x={draft.x}
              y={draft.y}
              width={draft.w}
              height={draft.h}
              fill="none"
              stroke="currentColor"
              strokeDasharray="4 4"
            />
          ))}
      </Canvas>
    </div>
  );
}
