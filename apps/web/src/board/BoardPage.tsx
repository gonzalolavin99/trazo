import { Doc } from '@trazo/crdt';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { t } from '../i18n/en';
import { loadIdentity, syncUrl } from '../sync/identity';
import { useSync } from '../sync/useSync';
import { resolveAccess } from './access';
import type { Camera } from './camera';
import { DEFAULT_CAMERA, applyWheel, panBy, zoomAt, zoomToFit } from './camera';
import { Canvas } from './Canvas';
import type { Target } from './interaction';
import { Interaction, TOOLS } from './interaction';
import { TOOL_KEYS, commandFor, isTypingTarget } from './keymap';
import { cryptoRandom, newReplicaId } from './replica';
import { SelectionOverlay } from './SelectionOverlay';
import { StatusBadge } from './StatusBadge';
import type { Handle } from './transform';
import { aabb, boundsOf } from './transform';
import type { Point } from './tools';
import { toBoard } from './tools';

/** What the pointer went down on, read from data attributes set by the renderers. */
function targetOf(el: EventTarget | null): Target {
  if (!(el instanceof Element)) return { kind: 'canvas' };
  const handle = el.closest('[data-handle]')?.getAttribute('data-handle');
  if (handle) return { kind: 'handle', handle: handle as Handle | 'rotate' };
  const id = el.closest('[data-shape-id]')?.getAttribute('data-shape-id');
  return id ? { kind: 'shape', id } : { kind: 'canvas' };
}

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

  const interaction = useMemo(() => new Interaction(store, { tool: 'rect' }), [store]);
  useEffect(
    () => () => {
      interaction.dispose();
    },
    [interaction],
  );
  const ui = useSyncExternalStore(interaction.subscribe, interaction.getState);

  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const pan = useRef<Point | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [grabbing, setGrabbing] = useState(false);
  const cameraRef = useRef(camera);
  useLayoutEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  const canEdit = access?.role === 'edit' && status.kind !== 'error';
  useEffect(() => {
    interaction.setCanEdit(canEdit);
  }, [interaction, canEdit]);

  const screenPoint = (clientX: number, clientY: number): Point => {
    const rect = svgRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  };
  const boardPoint = (clientX: number, clientY: number): Point =>
    toBoard(screenPoint(clientX, clientY), { x: 0, y: 0 }, cameraRef.current);

  // Wheel needs a non-passive listener to stop the page from scrolling or zooming.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = screenPoint(e.clientX, e.clientY);
      setCamera((c) => applyWheel(c, e, at));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      svg.removeEventListener('wheel', onWheel);
    };
  });

  useEffect(() => {
    const viewport = (): Point => {
      const rect = svgRef.current?.getBoundingClientRect();
      return { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 };
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === ' ') {
        setSpaceHeld(true);
        e.preventDefault();
        return;
      }
      const command = commandFor(e);
      if (!command) return;
      e.preventDefault();
      switch (command.kind) {
        case 'tool':
          if (canEdit || command.tool === 'select' || command.tool === 'hand') {
            interaction.setTool(command.tool);
          }
          break;
        case 'delete':
          interaction.deleteSelection();
          break;
        case 'selectAll':
          interaction.selectAll();
          break;
        case 'escape':
          if (interaction.getState().gesture) interaction.cancel();
          else interaction.select([]);
          break;
        case 'nudge':
          interaction.nudge(command.dx, command.dy);
          break;
        case 'zoom':
          setCamera((c) => zoomAt(c, viewport(), command.factor));
          break;
        case 'zoomReset':
          setCamera((c) => zoomAt(c, viewport(), 1 / c.zoom));
          break;
        case 'zoomFit': {
          const shapes = store
            .getOrder()
            .map((id) => store.getShape(id))
            .filter((s) => s !== undefined);
          const rect = svgRef.current?.getBoundingClientRect();
          if (shapes.length === 0 || !rect) break;
          const corners = shapes.flatMap((s) => {
            const b = boundsOf(s);
            return [
              { x: b.x, y: b.y },
              { x: b.x + b.w, y: b.y + b.h },
            ];
          });
          setCamera(zoomToFit(aabb(corners), { w: rect.width, h: rect.height }));
          break;
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [interaction, store, canEdit]);

  if (!access) {
    return (
      <p className="board-message" role="alert">
        {t.missingToken}
      </p>
    );
  }

  const panning = ui.tool === 'hand' || spaceHeld;
  const mods = (e: React.PointerEvent) => ({ shift: e.shiftKey, alt: e.altKey });

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button === 1 || (e.button === 0 && panning)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      pan.current = { x: e.clientX, y: e.clientY };
      setGrabbing(true);
      return;
    }
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    interaction.down(boardPoint(e.clientX, e.clientY), targetOf(e.target), mods(e));
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const from = pan.current;
    if (from) {
      pan.current = { x: e.clientX, y: e.clientY };
      setCamera((c) => panBy(c, e.clientX - from.x, e.clientY - from.y));
      return;
    }
    interaction.move(boardPoint(e.clientX, e.clientY), mods(e));
  };
  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (pan.current) {
      pan.current = null;
      setGrabbing(false);
      return;
    }
    interaction.up(boardPoint(e.clientX, e.clientY), mods(e));
  };
  const onPointerCancel = () => {
    pan.current = null;
    setGrabbing(false);
    interaction.cancel();
  };

  const tools = canEdit ? TOOLS : TOOLS.filter((x) => x === 'select' || x === 'hand');
  const cursor = grabbing
    ? 'grabbing'
    : panning
      ? 'grab'
      : ui.tool === 'select'
        ? 'default'
        : 'crosshair';

  return (
    <div className="board">
      <header className="board-bar">
        <div className="toolbar" role="toolbar" aria-label={t.toolbar}>
          {tools.map((name) => (
            <button
              key={name}
              aria-pressed={ui.tool === name}
              title={`${t.tools[name]} (${TOOL_KEYS[name]})`}
              onClick={() => {
                interaction.setTool(name);
              }}
            >
              {t.tools[name]}
            </button>
          ))}
        </div>
        {!canEdit && <span>{t.errors.READ_ONLY}</span>}
        <span className="spacer" />
        <button
          className="zoom"
          title={t.zoomReset}
          onClick={() => {
            const rect = svgRef.current?.getBoundingClientRect();
            const center = { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 };
            setCamera((c) => zoomAt(c, center, 1 / c.zoom));
          }}
        >
          {Math.round(camera.zoom * 100)}%
        </button>
        <StatusBadge status={status} />
      </header>
      <Canvas
        store={store}
        camera={camera}
        svgRef={svgRef}
        cursor={cursor}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <SelectionOverlay
          frame={ui.frame}
          draft={ui.draft}
          marquee={ui.marquee}
          zoom={camera.zoom}
          showHandles={canEdit && (ui.gesture === null || ui.gesture === 'marquee')}
        />
      </Canvas>
    </div>
  );
}
