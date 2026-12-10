/**
 * Per-user undo / redo (docs/PLAN.md §8.5, docs/MERGE_RULES.md MR-13).
 *
 * Each local change event (one transaction) is one step. Undoing a step
 * writes new ops that put back what that step overwrote; history is never
 * rewritten. Only your own writes are reverted: a property, visibility flag
 * or meta key whose last writer is another replica is skipped and counted,
 * so the UI can say so. Text you inserted is deleted; text you deleted is
 * typed again as new characters at the same place.
 *
 * The stacks live in memory, per tab (per replica), and are never persisted.
 */
import type { Before, ChangeEvent, Doc } from './doc';
import type { Json } from './ops';
import type { CharId } from './text';

type Step = readonly Before[];

export interface UndoResult {
  /** Whether any op was written. */
  readonly done: boolean;
  /** Changes left alone because someone else changed them later. */
  readonly skipped: number;
}

export interface UndoOptions {
  /** Steps kept in the undo stack. Default 200. */
  readonly maxSteps?: number;
}

export class UndoManager {
  readonly #doc: Doc;
  readonly #maxSteps: number;
  #undo: Step[] = [];
  #redo: Step[] = [];
  #mode: 'record' | 'undo' | 'redo' = 'record';
  /**
   * Deleted chars come back as new chars (new ids). Older steps still name the
   * old ids, so every re-insert records old → new here.
   */
  readonly #renamed = new Map<CharId, CharId>();
  readonly #listeners = new Set<() => void>();
  #unsubscribe: (() => void) | undefined;

  constructor(doc: Doc, options: UndoOptions = {}) {
    this.#doc = doc;
    this.#maxSteps = options.maxSteps ?? 200;
    this.attach();
  }

  /** (Re)starts recording; idempotent, pairs with {@link dispose} (React StrictMode). */
  attach(): void {
    this.#unsubscribe ??= this.#doc.onChange((event) => {
      this.#record(event);
    });
  }

  /** Stops recording. The stacks are kept, so `attach` resumes where it left off. */
  dispose(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  /** Fires when canUndo / canRedo may have changed. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * Reverts the latest step that still has something of yours to revert.
   * Steps that are entirely superseded by others are dropped on the way.
   */
  undo(): UndoResult {
    return this.#run(this.#undo, 'undo');
  }

  redo(): UndoResult {
    return this.#run(this.#redo, 'redo');
  }

  clear(): void {
    this.#undo = [];
    this.#redo = [];
    this.#notify();
  }

  #record(event: ChangeEvent): void {
    if (event.origin !== 'local' || !event.before || event.before.length === 0) return;
    if (this.#mode === 'undo') this.#redo.push(event.before);
    else {
      this.#undo.push(event.before);
      if (this.#undo.length > this.#maxSteps) this.#undo.shift();
      if (this.#mode === 'record') this.#redo = [];
    }
    this.#notify();
  }

  #run(stack: Step[], mode: 'undo' | 'redo'): UndoResult {
    let skipped = 0;
    const doc = this.#doc;
    while (stack.length > 0) {
      const step = stack.pop() as Step;
      const counter = doc.vv[doc.replicaId] ?? 0;
      this.#mode = mode;
      try {
        doc.transact(() => {
          skipped += this.#revert(step);
        });
      } finally {
        this.#mode = 'record';
      }
      if ((doc.vv[doc.replicaId] ?? 0) !== counter) return { done: true, skipped };
    }
    this.#notify();
    return { done: false, skipped };
  }

  /** Writes the inverse of a step, newest op first; returns how many parts were skipped. */
  #revert(step: Step): number {
    const doc = this.#doc;
    const me = doc.replicaId;
    // Shapes the step created are simply deleted: no need to revert their props or text.
    const created = new Set(step.filter((b) => b.kind === 'created').map((b) => b.shape));
    let skipped = 0;
    for (const before of [...step].reverse()) {
      // A shape removed by GC (MR-14) can no longer be changed.
      if (before.kind !== 'meta' && !doc.hasShape(before.shape)) {
        skipped++;
        continue;
      }
      switch (before.kind) {
        case 'created':
          if (doc.lastWriter(before.shape) !== me) skipped++;
          else if (doc.isVisible(before.shape)) doc.delete(before.shape);
          break;
        case 'visibility':
          if (doc.lastWriter(before.shape) !== me) skipped++;
          else if (doc.isVisible(before.shape) !== before.visible) {
            if (before.visible) doc.restore(before.shape);
            else doc.delete(before.shape);
          }
          break;
        case 'props': {
          if (created.has(before.shape)) break;
          const values: Record<string, Json> = {};
          for (const [key, value] of Object.entries(before.values)) {
            if (doc.lastWriter(before.shape, key) !== me) skipped++;
            else setOwn(values, key, value ?? null);
          }
          if (Object.keys(values).length > 0) doc.setMany(before.shape, values);
          break;
        }
        case 'meta':
          if (doc.lastWriter(null, before.key) !== me) skipped++;
          else doc.setMeta(before.key, before.value ?? null);
          break;
        case 'inserted':
          if (!created.has(before.shape)) {
            doc.deleteChars(
              before.shape,
              before.chars.map((id) => this.#current(id)),
            );
          }
          break;
        case 'deleted':
          if (!created.has(before.shape)) {
            for (const run of before.runs) {
              const fresh = doc.insertTextAfter(before.shape, this.#current(run.after), run.text);
              run.ids.forEach((old, i) => {
                const id = fresh[i];
                if (id !== undefined) this.#renamed.set(this.#current(old), id);
              });
            }
          }
          break;
      }
    }
    return skipped;
  }

  /** The id a char has now, following re-inserts. */
  #current(id: CharId): CharId {
    let current = id;
    for (
      let next = this.#renamed.get(current);
      next !== undefined;
      next = this.#renamed.get(current)
    ) {
      current = next;
    }
    return current;
  }

  #notify(): void {
    this.#listeners.forEach((l) => {
      l();
    });
  }
}

/** Keys may come from the network (`__proto__`): keep them plain data. */
function setOwn(target: Record<string, Json>, key: string, value: Json): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}
