import { UndoManager } from '@trazo/crdt';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { t } from '../i18n';
import { loadIdentity, syncUrl } from '../sync/identity';
import type { SyncStatus } from '../sync/client';
import type { PresenceFields, PresenceStore } from '../sync/presence';
import type { Recovery } from '../sync/useSync';
import { useSync } from '../sync/useSync';
import type { Access } from './access';
import { forgetAccess, loadLinks, rememberLinks, resolveAccess, storeAccess } from './access';
import type { BoardInfo } from '../api/boards';
import { deleteBoard, getBoard, rotateLinks } from '../api/boards';
import { SharePanel } from './SharePanel';
import type { Camera } from './camera';
import { DEFAULT_CAMERA, applyWheel, panBy, zoomAt, zoomToFit } from './camera';
import { Canvas } from './Canvas';
import type { Target } from './interaction';
import { Interaction, TOOLS } from './interaction';
import { TOOL_KEYS, commandFor, isControl, isTypingTarget } from './keymap';
import { describePeers, describeSelection } from './announce';
import { ShortcutSheet } from './ShortcutSheet';
import { cryptoRandom, newReplicaId } from './replica';
import { download, exportSvg, svgToPng } from './exporter';
import { RemotePresence } from './RemotePresence';
import { StylePanel } from './StylePanel';
import { SelectionOverlay } from './SelectionOverlay';
import { StatusBadge, StatusBanner } from './StatusBadge';
import type { BoardStore } from './store';
import { TextEditor } from './TextEditor';
import type { Handle } from './transform';
import { aabb, boundsOf } from './transform';
import type { Point } from './tools';
import { round, toBoard } from './tools';

/** What the pointer went down on, read from data attributes set by the renderers. */
function targetOf(el: EventTarget | null): Target {
  if (!(el instanceof Element)) return { kind: 'canvas' };
  const handle = el.closest('[data-handle]')?.getAttribute('data-handle');
  if (handle) return { kind: 'handle', handle: handle as Handle | 'rotate' };
  const id = el.closest('[data-shape-id]')?.getAttribute('data-shape-id');
  return id ? { kind: 'shape', id } : { kind: 'canvas' };
}

export function BoardPage({ boardId }: { readonly boardId: string }) {
  const [access, setAccess] = useState(() => resolveAccess(boardId, location, localStorage));
  const identity = useMemo(() => loadIdentity(localStorage, cryptoRandom), []);
  const { store, status, live, recovery } = useSync({
    url: syncUrl(location, import.meta.env.VITE_SYNC_URL as string | undefined),
    boardId,
    token: access?.token,
    identity,
    newReplicaId,
    random: cryptoRandom,
  });
  // The stored edit link was revoked (its links were changed) but this device
  // also holds a view link: carry on with that one.
  // (Updating state while rendering is React's pattern for state derived from a change.)
  if (status.kind === 'error' && status.code === 'BAD_TOKEN' && access?.fallback) {
    const fallback = access.fallback;
    storeAccess(boardId, fallback, localStorage);
    setAccess(fallback);
  }
  if (!access) {
    return (
      <p className="board-message" role="alert">
        {t.missingToken}
      </p>
    );
  }
  if (status.kind === 'error' && status.code === 'TOO_FAR_BEHIND' && recovery) {
    return <RecoveryDialog recovery={recovery} />;
  }
  if (!store || !live) {
    return (
      <p className="board-message" role="status">
        {t.loading}
      </p>
    );
  }
  return (
    <BoardView
      boardId={boardId}
      access={access}
      store={store}
      status={status}
      role={access.role}
      presence={live.presence}
      updatePresence={live.updatePresence}
      forget={live.forget}
    />
  );
}

function RecoveryDialog({ recovery }: { readonly recovery: Recovery }) {
  const unsent = recovery.unsent();
  return (
    <div className="board-message recovery" role="alertdialog" aria-labelledby="recovery-title">
      <h1 id="recovery-title">{t.recovery.title}</h1>
      <p>{t.recovery.body(unsent)}</p>
      <div className="row">
        {unsent > 0 && (
          <button
            onClick={() => {
              recovery.download();
            }}
          >
            {t.recovery.download}
          </button>
        )}
        <button
          onClick={() => {
            void recovery.startOver();
          }}
        >
          {t.recovery.reload}
        </button>
      </div>
    </div>
  );
}

interface BoardViewProps {
  readonly boardId: string;
  readonly access: Access;
  readonly forget: () => Promise<void>;
  readonly store: BoardStore;
  readonly status: SyncStatus;
  readonly role: 'edit' | 'view';
  readonly presence: PresenceStore;
  readonly updatePresence: (fields: PresenceFields) => void;
}

function BoardView({
  boardId,
  access,
  forget,
  store,
  status,
  role,
  presence,
  updatePresence,
}: BoardViewProps) {
  const interaction = useMemo(() => new Interaction(store, { tool: 'rect' }), [store]);
  useEffect(() => {
    interaction.attach();
    return () => {
      interaction.dispose();
    };
  }, [interaction]);
  const ui = useSyncExternalStore(interaction.subscribe, interaction.getState);
  useEffect(() => {
    updatePresence({ selection: ui.selection });
  }, [ui.selection, updatePresence]);
  useEffect(() => {
    updatePresence({ typing: ui.editing });
  }, [ui.editing, updatePresence]);

  const undo = useMemo(() => new UndoManager(store.doc), [store]);
  useEffect(() => {
    undo.attach();
    return () => {
      undo.dispose();
    };
  }, [undo]);
  const history = useSyncExternalStore(
    (l) => undo.onChange(l),
    () => (undo.canUndo ? 1 : 0) + (undo.canRedo ? 2 : 0),
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [boardInfo, setBoardInfo] = useState<BoardInfo | undefined>(undefined);
  useEffect(() => {
    if (!shareOpen) return;
    let cancelled = false;
    getBoard(boardId, access.token).then(
      (info) => {
        if (!cancelled) setBoardInfo(info);
      },
      () => undefined, // offline: the panel works without it
    );
    return () => {
      cancelled = true;
    };
  }, [shareOpen, boardId, access.token]);

  // Live region for screen readers (PLAN §8.6): selection changes, joins and leaves.
  const selectionSaid = useMemo(
    () =>
      describeSelection(
        ui.selection.map((id) => store.getShape(id)).filter((s) => s !== undefined),
      ),
    [ui.selection, store],
  );
  const [peersSaid, setPeersSaid] = useState('');
  useEffect(() => {
    let before = presence.getPeers();
    return presence.subscribe(() => {
      const after = presence.getPeers();
      const said = describePeers(before, after);
      before = after;
      if (said.length > 0) setPeersSaid(said.join('. '));
    });
  }, [presence]);
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => {
      setNotice(null);
    }, 4000);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  const runHistory = useCallback(
    (kind: 'undo' | 'redo') => {
      if (!interaction.canEdit) return;
      interaction.cancel();
      const result = kind === 'undo' ? undo.undo() : undo.redo();
      if (result.skipped > 0) setNotice(t.undoSkipped(result.skipped));
    },
    [interaction, undo],
  );

  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const pan = useRef<Point | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [grabbing, setGrabbing] = useState(false);
  const cameraRef = useRef(camera);
  useLayoutEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  // Own ops restored from the outbox may wait for the server first (Doc.bufferedOwn).
  const waiting = useSyncExternalStore(
    (l) => store.doc.onChange(l),
    () => store.doc.bufferedOwn > 0,
  );
  const canEdit = role === 'edit' && status.kind !== 'error' && !waiting;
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
    /** Pans so that a shape picked with the keyboard is on screen. */
    const revealShape = (id: string) => {
      const shape = store.getShape(id);
      const rect = svgRef.current?.getBoundingClientRect();
      if (!shape || !rect) return;
      const b = boundsOf(shape);
      const c = cameraRef.current;
      const left = (b.x - c.x) * c.zoom;
      const top = (b.y - c.y) * c.zoom;
      const inside =
        left >= 0 &&
        top >= 0 &&
        left + b.w * c.zoom <= rect.width &&
        top + b.h * c.zoom <= rect.height;
      if (inside) return;
      setCamera({
        ...c,
        x: b.x + b.w / 2 - rect.width / 2 / c.zoom,
        y: b.y + b.h / 2 - rect.height / 2 / c.zoom,
      });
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
      if (command.kind === 'cycle') {
        // Only while the board has the focus; past the last shape Tab moves on.
        if (document.activeElement !== svgRef.current) return;
        const id = interaction.cycle(command.back);
        if (id === null) return;
        e.preventDefault();
        revealShape(id);
        return;
      }
      if (command.kind === 'edit' && isControl(e.target)) return; // Enter on a button
      e.preventDefault();
      switch (command.kind) {
        case 'help':
          setHelpOpen(true);
          break;
        case 'tool':
          if (canEdit || command.tool === 'select' || command.tool === 'hand') {
            interaction.setTool(command.tool);
          }
          break;
        case 'delete':
          interaction.deleteSelection();
          break;
        case 'undo':
        case 'redo':
          runHistory(command.kind);
          break;
        case 'edit':
          if (interaction.getState().selection.length > 0) interaction.editSelection();
          else if (canEdit) {
            const c = viewport();
            interaction.insertAt(toBoard(c, { x: 0, y: 0 }, cameraRef.current));
          }
          break;
        case 'duplicate':
          interaction.duplicate();
          break;
        case 'arrange':
          interaction.arrange(command.command);
          break;
        case 'selectAll':
          interaction.selectAll();
          break;
        case 'escape':
          if (interaction.getState().gesture) interaction.cancel();
          else if (interaction.getState().editing) interaction.stopEditing();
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
    // Clipboard events carry the data without asking for clipboard permissions.
    const onCopy = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target) || !e.clipboardData) return;
      const text = e.type === 'cut' ? interaction.cut() : interaction.copy();
      if (text === null) return;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target) || !e.clipboardData) return;
      const text = e.clipboardData.getData('text/plain');
      e.preventDefault();
      if (!interaction.paste(text)) setNotice(t.pasteFailed);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, [interaction, store, canEdit, runHistory]);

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
    const p = boardPoint(e.clientX, e.clientY);
    updatePresence({ cursor: { x: round(p.x), y: round(p.y) } });
    interaction.move(p, mods(e));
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

  const exportAs = (format: 'svg' | 'png') => {
    const exported = exportSvg(interaction.exportShapes());
    if (!exported) {
      setNotice(t.nothingToExport);
      return;
    }
    const name = `trazo-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'svg') {
      download(new Blob([exported.svg], { type: 'image/svg+xml' }), `${name}.svg`);
      return;
    }
    svgToPng(exported).then(
      (blob) => {
        download(blob, `${name}.png`);
      },
      () => {
        setNotice(t.errors.generic);
      },
    );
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
        {canEdit && (
          <div className="toolbar" role="group" aria-label={t.undo}>
            <button
              title={`${t.undo} (Ctrl+Z)`}
              disabled={(history & 1) === 0}
              onClick={() => {
                runHistory('undo');
              }}
            >
              {t.undo}
            </button>
            <button
              title={`${t.redo} (Ctrl+Shift+Z)`}
              disabled={(history & 2) === 0}
              onClick={() => {
                runHistory('redo');
              }}
            >
              {t.redo}
            </button>
          </div>
        )}
        {!canEdit && <span>{t.errors.READ_ONLY}</span>}
        <span className="spacer" />
        <div className="toolbar" role="group" aria-label={t.exportLabel}>
          {(['svg', 'png'] as const).map((format) => (
            <button
              key={format}
              title={t.exportHint(ui.selection.length > 0)}
              onClick={() => {
                exportAs(format);
              }}
            >
              {format === 'svg' ? t.exportSvg : t.exportPng}
            </button>
          ))}
        </div>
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
        <button
          onClick={() => {
            setShareOpen(true);
          }}
        >
          {t.share.open}
        </button>
        <button
          aria-label={t.shortcuts.open}
          title={`${t.shortcuts.open} (?)`}
          onClick={() => {
            setHelpOpen(true);
          }}
        >
          ?
        </button>
        <StatusBadge status={status} />
      </header>
      <StatusBanner status={status} />
      {shareOpen && (
        <SharePanel
          boardId={boardId}
          access={access}
          viewUrl={loadLinks(boardId, localStorage)?.viewUrl}
          actions={{
            info: boardInfo,
            rotate: () => rotateLinks(boardId, access.token),
            remove: async () => {
              await deleteBoard(boardId, access.token);
              await forget();
              forgetAccess(boardId, localStorage);
            },
          }}
          onRotated={(links) => {
            storeAccess(boardId, { role: 'edit', token: links.editToken }, localStorage);
            rememberLinks(boardId, links, localStorage);
            location.reload(); // reconnect with the new link
          }}
          onRemoved={() => {
            location.assign('/');
          }}
          onClose={() => {
            setShareOpen(false);
          }}
        />
      )}
      {helpOpen && (
        <ShortcutSheet
          onClose={() => {
            setHelpOpen(false);
          }}
        />
      )}
      <div className="visually-hidden" role="status" aria-live="polite">
        {selectionSaid}
      </div>
      <div className="visually-hidden" role="status" aria-live="polite">
        {peersSaid}
      </div>
      {canEdit && ui.selection.length > 0 && ui.editing === null && ui.gesture === null && (
        <StylePanel
          store={store}
          selection={ui.selection}
          onStyle={(values) => {
            interaction.setStyle(values);
          }}
          onArrange={(command) => {
            interaction.arrange(command);
          }}
          onDuplicate={() => {
            interaction.duplicate();
          }}
          onDelete={() => {
            interaction.deleteSelection();
          }}
        />
      )}
      <div className="notice" role="status" aria-live="polite">
        {notice}
      </div>
      <Canvas
        store={store}
        camera={camera}
        svgRef={svgRef}
        cursor={cursor}
        editing={ui.editing}
        onDoubleClick={(e) => {
          // Pointer capture retargets click events to the <svg>: hit-test the point instead.
          const target = targetOf(document.elementFromPoint(e.clientX, e.clientY));
          if (target.kind === 'shape') interaction.edit(target.id);
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={() => {
          updatePresence({ cursor: null });
        }}
      >
        <RemotePresence store={store} presence={presence} zoom={camera.zoom} />
        <SelectionOverlay
          frame={ui.frame}
          draft={ui.draft}
          marquee={ui.marquee}
          zoom={camera.zoom}
          showHandles={
            canEdit && ui.editing === null && (ui.gesture === null || ui.gesture === 'marquee')
          }
        />
        {ui.editing !== null && (
          <TextEditor
            key={ui.editing}
            store={store}
            id={ui.editing}
            onDone={() => {
              interaction.stopEditing();
            }}
          />
        )}
      </Canvas>
    </div>
  );
}
