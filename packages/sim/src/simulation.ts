/**
 * Deterministic network simulator (docs/PLAN.md §11, TZ-07).
 *
 * N replicas edit concurrently while an adversarial network delays, reorders,
 * duplicates and drops messages and partitions links. Everything is driven by a
 * list of {@link Action}s, so fast-check can shrink a failing run to a minimal
 * sequence of actions.
 */
import type { Doc, Op, ShapeType } from '@trazo/crdt';
import { UndoManager, codePoints, createDoc, seededRandom } from '@trazo/crdt';

/** One step of a simulation. Indices are taken modulo the relevant size. */
export type Action =
  | { readonly kind: 'edit'; readonly replica: number; readonly seed: number }
  | {
      readonly kind: 'send';
      readonly from: number;
      readonly to: number;
      readonly duplicate: boolean;
    }
  | { readonly kind: 'deliver'; readonly pick: number }
  | { readonly kind: 'drop'; readonly pick: number }
  | { readonly kind: 'partition'; readonly a: number; readonly b: number }
  | { readonly kind: 'heal' };

export interface SimulationOptions {
  readonly replicas: number;
  /** Fault injection for tests of the harness itself: rewrites ops a replica receives. */
  readonly corruptIncoming?: (replica: number, ops: readonly Op[]) => readonly Op[];
}

interface Message {
  readonly to: number;
  readonly ops: readonly Op[];
}

export interface Divergence {
  readonly replica: number;
  readonly expected: unknown;
  readonly actual: unknown;
}

const TYPES: readonly ShapeType[] = ['rect', 'ellipse', 'line', 'text', 'sticky', 'frame'];
const KEYS = ['x', 'y', 'w', 'h', 'fill', 'stroke', 'opacity', 'label'] as const;
const COLORS = ['#ff0000', '#0000ff', '#00aa00', 'transparent'] as const;
const WORDS = ['a', 'hi', 'abc', ' ', 'é', '😀', 'x😀y'] as const;

export class Simulation {
  readonly docs: readonly Doc[];
  readonly #undo: readonly UndoManager[];
  readonly #inFlight: Message[] = [];
  readonly #blocked = new Set<string>();
  readonly #corrupt: SimulationOptions['corruptIncoming'];
  /** Number of local edits performed so far. */
  edits = 0;

  constructor(options: SimulationOptions) {
    if (options.replicas < 1) throw new RangeError('A simulation needs at least one replica');
    this.docs = Array.from({ length: options.replicas }, (_, i) =>
      createDoc({ replicaId: `r${i}`, random: seededRandom(i + 1) }),
    );
    this.#undo = this.docs.map((doc) => new UndoManager(doc));
    this.#corrupt = options.corruptIncoming;
  }

  get inFlight(): number {
    return this.#inFlight.length;
  }

  run(actions: readonly Action[]): this {
    for (const action of actions) this.step(action);
    return this;
  }

  step(action: Action): void {
    const n = this.docs.length;
    switch (action.kind) {
      case 'edit':
        this.#edit(action.replica % n, action.seed);
        break;
      case 'send': {
        const from = action.from % n;
        const to = action.to % n;
        if (from === to || this.#isBlocked(from, to)) return; // lost in the partition
        const target = this.#doc(to);
        const ops = this.#doc(from).opsSince(target.vv);
        if (ops.length === 0) return;
        this.#inFlight.push({ to, ops });
        if (action.duplicate) this.#inFlight.push({ to, ops });
        break;
      }
      case 'deliver': {
        const message = this.#take(action.pick);
        if (message) this.#receive(message.to, message.ops);
        break;
      }
      case 'drop':
        this.#take(action.pick);
        break;
      case 'partition':
        if (action.a % n !== action.b % n) this.#blocked.add(linkKey(action.a % n, action.b % n));
        break;
      case 'heal':
        this.#blocked.clear();
        break;
    }
  }

  /**
   * Heals the network, delivers everything in flight, then runs anti-entropy
   * (every pair exchanges missing ops) until nothing changes.
   */
  settle(): this {
    this.#blocked.clear();
    while (this.#inFlight.length > 0) {
      const message = this.#take(0) as Message;
      this.#receive(message.to, message.ops);
    }
    for (let round = 0; round < this.docs.length + 2; round++) {
      let changed = false;
      for (let from = 0; from < this.docs.length; from++) {
        for (let to = 0; to < this.docs.length; to++) {
          if (from === to) continue;
          const ops = this.#doc(from).opsSince(this.#doc(to).vv);
          if (ops.length > 0) {
            this.#receive(to, ops);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    return this;
  }

  /** Replicas whose state differs from replica 0 (empty when converged). */
  divergences(): Divergence[] {
    const [first, ...rest] = this.docs.map((d) => ({
      state: d.materialize(),
      vv: d.vv,
      buffered: d.bufferedCount,
    }));
    const out: Divergence[] = [];
    rest.forEach((other, i) => {
      if (JSON.stringify(other) !== JSON.stringify(first)) {
        out.push({ replica: i + 1, expected: first, actual: other });
      }
    });
    return out;
  }

  #doc(i: number): Doc {
    return this.docs[i] as Doc;
  }

  #take(pick: number): Message | undefined {
    if (this.#inFlight.length === 0) return undefined;
    return this.#inFlight.splice(pick % this.#inFlight.length, 1)[0];
  }

  #receive(to: number, ops: readonly Op[]): void {
    this.#doc(to).applyRemote(this.#corrupt ? this.#corrupt(to, ops) : ops);
  }

  #isBlocked(a: number, b: number): boolean {
    return this.#blocked.has(linkKey(a, b));
  }

  /** A random but deterministic (from `seed` and current state) local edit. */
  #edit(replica: number, seed: number): void {
    const doc = this.#doc(replica);
    const random = seededRandom(seed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;
    const int = (max: number): number => Math.floor(random() * max);
    const shapes = doc.shapeIds();
    const roll = random();
    this.edits++;

    // Undo / redo (MR-13) are local edits like any other.
    if (roll >= 0.96) {
      const undo = this.#undo[replica] as UndoManager;
      if (roll < 0.985) undo.undo();
      else undo.redo();
      return;
    }
    if (shapes.length === 0 || roll < 0.2) {
      doc.create(pick(TYPES), { x: int(1000), y: int(1000), w: 1 + int(200), h: 1 + int(200) });
      return;
    }
    const shape = pick(shapes);
    if (roll < 0.5) {
      const key = pick(KEYS);
      // Values valid for the protocol's prop schema, so ops round-trip through the server.
      const value =
        key === 'fill' || key === 'stroke'
          ? pick(COLORS)
          : key === 'opacity'
            ? int(11) / 10
            : key === 'label'
              ? `L${int(100)}`
              : int(1000);
      doc.set(shape, key, value);
    } else if (roll < 0.65) {
      doc.transact(() => {
        doc.setMany(shape, { x: int(1000), y: int(1000) });
        if (random() < 0.5) doc.set(pick(shapes), 'fill', pick(COLORS));
      });
    } else if (roll < 0.75) {
      doc.delete(shape);
    } else if (roll < 0.8) {
      doc.restore(shape);
    } else if (roll < 0.86) {
      // Text (MR-10): insert at a random code-point index, or delete a short range.
      const length = codePoints(doc.getText(shape)).length;
      const at = int(length + 1);
      if (length === 0 || random() < 0.65) doc.insertText(shape, at, pick(WORDS));
      else doc.deleteText(shape, at, 1 + int(4));
    } else if (roll < 0.93) {
      const zs = doc.materialize().shapes.map((s) => s.z);
      const i = int(zs.length + 1);
      const below = zs[i - 1] ?? null;
      const above = zs[i] ?? null;
      doc.set(
        shape,
        'z',
        below !== null && below === above ? doc.zBetween(below, null) : doc.zBetween(below, above),
      );
    } else {
      const key = pick(['title', 'background', 'grid'] as const);
      doc.setMeta(
        key,
        key === 'title' ? `Board ${int(5)}` : key === 'grid' ? random() < 0.5 : pick(COLORS),
      );
    }
  }
}

function linkKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}
