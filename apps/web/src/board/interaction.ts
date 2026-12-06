/**
 * Pointer and keyboard editing on the board (TZ-16), outside React so it can
 * be tested without a DOM. Input arrives in board coordinates; output is ops
 * on the doc (one transaction per gesture) plus a small observable state
 * (tool, selection, frame, draft, marquee) that the overlay renders.
 *
 * While a gesture runs, shapes are drawn from `BoardStore.setPreview`, so a
 * drag sends one set of ops when it ends instead of one per pointer move.
 */
import type { Json, ShapeId, ShapeState } from '@trazo/crdt';
import type { BoardStore } from './store';
import type { Box, Point } from './tools';
import { boxFromDrag, round } from './tools';
import type { Frame, Handle, Patch, Resize } from './transform';
import {
  boundsOf,
  centerOf,
  intersects,
  resizeFrame,
  resizePatch,
  rotatePatch,
  selectionFrame,
  snapDelta,
  sweep,
  translatePatch,
} from './transform';

export type Tool = 'select' | 'hand' | 'rect' | 'ellipse' | 'line' | 'text' | 'sticky';
export const TOOLS: readonly Tool[] = [
  'select',
  'hand',
  'rect',
  'ellipse',
  'line',
  'text',
  'sticky',
];

type CreateTool = 'rect' | 'ellipse' | 'line' | 'text' | 'sticky';

/** Shapes whose text is edited in place (double-click or Enter). */
export const TEXT_TYPES: ReadonlySet<string> = new Set(['text', 'sticky']);

export interface Modifiers {
  readonly shift?: boolean;
  readonly alt?: boolean;
}

export type Target =
  | { readonly kind: 'canvas' }
  | { readonly kind: 'shape'; readonly id: ShapeId }
  | { readonly kind: 'handle'; readonly handle: Handle | 'rotate' };

export type Draft =
  | { readonly tool: 'rect' | 'ellipse' | 'text' | 'sticky'; readonly box: Box }
  | { readonly tool: 'line'; readonly a: Point; readonly b: Point };

export interface InteractionState {
  readonly tool: Tool;
  readonly selection: readonly ShapeId[];
  /** Frame around the selection as currently drawn (preview included). */
  readonly frame: Frame | null;
  readonly draft: Draft | null;
  readonly marquee: Box | null;
  /** The gesture in progress, for cursors. */
  readonly gesture: Gesture['kind'] | null;
  /** Shape whose text is being edited. */
  readonly editing: ShapeId | null;
}

type Gesture =
  | { kind: 'create'; tool: CreateTool; start: Point }
  | { kind: 'move'; start: Point; ids: readonly ShapeId[]; moved: boolean }
  | { kind: 'marquee'; start: Point; base: readonly ShapeId[] }
  | { kind: 'resize'; handle: Handle; from: Frame; ids: readonly ShapeId[] }
  | { kind: 'rotate'; start: Point; from: Frame; ids: readonly ShapeId[] };

/** Smallest shape a drag creates; shorter drags are treated as clicks. */
export const MIN_CREATE_SIZE = 3;

export const DEFAULT_STYLE: Readonly<Record<string, Json>> = {
  fill: 'transparent',
  stroke: '#3157d5',
  strokeWidth: 2,
};

export class Interaction {
  readonly #store: BoardStore;
  readonly #listeners = new Set<() => void>();
  #state: InteractionState = {
    tool: 'select',
    selection: [],
    frame: null,
    draft: null,
    marquee: null,
    gesture: null,
    editing: null,
  };
  #gesture: Gesture | null = null;
  #canEdit = true;
  #unsubscribe: (() => void) | undefined;

  constructor(store: BoardStore, options: { tool?: Tool } = {}) {
    this.#store = store;
    if (options.tool) this.#state = { ...this.#state, tool: options.tool };
    this.attach();
  }

  /** (Re)subscribes to the doc; idempotent, pairs with {@link dispose} (React StrictMode). */
  attach(): void {
    // Remote edits move or delete selected shapes: keep the frame in step.
    this.#unsubscribe ??= this.#store.doc.onChange((event) => {
      if (this.#state.selection.some((id) => event.shapes.has(id))) this.#refresh();
    });
    this.#refresh();
  }

  dispose(): void {
    this.cancel();
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  // Stable identities for useSyncExternalStore.
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getState = (): InteractionState => this.#state;

  setCanEdit(value: boolean): void {
    if (value === this.#canEdit) return;
    this.#canEdit = value;
    if (!value) this.cancel();
  }

  get canEdit(): boolean {
    return this.#canEdit;
  }

  setTool(tool: Tool): void {
    this.cancel();
    this.stopEditing();
    this.#update({ tool, ...(tool === 'select' ? {} : { selection: [] }) });
  }

  // ───────────────────────────── pointer ─────────────────────────────

  down(p: Point, target: Target, mods: Modifiers = {}): void {
    if (this.#gesture) this.cancel();
    if (
      this.#state.editing !== null &&
      !(target.kind === 'shape' && target.id === this.#state.editing)
    ) {
      this.stopEditing();
    }
    const { tool } = this.#state;
    if (tool === 'hand') return;
    if (tool !== 'select') {
      if (!this.#canEdit) return;
      this.#begin({ kind: 'create', tool, start: p });
      return;
    }
    switch (target.kind) {
      case 'handle': {
        const from = this.#state.frame;
        const ids = this.#visibleSelection();
        if (!from || ids.length === 0 || !this.#canEdit) return;
        this.#begin(
          target.handle === 'rotate'
            ? { kind: 'rotate', start: p, from, ids }
            : { kind: 'resize', handle: target.handle, from, ids },
        );
        return;
      }
      case 'shape': {
        const selected = this.#state.selection.includes(target.id);
        if (mods.shift) {
          this.select(
            selected
              ? this.#state.selection.filter((id) => id !== target.id)
              : [...this.#state.selection, target.id],
          );
          return;
        }
        if (!selected) this.select([target.id]);
        if (this.#canEdit) {
          this.#begin({ kind: 'move', start: p, ids: this.#visibleSelection(), moved: false });
        }
        return;
      }
      case 'canvas': {
        const base = mods.shift ? this.#state.selection : [];
        if (!mods.shift) this.select([]);
        this.#begin({ kind: 'marquee', start: p, base });
        return;
      }
    }
  }

  move(p: Point, mods: Modifiers = {}): void {
    const g = this.#gesture;
    if (!g) return;
    switch (g.kind) {
      case 'create':
        this.#update({ draft: draftOf(g.tool, g.start, p, mods.shift === true) });
        return;
      case 'move': {
        let dx = p.x - g.start.x;
        let dy = p.y - g.start.y;
        if (mods.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        g.moved = dx !== 0 || dy !== 0;
        this.#preview(g.ids, (s) => translatePatch(s, dx, dy));
        return;
      }
      case 'marquee': {
        const box = boxFromDrag(g.start, p);
        const hit = this.#store.doc
          .shapeIds()
          .filter((id) => this.#store.doc.isVisible(id))
          .filter((id) => {
            const shape = this.#store.doc.getShape(id);
            return shape !== undefined && intersects(boundsOf(shape), box);
          });
        this.#update({ marquee: box });
        this.select([...new Set([...g.base, ...hit])]);
        return;
      }
      case 'resize': {
        const r: Resize = resizeFrame(g.from, g.handle, p, {
          keepRatio: mods.shift === true,
          fromCenter: mods.alt === true,
        });
        this.#preview(g.ids, (s) => resizePatch(s, r));
        return;
      }
      case 'rotate': {
        const center = centerOf(g.from);
        let delta = sweep(center, g.start, p);
        if (mods.shift) delta = snapDelta(g.from.rotation, delta);
        this.#preview(g.ids, (s) => rotatePatch(s, center, delta));
        return;
      }
    }
  }

  up(p: Point, mods: Modifiers = {}): void {
    const g = this.#gesture;
    if (!g) return;
    this.move(p, mods);
    this.#gesture = null;
    if (g.kind === 'create') {
      const draft = this.#state.draft;
      this.#update({ draft: null, gesture: null });
      const id = draft ? this.#create(draft) : undefined;
      if (id) {
        this.#update({ tool: 'select' });
        this.select([id]);
        if (g.tool === 'text' || g.tool === 'sticky') this.edit(id);
      }
      return;
    }
    if (g.kind === 'marquee') {
      this.#update({ marquee: null, gesture: null });
      return;
    }
    this.#commitPreview(g.kind !== 'move' || g.moved);
  }

  /** Abandons the gesture in progress; nothing is written. */
  cancel(): void {
    if (!this.#gesture) return;
    this.#gesture = null;
    this.#store.setPreview(new Map());
    this.#update({ draft: null, marquee: null, gesture: null });
    this.#refresh();
  }

  // ───────────────────────────── commands ─────────────────────────────

  /** Starts editing a text or sticky shape in place. */
  edit(id: ShapeId): void {
    const shape = this.#store.doc.getShape(id);
    if (!this.#canEdit || !shape || !TEXT_TYPES.has(shape.type) || !this.#store.doc.isVisible(id)) {
      return;
    }
    this.cancel();
    this.#update({ editing: id, tool: 'select' });
    this.select([id]);
  }

  /** Leaves text editing; an empty text shape is removed (sticky notes stay). */
  stopEditing(): void {
    const id = this.#state.editing;
    if (id === null) return;
    this.#update({ editing: null });
    const doc = this.#store.doc;
    const shape = doc.getShape(id);
    if (shape?.type === 'text' && doc.isVisible(id) && doc.getText(id).trim() === '') {
      doc.delete(id);
    }
  }

  /** Enter on a single selected text or sticky shape. */
  editSelection(): void {
    const [only, ...rest] = this.#visibleSelection();
    if (only !== undefined && rest.length === 0) this.edit(only);
  }

  select(ids: readonly ShapeId[]): void {
    const same =
      ids.length === this.#state.selection.length &&
      ids.every((id, i) => id === this.#state.selection[i]);
    if (same) return;
    this.#update({ selection: ids });
    this.#refresh();
  }

  selectAll(): void {
    this.select(this.#store.getOrder());
  }

  deleteSelection(): void {
    const ids = this.#visibleSelection();
    if (!this.#canEdit || ids.length === 0) return;
    this.cancel();
    const doc = this.#store.doc;
    doc.transact(() => {
      for (const id of ids) doc.delete(id);
    });
    this.select([]);
  }

  /** Moves the selection by (dx, dy) board units (arrow keys). */
  nudge(dx: number, dy: number): void {
    const ids = this.#visibleSelection();
    if (!this.#canEdit || ids.length === 0 || this.#gesture) return;
    this.#write(ids, (s) => translatePatch(s, dx, dy));
  }

  // ───────────────────────────── internals ─────────────────────────────

  #begin(gesture: Gesture): void {
    this.#gesture = gesture;
    this.#update({ gesture: gesture.kind });
  }

  #visibleSelection(): ShapeId[] {
    const doc = this.#store.doc;
    return this.#state.selection.filter((id) => doc.hasShape(id) && doc.isVisible(id));
  }

  #preview(ids: readonly ShapeId[], patch: (s: ShapeState) => Patch): void {
    const next = new Map<ShapeId, Patch>();
    for (const id of ids) {
      const shape = this.#store.doc.getShape(id);
      if (shape && this.#store.doc.isVisible(id)) next.set(id, patch(shape));
    }
    this.#store.setPreview(next);
    this.#refresh();
  }

  #commitPreview(write: boolean): void {
    const doc = this.#store.doc;
    const ids = this.#visibleSelection();
    const patches = new Map<ShapeId, Patch>();
    for (const id of ids) {
      const shape = this.#store.getShape(id);
      const base = doc.getShape(id);
      if (!shape || !base) continue;
      const changed: Record<string, number> = {};
      for (const [key, value] of Object.entries(shape.props)) {
        const before = base.props[key] ?? (key === 'rotation' ? 0 : undefined);
        if (typeof value === 'number' && before !== value) changed[key] = value;
      }
      if (Object.keys(changed).length > 0) patches.set(id, changed);
    }
    this.#store.setPreview(new Map());
    if (write && patches.size > 0) {
      doc.transact(() => {
        for (const [id, patch] of patches) doc.setMany(id, patch);
      });
    }
    this.#update({ gesture: null });
    this.#refresh();
  }

  #write(ids: readonly ShapeId[], patch: (s: ShapeState) => Patch): void {
    const doc = this.#store.doc;
    doc.transact(() => {
      for (const id of ids) {
        const shape = doc.getShape(id);
        if (shape) doc.setMany(id, patch(shape));
      }
    });
  }

  #create(draft: Draft): ShapeId | undefined {
    if (draft.tool === 'line') {
      if (Math.hypot(draft.b.x - draft.a.x, draft.b.y - draft.a.y) < MIN_CREATE_SIZE) return;
      return this.#store.doc.create('line', {
        x1: round(draft.a.x),
        y1: round(draft.a.y),
        x2: round(draft.b.x),
        y2: round(draft.b.y),
        stroke: DEFAULT_STYLE.stroke ?? '#3157d5',
        strokeWidth: 2,
      });
    }
    const { box } = draft;
    if (draft.tool === 'text' || draft.tool === 'sticky') {
      // A click (or a tiny drag) creates a default-sized shape: a sticky note
      // centered on the pointer, a text box starting at it.
      const small = box.w < MIN_CREATE_SIZE * 4 || box.h < MIN_CREATE_SIZE * 4;
      const sticky = draft.tool === 'sticky';
      const size = sticky ? STICKY_SIZE : TEXT_SIZE;
      const placed = small
        ? sticky
          ? { x: box.x - size.w / 2, y: box.y - size.h / 2, ...size }
          : { x: box.x, y: box.y - size.h / 2, ...size }
        : box;
      return this.#store.doc.create(draft.tool, {
        x: round(placed.x),
        y: round(placed.y),
        w: round(placed.w),
        h: round(placed.h),
        fontSize: 20,
        ...(draft.tool === 'sticky'
          ? STICKY_STYLE
          : { fill: 'transparent', stroke: 'transparent' }),
      });
    }
    if (box.w < MIN_CREATE_SIZE || box.h < MIN_CREATE_SIZE) return;
    return this.#store.doc.create(draft.tool, {
      x: round(box.x),
      y: round(box.y),
      w: round(box.w),
      h: round(box.h),
      ...DEFAULT_STYLE,
    });
  }

  /** Drops ids that no longer exist and recomputes the frame. */
  #refresh(): void {
    const visible = this.#visibleSelection();
    const shapes = visible
      .map((id) => this.#store.getShape(id))
      .filter((s): s is ShapeState => s !== undefined);
    const frame = selectionFrame(shapes);
    this.#update({
      ...(visible.length !== this.#state.selection.length ? { selection: visible } : {}),
      frame,
    });
  }

  #update(patch: Partial<InteractionState>): void {
    const changed = (Object.keys(patch) as (keyof InteractionState)[]).some(
      (k) => !Object.is(patch[k], this.#state[k]) && !sameFrame(patch[k], this.#state[k]),
    );
    if (!changed) return;
    this.#state = { ...this.#state, ...patch };
    this.#listeners.forEach((l) => {
      l();
    });
  }
}

const TEXT_SIZE = { w: 240, h: 32 } as const;
const STICKY_SIZE = { w: 200, h: 200 } as const;
const STICKY_STYLE = { fill: '#fde68a', stroke: 'transparent' } as const;

function draftOf(tool: CreateTool, a: Point, b: Point, shift: boolean): Draft {
  if (tool !== 'line') return { tool, box: boxFromDrag(a, b, shift) };
  if (!shift) return { tool, a, b };
  // Shift snaps lines to 45° steps.
  const angle = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return { tool, a, b: { x: a.x + Math.cos(angle) * length, y: a.y + Math.sin(angle) * length } };
}

function sameFrame(a: unknown, b: unknown): boolean {
  if (!isFrame(a) || !isFrame(b)) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.rotation === b.rotation;
}

function isFrame(v: unknown): v is Frame {
  return typeof v === 'object' && v !== null && 'rotation' in v && 'w' in v;
}
