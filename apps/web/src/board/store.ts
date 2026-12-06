/**
 * Bridges the CRDT document and React (docs/PLAN.md §8.1). The `Doc` lives
 * outside React; components subscribe to exactly the data they render, so a
 * remote change to one shape re-renders that shape only.
 */
import type { ChangeEvent, Doc, Json, ShapeId, ShapeState } from '@trazo/crdt';
import { useSyncExternalStore } from 'react';

type Listener = () => void;

export class BoardStore {
  readonly doc: Doc;
  readonly #shapeListeners = new Map<ShapeId, Set<Listener>>();
  readonly #orderListeners = new Set<Listener>();
  readonly #metaListeners = new Set<Listener>();
  readonly #shapeCache = new Map<ShapeId, ShapeState | undefined>();
  #order: readonly ShapeId[];
  #meta: Readonly<Record<string, Json>>;
  #unsubscribe: (() => void) | undefined;
  /** Transient prop overrides drawn during a gesture; committed as ops at its end. */
  #preview: ReadonlyMap<ShapeId, Readonly<Record<string, Json>>> = new Map();

  constructor(doc: Doc) {
    this.doc = doc;
    this.#order = this.#computeOrder();
    this.#meta = doc.materialize().meta;
    this.attach();
  }

  /**
   * (Re)subscribes to the doc and refreshes everything that may have changed
   * while detached. Idempotent, so it pairs with `dispose` in React effects
   * (StrictMode runs effects, their cleanups, then the effects again).
   */
  attach(): void {
    if (this.#unsubscribe) return;
    this.#unsubscribe = this.doc.onChange((event) => {
      this.#onChange(event);
    });
    this.#onChange({
      origin: 'remote',
      ops: [],
      shapes: new Set([...this.#shapeCache.keys(), ...this.#shapeListeners.keys()]),
      meta: true,
    });
  }

  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  // Stable function identities: useSyncExternalStore re-subscribes when they change.
  subscribeOrder = (listener: Listener): (() => void) => subscribe(this.#orderListeners, listener);
  getOrder = (): readonly ShapeId[] => this.#order;
  subscribeMeta = (listener: Listener): (() => void) => subscribe(this.#metaListeners, listener);
  getMeta = (): Readonly<Record<string, Json>> => this.#meta;

  subscribeShape(id: ShapeId, listener: Listener): () => void {
    let set = this.#shapeListeners.get(id);
    if (!set) this.#shapeListeners.set(id, (set = new Set()));
    return subscribe(set, listener);
  }

  getShape(id: ShapeId): ShapeState | undefined {
    if (!this.#shapeCache.has(id)) {
      const base = this.doc.getShape(id);
      const override = this.#preview.get(id);
      this.#shapeCache.set(
        id,
        base && override ? { ...base, props: { ...base.props, ...override } } : base,
      );
    }
    return this.#shapeCache.get(id);
  }

  /**
   * Replaces the gesture preview (PLAN §8.1: drags render locally at frame
   * rate and become ops once, at the end). Pass an empty map to clear it.
   */
  setPreview(next: ReadonlyMap<ShapeId, Readonly<Record<string, Json>>>): void {
    const touched = new Set([...this.#preview.keys(), ...next.keys()]);
    this.#preview = next;
    this.#notifyShapes(touched);
  }

  get hasPreview(): boolean {
    return this.#preview.size > 0;
  }

  #notifyShapes(ids: Iterable<ShapeId>): void {
    for (const id of ids) {
      this.#shapeCache.delete(id);
      this.#shapeListeners.get(id)?.forEach((l) => {
        l();
      });
    }
  }

  #onChange(event: ChangeEvent): void {
    this.#notifyShapes(event.shapes);
    if (event.shapes.size > 0 || event.ops.length === 0) {
      const order = this.#computeOrder();
      if (!sameIds(order, this.#order)) {
        this.#order = order;
        this.#orderListeners.forEach((l) => {
          l();
        });
      }
    }
    if (event.meta) {
      this.#meta = this.doc.materialize().meta;
      this.#metaListeners.forEach((l) => {
        l();
      });
    }
  }

  /** Visible shapes in paint order (MR-09). */
  #computeOrder(): ShapeId[] {
    const visible: { id: ShapeId; z: string }[] = [];
    for (const id of this.doc.shapeIds()) {
      if (!this.doc.isVisible(id)) continue;
      const z = this.doc.getProp(id, 'z');
      visible.push({ id, z: typeof z === 'string' ? z : '' });
    }
    visible.sort((a, b) => (a.z !== b.z ? (a.z < b.z ? -1 : 1) : a.id < b.id ? -1 : 1));
    return visible.map((s) => s.id);
  }
}

function subscribe(set: Set<Listener>, listener: Listener): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

function sameIds(a: readonly ShapeId[], b: readonly ShapeId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function useShapeOrder(store: BoardStore): readonly ShapeId[] {
  return useSyncExternalStore(store.subscribeOrder, store.getOrder);
}

export function useShape(store: BoardStore, id: ShapeId): ShapeState | undefined {
  return useSyncExternalStore(
    (l) => store.subscribeShape(id, l),
    () => store.getShape(id),
  );
}

export function useMeta(store: BoardStore): Readonly<Record<string, Json>> {
  return useSyncExternalStore(store.subscribeMeta, store.getMeta);
}
