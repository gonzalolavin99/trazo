/**
 * Pointer and keyboard editing on the board (TZ-16), outside React so it can
 * be tested without a DOM. Input arrives in board coordinates; output is ops
 * on the doc (one transaction per gesture) plus a small observable state
 * (tool, selection, frame, draft, marquee) that the overlay renders.
 *
 * While a gesture runs, shapes are drawn from `BoardStore.setPreview`, so a
 * drag sends one set of ops when it ends instead of one per pointer move.
 */
import type { Json, ShapeId, ShapeLookup, ShapeState } from '@trazo/crdt';
import { arrowEnds, parentFrameOf } from '@trazo/crdt';
import type { Arrange } from './arrange';
import { arrange } from './arrange';
import { parse, paste, serialize } from './clipboard';
import { anchorOf, bindTargetAt, childrenOf, frameAt, paintOrder, resolveShape } from './scene';
import { normalizeStroke, simplify } from './simplify';
import type { BoardStore } from './store';
import type { Box, Point } from './tools';
import { boxFromDrag, round } from './tools';
import type { Frame, Handle, Patch, Resize } from './transform';
import {
  boundsOf,
  centerOf,
  frameOf,
  intersects,
  resizeFrame,
  resizePatch,
  rotatePatch,
  selectionFrame,
  snapDelta,
  sweep,
  translatePatch,
} from './transform';

export type Tool =
  'select' | 'hand' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'pen' | 'text' | 'sticky' | 'frame';
export const TOOLS: readonly Tool[] = [
  'select',
  'hand',
  'rect',
  'ellipse',
  'line',
  'arrow',
  'pen',
  'text',
  'sticky',
  'frame',
];

type BoxTool = 'rect' | 'ellipse' | 'text' | 'sticky' | 'frame';
type CreateTool = BoxTool | 'line' | 'arrow';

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
  | { readonly tool: BoxTool; readonly box: Box }
  | { readonly tool: 'line'; readonly a: Point; readonly b: Point }
  | {
      readonly tool: 'arrow';
      /** Where the arrow is drawn (bound ends on their shapes' outlines). */
      readonly a: Point;
      readonly b: Point;
      readonly bindStart: ShapeId | null;
      readonly bindEnd: ShapeId | null;
      /** Frames of the shapes the ends snap to, for highlighting. */
      readonly targets: readonly Frame[];
    }
  | { readonly tool: 'pen'; readonly points: readonly Point[] };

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
  | { kind: 'draw'; points: Point[] }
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

/** Board units a freehand point may stray from the simplified stroke (RDP). */
export const PEN_TOLERANCE = 1;
const MAX_PATH_POINTS = 10_000;
/** Board units between a pasted copy and the original. */
export const PASTE_OFFSET = 16;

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
  #lastPaste = '';
  #pasteCount = 0;
  /** Shapes the current gesture previews (the selection plus frame children). */
  #moving: readonly ShapeId[] = [];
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
      // (Any change: a selected arrow follows the shapes it is bound to.)
      if (this.#state.selection.length > 0 && event.shapes.size > 0) this.#refresh();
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
      if (tool === 'pen') {
        this.#begin({ kind: 'draw', points: [p] });
        this.#update({ draft: { tool: 'pen', points: [p] } });
      } else {
        this.#begin({ kind: 'create', tool, start: p });
      }
      return;
    }
    switch (target.kind) {
      case 'handle': {
        const from = this.#state.frame;
        const ids = this.#visibleSelection();
        if (!from || ids.length === 0 || !this.#canEdit) return;
        this.#moving = ids;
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
          const ids = this.#withChildren(this.#visibleSelection());
          this.#moving = ids;
          this.#begin({ kind: 'move', start: p, ids, moved: false });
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
        this.#update({
          draft:
            g.tool === 'arrow'
              ? this.#arrowDraft(g.start, p, mods.shift === true)
              : draftOf(g.tool, g.start, p, mods.shift === true),
        });
        return;
      case 'draw': {
        const last = g.points[g.points.length - 1];
        if (last && Math.hypot(p.x - last.x, p.y - last.y) < PEN_TOLERANCE / 2) return;
        g.points.push(p);
        this.#update({ draft: { tool: 'pen', points: [...g.points] } });
        return;
      }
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
        const hit = this.#shapes()
          .filter((shape) => intersects(boundsOf(shape), box))
          .map((shape) => shape.id);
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
    if (g.kind === 'create' || g.kind === 'draw') {
      const draft = this.#state.draft;
      this.#update({ draft: null, gesture: null });
      const id = draft ? this.#create(draft) : undefined;
      if (id) {
        this.#update({ tool: 'select' });
        this.select([id]);
        if (g.kind === 'create' && (g.tool === 'text' || g.tool === 'sticky')) this.edit(id);
      }
      return;
    }
    if (g.kind === 'marquee') {
      this.#update({ marquee: null, gesture: null });
      return;
    }
    this.#commitPreview(g.kind !== 'move' || g.moved);
  }

  /**
   * Selects the next (or previous) shape in paint order, for keyboard users.
   * Past the last (or first) one the selection is cleared and `null` returned,
   * so Tab can move the focus on instead of trapping it in the board.
   */
  cycle(back = false): ShapeId | null {
    const order = this.#store.getOrder();
    const sel = this.#state.selection;
    const current = sel.length === 1 && sel[0] !== undefined ? order.indexOf(sel[0]) : -1;
    const next = current === -1 ? (back ? order.length - 1 : 0) : back ? current - 1 : current + 1;
    const id = order[next];
    if (sel.length > 1 || id === undefined) {
      this.select([]);
      return null;
    }
    this.select([id]);
    return id;
  }

  /**
   * Draws a shape of the current tool centred on `center`, as if dragged with
   * the pointer: the keyboard way to add shapes (Enter). Pen strokes cannot be
   * drawn this way. Returns the new shape.
   */
  insertAt(center: Point): ShapeId | undefined {
    const tool = this.#state.tool;
    if (!this.#canEdit || tool === 'select' || tool === 'hand' || tool === 'pen') return;
    const half =
      tool === 'text' || tool === 'sticky'
        ? { x: 0, y: 0 } // a click makes a default-size note or text
        : tool === 'line' || tool === 'arrow'
          ? { x: 80, y: 0 }
          : { x: 80, y: 50 };
    const canvas: Target = { kind: 'canvas' };
    this.down({ x: center.x - half.x, y: center.y - half.y }, canvas);
    this.up({ x: center.x + half.x, y: center.y + half.y });
    // A drawn shape is selected and the tool goes back to select.
    return this.#state.tool === 'select' ? this.#state.selection[0] : undefined;
  }

  /** Abandons the gesture in progress; nothing is written. */
  cancel(): void {
    if (!this.#gesture) return;
    this.#gesture = null;
    this.#moving = [];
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

  /** Deletes the selection; a frame takes its children with it (MR-12). */
  deleteSelection(): void {
    const ids = this.#withChildren(this.#visibleSelection());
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
    const ids = this.#withChildren(this.#visibleSelection());
    if (!this.#canEdit || ids.length === 0 || this.#gesture) return;
    this.#preview(ids, (s) => translatePatch(s, dx, dy));
    this.#commitPreview(true, ids);
  }

  /** Sets style props on every selected shape, as one transaction. */
  setStyle(values: Readonly<Record<string, Json>>): void {
    const ids = this.#visibleSelection();
    if (!this.#canEdit || ids.length === 0) return;
    this.cancel();
    const doc = this.#store.doc;
    doc.transact(() => {
      for (const id of ids) doc.setMany(id, values);
    });
  }

  /** Bring forward / send backward / to front / to back. */
  arrange(command: Arrange): void {
    const selected = new Set(this.#withChildren(this.#visibleSelection()));
    if (!this.#canEdit || selected.size === 0) return;
    this.cancel();
    const doc = this.#store.doc;
    const layers = this.#store.getOrder().map((id) => {
      const z = doc.getProp(id, 'z');
      return { id, z: typeof z === 'string' ? z : '' };
    });
    const keys = arrange(layers, selected, command, (a, b) => doc.zBetween(a, b));
    if (keys.size === 0) return;
    doc.transact(() => {
      for (const [id, z] of keys) doc.set(id, 'z', z);
    });
  }

  /** The selection (frames with their children) as clipboard text, or null. */
  copy(): string | null {
    const ids = new Set(this.#withChildren(this.#visibleSelection()));
    if (ids.size === 0) return null;
    return serialize(this.#shapes().filter((s) => ids.has(s.id)));
  }

  /** Pastes clipboard text; returns false when it holds no trazo shapes. */
  paste(text: string, offset = PASTE_OFFSET): boolean {
    if (!this.#canEdit) return false;
    const clip = parse(text);
    if (!clip) return false;
    this.cancel();
    this.stopEditing();
    // Pasting the same thing again steps further, so copies never stack exactly.
    this.#pasteCount = text === this.#lastPaste ? this.#pasteCount + 1 : 1;
    this.#lastPaste = text;
    const d = offset * this.#pasteCount;
    const ids = paste(this.#store.doc, clip, d, d);
    this.#update({ tool: 'select' });
    this.select(
      ids.filter(
        (id) => this.#store.getShape(id)?.type === 'frame' || !this.#inPastedFrame(id, ids),
      ),
    );
    return true;
  }

  duplicate(): void {
    const text = this.copy();
    if (text !== null) this.paste(text);
  }

  cut(): string | null {
    const text = this.copy();
    if (text !== null) this.deleteSelection();
    return text;
  }

  /** Visible shapes to export: the selection (with frame children) or the whole board. */
  exportShapes(): ShapeState[] {
    const selected = new Set(this.#withChildren(this.#visibleSelection()));
    const shapes = this.#shapes();
    return selected.size === 0 ? shapes : shapes.filter((s) => selected.has(s.id));
  }

  // ───────────────────────────── internals ─────────────────────────────

  #inPastedFrame(id: ShapeId, pasted: readonly ShapeId[]): boolean {
    const shape = this.#store.getShape(id);
    const parent = shape ? parentFrameOf(shape, this.#lookup) : null;
    return parent !== null && pasted.includes(parent);
  }

  #begin(gesture: Gesture): void {
    this.#gesture = gesture;
    this.#update({ gesture: gesture.kind });
  }

  #visibleSelection(): ShapeId[] {
    const doc = this.#store.doc;
    return this.#state.selection.filter((id) => doc.hasShape(id) && doc.isVisible(id));
  }

  /** Visible shapes in on-screen paint order, as drawn (preview included, arrows resolved). */
  #shapes(): ShapeState[] {
    const lookup = this.#lookup;
    return paintOrder(this.#store.getOrder(), (id) => this.#store.getShape(id)?.type)
      .map((id) => this.#store.getShape(id))
      .filter((s): s is ShapeState => s !== undefined)
      .map((s) => resolveShape(s, lookup));
  }

  /** Visible shapes as drawn, preview included. */
  readonly #lookup: ShapeLookup = (id) => {
    const shape = this.#store.getShape(id);
    return shape && this.#store.doc.isVisible(id) ? shape : undefined;
  };

  /** `ids` plus the children of any frame among them. */
  #withChildren(ids: readonly ShapeId[]): ShapeId[] {
    const frames = new Set(ids.filter((id) => this.#store.getShape(id)?.type === 'frame'));
    if (frames.size === 0) return [...ids];
    const shapes = this.#store
      .getOrder()
      .map((id) => this.#store.getShape(id))
      .filter((s): s is ShapeState => s !== undefined);
    return [...new Set([...ids, ...childrenOf(shapes, frames, this.#lookup)])];
  }

  #preview(ids: readonly ShapeId[], patch: (s: ShapeState) => Patch): void {
    const doc = this.#store.doc;
    const moving = new Set(ids);
    const next = new Map<ShapeId, Record<string, Json>>();
    for (const id of ids) {
      const shape = doc.getShape(id);
      if (!shape || !doc.isVisible(id)) continue;
      // Transform what the user sees; an arrow end leaves a shape that stays behind.
      const edit: Record<string, Json> = { ...patch(resolveShape(shape, this.#baseLookup)) };
      for (const key of ['bindStart', 'bindEnd'] as const) {
        const bound = shape.props[key];
        if (typeof bound === 'string' && !moving.has(bound)) edit[key] = null;
      }
      next.set(id, edit);
    }
    this.#store.setPreview(next);
    this.#refresh();
  }

  /** Visible shapes as stored (no preview). */
  readonly #baseLookup: ShapeLookup = (id) =>
    this.#store.doc.isVisible(id) ? this.#store.doc.getShape(id) : undefined;

  /**
   * Writes the previewed shapes as one transaction, plus what follows from
   * them: frame membership of moved shapes and the stored end points of arrows
   * bound to anything that changed (MR-11: the fallback is where it was drawn).
   */
  #commitPreview(write: boolean, ids: readonly ShapeId[] = this.#moving): void {
    const doc = this.#store.doc;
    const patches = new Map<ShapeId, Record<string, Json>>();
    for (const id of ids) {
      const shape = this.#store.getShape(id);
      const base = doc.getShape(id);
      if (!shape || !base || !doc.isVisible(id)) continue;
      const changed: Record<string, Json> = {};
      for (const [key, value] of Object.entries(shape.props)) {
        const before = base.props[key] ?? (key === 'rotation' ? 0 : null);
        if ((typeof value === 'number' || value === null) && before !== value) {
          changed[key] = value;
        }
      }
      if (Object.keys(changed).length > 0) patches.set(id, changed);
    }
    const shapes = write && patches.size > 0 ? this.#shapes() : [];
    const moved = new Set(ids);
    this.#store.setPreview(new Map());
    this.#moving = [];
    if (shapes.length > 0) {
      doc.transact(() => {
        for (const [id, patch] of patches) doc.setMany(id, patch);
        this.#updateMembership(shapes, [...patches.keys()], moved);
        this.#followBindings(new Set(patches.keys()));
      });
    }
    this.#update({ gesture: null });
    this.#refresh();
  }

  /** Each moved shape joins the frame its center now lies in (or leaves its frame). */
  #updateMembership(
    shapes: readonly ShapeState[],
    changed: readonly ShapeId[],
    moving: ReadonlySet<ShapeId>,
  ): void {
    const doc = this.#store.doc;
    const byId = new Map(shapes.map((s) => [s.id, s]));
    for (const id of changed) {
      const shape = byId.get(id);
      if (!shape || shape.type === 'frame') continue;
      // Children that moved with their frame stay in it.
      const current = parentFrameOf(shape, this.#baseLookup);
      if (current !== null && moving.has(current)) continue;
      const target = frameAt(shapes, anchorOf(shape));
      if (target !== current) doc.set(id, 'parentFrame', target);
    }
  }

  /** Re-stores the drawn end points of arrows bound to any of `changed`. */
  #followBindings(changed: ReadonlySet<ShapeId>): void {
    const doc = this.#store.doc;
    for (const id of doc.shapeIds()) {
      if (changed.has(id) || !doc.isVisible(id)) continue;
      const arrow = doc.getShape(id);
      if (arrow?.type !== 'arrow') continue;
      const { bindStart, bindEnd } = arrow.props;
      const touches =
        (typeof bindStart === 'string' && changed.has(bindStart)) ||
        (typeof bindEnd === 'string' && changed.has(bindEnd));
      if (!touches) continue;
      const ends = arrowEnds(arrow, this.#baseLookup);
      const next = {
        x1: round(ends.start.x),
        y1: round(ends.start.y),
        x2: round(ends.end.x),
        y2: round(ends.end.y),
      };
      const p = arrow.props;
      if (p.x1 !== next.x1 || p.y1 !== next.y1 || p.x2 !== next.x2 || p.y2 !== next.y2) {
        doc.setMany(id, next);
      }
    }
  }

  #arrowDraft(from: Point, pointer: Point, shift: boolean): Draft {
    const shapes = this.#shapes();
    const start = bindTargetAt(shapes, from);
    const endTarget = bindTargetAt(shapes, pointer);
    const line = draftOf('line', from, pointer, shift && endTarget === null);
    const to = line.tool === 'line' ? line.b : pointer;
    // Both ends on the same shape would be ignored (MR-11): keep the end free.
    const end = endTarget && endTarget.id !== start?.id ? endTarget : null;
    const probe: ShapeState = {
      id: '',
      type: 'arrow',
      z: '',
      props: {
        x1: from.x,
        y1: from.y,
        x2: to.x,
        y2: to.y,
        bindStart: start?.id ?? null,
        bindEnd: end?.id ?? null,
      },
    };
    const ends = arrowEnds(probe, this.#lookup);
    return {
      tool: 'arrow',
      a: ends.start,
      b: ends.end,
      bindStart: start?.id ?? null,
      bindEnd: end?.id ?? null,
      targets: [start, end].filter((s) => s !== null).map(frameOf),
    };
  }

  #create(draft: Draft): ShapeId | undefined {
    const doc = this.#store.doc;
    const shapes = this.#shapes();
    // A new shape joins the frame it is drawn in.
    const inFrame = (center: Point): Record<string, Json> => {
      const frame = frameAt(shapes, center);
      return frame === null ? {} : { parentFrame: frame };
    };
    switch (draft.tool) {
      case 'line':
      case 'arrow': {
        // An arrow stores the ends where it is drawn now: its fallback (MR-11).
        const { a: da, b: db } = draft;
        if (Math.hypot(db.x - da.x, db.y - da.y) < MIN_CREATE_SIZE) return;
        const bind =
          draft.tool === 'arrow'
            ? {
                ...(draft.bindStart !== null ? { bindStart: draft.bindStart } : {}),
                ...(draft.bindEnd !== null ? { bindEnd: draft.bindEnd } : {}),
              }
            : {};
        return doc.create(draft.tool, {
          x1: round(da.x),
          y1: round(da.y),
          x2: round(db.x),
          y2: round(db.y),
          stroke: DEFAULT_STYLE.stroke ?? '#3157d5',
          strokeWidth: 2,
          ...bind,
          ...inFrame({ x: (da.x + db.x) / 2, y: (da.y + db.y) / 2 }),
        });
      }
      case 'pen': {
        let tolerance = PEN_TOLERANCE;
        let points = simplify(draft.points, tolerance);
        while (points.length > MAX_PATH_POINTS) points = simplify(points, (tolerance *= 2));
        if (points.length === 1 && points[0]) points = [points[0], points[0]];
        const stroke = normalizeStroke(points);
        return doc.create(
          'path',
          {
            ...stroke.box,
            fill: 'transparent',
            stroke: DEFAULT_STYLE.stroke ?? '#3157d5',
            strokeWidth: 2,
            ...inFrame(centerOf(stroke.box)),
          },
          { points: stroke.points },
        );
      }
      case 'frame':
        return this.#createFrame(draft.box, shapes);
      case 'text':
      case 'sticky': {
        const { box } = draft;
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
        return doc.create(draft.tool, {
          x: round(placed.x),
          y: round(placed.y),
          w: round(placed.w),
          h: round(placed.h),
          fontSize: 20,
          ...(sticky ? STICKY_STYLE : { fill: 'transparent', stroke: 'transparent' }),
          ...inFrame(centerOf(placed)),
        });
      }
      case 'rect':
      case 'ellipse': {
        const { box } = draft;
        if (box.w < MIN_CREATE_SIZE || box.h < MIN_CREATE_SIZE) return;
        return doc.create(draft.tool, {
          x: round(box.x),
          y: round(box.y),
          w: round(box.w),
          h: round(box.h),
          ...DEFAULT_STYLE,
          ...inFrame(centerOf(box)),
        });
      }
    }
  }

  /** A frame adopts the top-level shapes whose center it covers. */
  #createFrame(box: Box, shapes: readonly ShapeState[]): ShapeId | undefined {
    if (box.w < MIN_CREATE_SIZE * 4 || box.h < MIN_CREATE_SIZE * 4) return;
    const doc = this.#store.doc;
    let id: ShapeId | undefined;
    doc.transact(() => {
      const frame = doc.create('frame', {
        x: round(box.x),
        y: round(box.y),
        w: round(box.w),
        h: round(box.h),
        ...FRAME_STYLE,
      });
      id = frame;
      for (const shape of shapes) {
        if (shape.type === 'frame' || parentFrameOf(shape, this.#lookup) !== null) continue;
        const c = anchorOf(shape);
        if (c.x >= box.x && c.y >= box.y && c.x <= box.x + box.w && c.y <= box.y + box.h) {
          doc.set(shape.id, 'parentFrame', frame);
        }
      }
    });
    return id;
  }

  /** Drops ids that no longer exist and recomputes the frame. */
  #refresh(): void {
    const visible = this.#visibleSelection();
    const shapes = visible
      .map((id) => this.#store.getShape(id))
      .filter((s): s is ShapeState => s !== undefined)
      .map((s) => resolveShape(s, this.#lookup));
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
const FRAME_STYLE = { fill: '#ffffff', stroke: '#c4c9d4', strokeWidth: 1 } as const;

function draftOf(tool: BoxTool | 'line', a: Point, b: Point, shift: boolean): Draft {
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
