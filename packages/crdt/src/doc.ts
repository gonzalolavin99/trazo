/**
 * The replicated board document (docs/PLAN.md §5, §5.8; docs/MERGE_RULES.md).
 *
 * A `Doc` is one replica. Local edits produce ops that are applied through the
 * same code path as remote ops, so local and remote behaviour cannot drift.
 */
import { LamportClock } from './clock';
import type { Random } from './fractional-index';
import { jitteredKeyBetween } from './fractional-index';
import type { OpId, ReplicaId, Timestamp } from './ids';
import { compareTimestamps, isPositiveSafeInteger, isReplicaId, opIdKey } from './ids';
import type { Json, Op, OpPayload, Point, ShapeId, ShapeType } from './ops';
import { opShape, opTimestamp, Z_KEY } from './ops';
import type { CharId, CharRef, SnapshotChar } from './text';
import { HEAD, MAX_TEXT_RUN, RgaText, charId, codePoints, parseCharId } from './text';
import type { VersionVector } from './vv';
import { EMPTY_VV, vvDiff, vvGet, vvWith } from './vv';

/** Last-writer-wins register (MR-03). */
interface Register<T> {
  value: T;
  ts: Timestamp;
}

interface ShapeRecord {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly points: readonly Point[] | undefined;
  /** All property registers, including `z` (MR-06). */
  readonly props: Map<string, Register<Json>>;
  /**
   * Visibility register driven by create/delete/restore (MR-05). `c` is the
   * counter of the op that wrote it, so GC can tell who has seen it (MR-14);
   * undefined only for state loaded from snapshots that predate it.
   */
  readonly visible: Register<boolean> & { c: number | undefined };
  /** RGA text, created by the first text op (MR-10). */
  text: RgaText | undefined;
}

/** Materialized, render-ready shape. Keys of `props` are sorted. */
export interface ShapeState {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly z: string;
  readonly props: Readonly<Record<string, Json>>;
  readonly points?: readonly Point[];
  /** Visible text, present once the shape has received a text op. */
  readonly text?: string;
}

/** Materialized board: visible shapes in paint order (MR-09). */
export interface BoardState {
  readonly meta: Readonly<Record<string, Json>>;
  readonly shapes: readonly ShapeState[];
}

/**
 * What one local op overwrote, captured just before it was applied: the raw
 * material of undo (PLAN §8.5, MR-13). Only local change events carry it.
 */
export type Before =
  | {
      readonly kind: 'props';
      readonly shape: ShapeId;
      /** Previous value of each written key (undefined: never set). */
      readonly values: Readonly<Record<string, Json | undefined>>;
    }
  | { readonly kind: 'created'; readonly shape: ShapeId }
  | { readonly kind: 'visibility'; readonly shape: ShapeId; readonly visible: boolean }
  | { readonly kind: 'meta'; readonly key: string; readonly value: Json | undefined }
  | { readonly kind: 'inserted'; readonly shape: ShapeId; readonly chars: readonly CharId[] }
  | {
      readonly kind: 'deleted';
      readonly shape: ShapeId;
      readonly runs: readonly {
        readonly after: CharRef;
        readonly text: string;
        /** Ids the run's chars had, in order (undo maps them to the re-inserted ones). */
        readonly ids: readonly CharId[];
      }[];
    };

export interface ChangeEvent {
  readonly origin: 'local' | 'remote';
  /** For local events: what each op overwrote, in op order. */
  readonly before?: readonly Before[];
  /** Ops applied in this change, in application order. */
  readonly ops: readonly Op[];
  /** Shapes whose materialized state may have changed. */
  readonly shapes: ReadonlySet<ShapeId>;
  readonly meta: boolean;
}

export type ChangeListener = (event: ChangeEvent) => void;

export interface ApplyResult {
  /** Ops applied now, including previously buffered ones that became ready. */
  readonly applied: number;
  /** Ops kept until their predecessors or dependencies arrive. */
  readonly buffered: number;
  /** Ops that were already applied or buffered. */
  readonly duplicates: number;
}

export interface DocOptions {
  readonly replicaId: ReplicaId;
  /** Uniform numbers in [0, 1); used for z-order jitter. Injected for determinism. */
  readonly random: Random;
  /** Maximum number of buffered (not yet ready) ops. Default 10 000 (PLAN §10). */
  readonly maxBuffered?: number;
}

/** Thrown when the causal buffer overflows; the caller must resync from a snapshot. */
export class BufferOverflowError extends Error {
  constructor(limit: number) {
    super(`More than ${limit} ops are waiting for missing dependencies`);
    this.name = 'BufferOverflowError';
  }
}

/** Thrown by `opsSince` when the requested ops were compacted away (PLAN §7.3). */
export class TooFarBehindError extends Error {
  constructor(replica: ReplicaId, from: number) {
    super(`Ops of ${replica} from ${from} are no longer available`);
    this.name = 'TooFarBehindError';
  }
}

/** JSON-serializable snapshot of the full CRDT state (not the materialized view). */
export interface DocSnapshot {
  /** 2: text chars carry their parent and side (Fugue, MR-10). */
  readonly format: 2;
  readonly vv: VersionVector;
  readonly lamport: number;
  readonly meta: readonly SnapshotRegister[];
  readonly shapes: readonly SnapshotShape[];
  /** Ops received but not yet applied. */
  readonly pending: readonly Op[];
  /** Ids of deleted shapes removed by GC (MR-14); ops on them are no-ops. */
  readonly purged?: readonly ShapeId[];
}

/** A deleted shape that GC may remove, and the op that deleted it (MR-14). */
export interface PurgeCandidate {
  readonly shape: ShapeId;
  readonly deletedBy: OpId;
}

type SnapshotRegister = readonly [key: string, value: Json, lamport: number, replica: ReplicaId];

interface SnapshotShape {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly points?: readonly Point[];
  readonly visible:
    | readonly [value: boolean, lamport: number, replica: ReplicaId]
    | readonly [value: boolean, lamport: number, replica: ReplicaId, counter: number];
  readonly props: readonly SnapshotRegister[];
  readonly text?: readonly SnapshotChar[];
}

const DEFAULT_MAX_BUFFERED = 10_000;

export class Doc {
  readonly replicaId: ReplicaId;
  readonly #random: Random;
  readonly #maxBuffered: number;
  readonly #clock: LamportClock;
  #vv: VersionVector = EMPTY_VV;

  readonly #shapes = new Map<ShapeId, ShapeRecord>();
  /** Deleted shapes removed by GC (MR-14). */
  readonly #purged = new Set<ShapeId>();
  readonly #meta = new Map<string, Register<Json>>();

  /** Applied ops per replica, in counter order; `base` is the counter of `ops[0]`. */
  readonly #log = new Map<ReplicaId, { base: number; ops: Op[] }>();
  /** Received ops that are not applied yet, per replica and counter. */
  readonly #pending = new Map<ReplicaId, Map<number, Op>>();
  #pendingCount = 0;
  /** Replicas whose next op waits for another op (a create or a text insert), by op key. */
  readonly #waitingOn = new Map<string, Set<ReplicaId>>();

  readonly #listeners = new Set<ChangeListener>();
  /** Greatest `z` of all shapes (`null`: none), or `undefined` when it must be recomputed. */
  #topZCache: string | null | undefined = undefined;
  #tx:
    | { id: string | undefined; ops: Op[]; shapes: Set<ShapeId>; meta: boolean; before: Before[] }
    | undefined;

  constructor(options: DocOptions) {
    if (!isReplicaId(options.replicaId)) throw new TypeError('Invalid replica id');
    this.replicaId = options.replicaId;
    this.#random = options.random;
    this.#maxBuffered = options.maxBuffered ?? DEFAULT_MAX_BUFFERED;
    this.#clock = new LamportClock();
  }

  // ───────────────────────────── reading ─────────────────────────────

  /** Ops applied so far, per replica. */
  get vv(): VersionVector {
    return this.#vv;
  }

  /** Highest Lamport value issued or observed. */
  get lamport(): number {
    return this.#clock.value;
  }

  /** Number of ops waiting for predecessors or dependencies. */
  get bufferedCount(): number {
    return this.#pendingCount;
  }

  /**
   * This replica's own ops waiting for dependencies (only after restoring an
   * offline outbox). While non-zero, local edits would reuse their counters:
   * callers must not edit until they are applied.
   */
  get bufferedOwn(): number {
    return this.#pending.get(this.replicaId)?.size ?? 0;
  }

  /** Whether the shape exists (it may be deleted). */
  hasShape(id: ShapeId): boolean {
    return this.#shapes.has(id);
  }

  /** Whether GC removed this (deleted) shape: ops on it are no-ops (MR-14). */
  isPurged(id: ShapeId): boolean {
    return this.#purged.has(id);
  }

  /** Number of shapes removed by GC. */
  get purgedCount(): number {
    return this.#purged.size;
  }

  /**
   * Deleted shapes whose deletion every replica summarized by `stable` has
   * seen (its op is covered by `stable`): the only ones GC may remove (MR-14).
   * `stable` should be the pointwise minimum of what live replicas acked.
   */
  purgeCandidates(stable: VersionVector): PurgeCandidate[] {
    const out: PurgeCandidate[] = [];
    for (const shape of this.#shapes.values()) {
      const { value, ts, c } = shape.visible;
      if (value || c === undefined || vvGet(stable, ts.r) < c) continue;
      out.push({ shape: shape.id, deletedBy: { r: ts.r, c } });
    }
    return out.sort((a, b) => (a.shape < b.shape ? -1 : 1));
  }

  /** Ids removed by GC, sorted. */
  purgedIds(): ShapeId[] {
    return [...this.#purged].sort();
  }

  /**
   * Removes shapes for good (MR-14) and remembers their ids, so later ops on
   * them are dropped instead of waiting forever. GC only picks deleted shapes
   * ({@link purgeCandidates}); a client applies the server's list as is, even
   * if a late restore of its own made one visible again, so every replica
   * ends with the same state. Ids it never saw are remembered too. Returns
   * the ids newly purged.
   */
  purge(ids: Iterable<ShapeId>): ShapeId[] {
    const removed: ShapeId[] = [];
    for (const id of ids) {
      if (this.#purged.has(id)) continue;
      this.#shapes.delete(id);
      this.#purged.add(id);
      this.#topZCache = undefined;
      removed.push(id);
    }
    if (removed.length === 0) return removed;
    // Ops waiting for a purged create are now ready (as no-ops).
    const waiting: ReplicaId[] = [];
    for (const id of removed) {
      const replicas = this.#waitingOn.get(id);
      if (replicas) {
        this.#waitingOn.delete(id);
        waiting.push(...replicas);
      }
    }
    const { applied, shapes } = this.#drain(waiting);
    for (const id of removed) shapes.add(id);
    this.#emit({ origin: 'remote', ops: applied, shapes, meta: false });
    return removed;
  }

  /** Ids of every known shape, deleted ones included, in id order. */
  shapeIds(): ShapeId[] {
    return [...this.#shapes.keys()].sort();
  }

  isVisible(id: ShapeId): boolean {
    return this.#shapes.get(id)?.visible.value ?? false;
  }

  /** Materialized state of one shape, deleted or not; undefined if unknown. */
  getShape(id: ShapeId): ShapeState | undefined {
    const shape = this.#shapes.get(id);
    return shape && toShapeState(shape);
  }

  /** Visible text of a shape ('' when it has none). */
  getText(id: ShapeId): string {
    return this.#shapes.get(id)?.text?.toString() ?? '';
  }

  /** Reference that keeps a text cursor at `index` in place across edits (PLAN §5.4). */
  textAnchor(id: ShapeId, index: number): CharRef {
    return this.#shapes.get(id)?.text?.anchorAt(index) ?? HEAD;
  }

  /** Current index of a cursor anchored with {@link textAnchor}. */
  textIndex(id: ShapeId, anchor: CharRef): number {
    return this.#shapes.get(id)?.text?.indexOf(anchor) ?? 0;
  }

  /**
   * Replica that last wrote a property, the visibility (`key` omitted) or,
   * with `shape` null, a meta key. Undo uses it to touch only its own writes.
   */
  lastWriter(shape: ShapeId | null, key?: string): ReplicaId | undefined {
    if (shape === null) return key === undefined ? undefined : this.#meta.get(key)?.ts.r;
    const record = this.#shapes.get(shape);
    if (!record) return undefined;
    return key === undefined ? record.visible.ts.r : record.props.get(key)?.ts.r;
  }

  /** Current value of one property (including deleted shapes); undefined if never set. */
  getProp(id: ShapeId, key: string): Json | undefined {
    return this.#shapes.get(id)?.props.get(key)?.value;
  }

  /** Deterministic, render-ready state of the board (MR-09). */
  materialize(): BoardState {
    const shapes: ShapeState[] = [];
    for (const shape of this.#shapes.values()) {
      if (shape.visible.value) shapes.push(toShapeState(shape));
    }
    shapes.sort(paintOrder);
    return { meta: registersToRecord(this.#meta), shapes };
  }

  /** An applied op by id, if it is still in the log. */
  getOp(id: OpId): Op | undefined {
    const entry = this.#log.get(id.r);
    return entry && id.c >= entry.base ? entry.ops[id.c - entry.base] : undefined;
  }

  /** Applied ops that a peer with version vector `vv` is missing, in causal order. */
  opsSince(vv: VersionVector): Op[] {
    const out: Op[] = [];
    for (const { r, from, to } of vvDiff(this.#vv, vv)) {
      const entry = this.#log.get(r);
      if (!entry || from < entry.base) throw new TooFarBehindError(r, from);
      out.push(...entry.ops.slice(from - entry.base, to - entry.base + 1));
    }
    // Lamport order is a linear extension of causality (and of per-replica order).
    return out.sort((a, b) => compareTimestamps(opTimestamp(a), opTimestamp(b)));
  }

  /** Subscribes to changes; returns the unsubscribe function. */
  onChange(listener: ChangeListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // ───────────────────────────── local edits ─────────────────────────────

  /**
   * Groups the ops produced by `fn` into one transaction: one `tx` id (one undo
   * step, PLAN §8.5) and a single change event. Nested calls join the outer one.
   */
  transact<T>(fn: () => T): T {
    if (this.#tx) return fn();
    this.#tx = { id: undefined, ops: [], shapes: new Set(), meta: false, before: [] };
    try {
      return fn();
    } finally {
      const tx = this.#tx;
      this.#tx = undefined;
      if (tx.ops.length > 0) {
        this.#emit({
          origin: 'local',
          ops: tx.ops,
          shapes: tx.shapes,
          meta: tx.meta,
          before: tx.before,
        });
      }
    }
  }

  /**
   * Creates a shape on top of the others (or at `z`) and returns its id.
   * `props` must not be mutated afterwards.
   */
  create(
    type: ShapeType,
    props: Readonly<Record<string, Json>>,
    options: { z?: string; points?: readonly Point[] } = {},
  ): ShapeId {
    const z = options.z ?? jitteredKeyBetween(this.#topZ(), null, this.#random);
    const op = this.#local(
      options.points
        ? { kind: 'create', type, props, z, points: options.points }
        : { kind: 'create', type, props, z },
    );
    return opIdKey(op.id);
  }

  set(shape: ShapeId, key: string, value: Json): void {
    this.#requireShape(shape);
    this.#local({ kind: 'set', shape, key, value });
  }

  setMany(shape: ShapeId, values: Readonly<Record<string, Json>>): void {
    this.#requireShape(shape);
    this.#local({ kind: 'setMany', shape, values });
  }

  delete(shape: ShapeId): void {
    this.#requireShape(shape);
    this.#local({ kind: 'delete', shape });
  }

  restore(shape: ShapeId): void {
    this.#requireShape(shape);
    this.#local({ kind: 'restore', shape });
  }

  /**
   * Inserts `text` at code-point `index` (clamped). Long texts are split into
   * runs of {@link MAX_TEXT_RUN} code points within one transaction.
   */
  insertText(shape: ShapeId, index: number, text: string): void {
    this.#requireShape(shape);
    this.insertTextAfter(shape, this.textAnchor(shape, index), text);
  }

  /** Deletes `count` code points starting at `index`. */
  deleteText(shape: ShapeId, index: number, count: number): void {
    this.#requireShape(shape);
    this.deleteChars(shape, this.#shapes.get(shape)?.text?.idsInRange(index, index + count) ?? []);
  }

  /**
   * Inserts `text` right after a char (or HEAD), wherever that char is now.
   * Returns the ids of the new chars, in order.
   */
  insertTextAfter(shape: ShapeId, after: CharRef, text: string): CharId[] {
    this.#requireShape(shape);
    const chars = codePoints(text);
    const ids: CharId[] = [];
    if (chars.length === 0) return ids;
    this.transact(() => {
      // Fugue (MR-10): the first run goes where it cannot interleave; the
      // next ones follow it as right children (they have none yet).
      let place = this.#shapes.get(shape)?.text?.placement(after) ?? { after };
      for (let i = 0; i < chars.length; i += MAX_TEXT_RUN) {
        const run = chars.slice(i, i + MAX_TEXT_RUN);
        const op = this.#local({ kind: 'textInsert', shape, ...place, chars: run.join('') });
        run.forEach((_, k) => ids.push(charId(op.id, k)));
        place = { after: charId(op.id, run.length - 1) };
      }
    });
    return ids;
  }

  /** Deletes the given chars that are still visible. */
  deleteChars(shape: ShapeId, ids: readonly CharId[]): void {
    this.#requireShape(shape);
    const text = this.#shapes.get(shape)?.text;
    const visible = text ? ids.filter((id) => text.isVisible(id)) : [];
    if (visible.length === 0) return;
    this.transact(() => {
      for (let i = 0; i < visible.length; i += MAX_TEXT_RUN) {
        this.#local({ kind: 'textDelete', shape, targets: visible.slice(i, i + MAX_TEXT_RUN) });
      }
    });
  }

  /** Replaces code points [start, end) with `text`, as one transaction (typing over a selection). */
  replaceText(shape: ShapeId, start: number, end: number, text: string): void {
    this.transact(() => {
      this.deleteText(shape, start, end - start);
      this.insertText(shape, start, text);
    });
  }

  setMeta(key: string, value: Json): void {
    this.#local({ kind: 'metaSet', key, value });
  }

  /** z key strictly between two existing keys (either may be null), e.g. for reordering. */
  zBetween(below: string | null, above: string | null): string {
    return jitteredKeyBetween(below, above, this.#random);
  }

  #requireShape(id: ShapeId): void {
    if (!this.#shapes.has(id)) throw new Error(`Unknown shape: ${id}`);
  }

  #topZ(): string | null {
    if (this.#topZCache !== undefined) return this.#topZCache;
    let top: string | null = null;
    for (const shape of this.#shapes.values()) {
      const z = zOf(shape);
      if (top === null || z > top) top = z;
    }
    this.#topZCache = top;
    return top;
  }

  #local(payload: OpPayload): Op {
    if (this.bufferedOwn > 0) {
      throw new Error('Own ops are still waiting for their dependencies; sync before editing');
    }
    const id: OpId = { r: this.replicaId, c: vvGet(this.#vv, this.replicaId) + 1 };
    const lamport = this.#clock.tick();
    const tx = this.#tx;
    const txId = tx ? (tx.id ??= opIdKey(id)) : undefined;
    const op = { ...payload, id, lamport, ...(txId === undefined ? {} : { tx: txId }) } as Op;
    const before = this.#before(op);
    const changed = this.#apply(op);
    if (tx) {
      tx.ops.push(op);
      tx.before.push(before);
      if (changed.shape !== undefined) tx.shapes.add(changed.shape);
      tx.meta ||= changed.meta;
    } else {
      this.#emit({
        origin: 'local',
        ops: [op],
        shapes: new Set(changed.shape === undefined ? [] : [changed.shape]),
        meta: changed.meta,
        before: [before],
      });
    }
    return op;
  }

  /** What a local op is about to overwrite (MR-13). */
  #before(op: Op): Before {
    switch (op.kind) {
      case 'create':
        return { kind: 'created', shape: opIdKey(op.id) };
      case 'set':
      case 'setMany': {
        const props = this.#shape(op.shape).props;
        const keys = op.kind === 'set' ? [op.key] : Object.keys(op.values);
        const values: Record<string, Json | undefined> = {};
        for (const key of keys) {
          Object.defineProperty(values, key, {
            value: props.get(key)?.value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return { kind: 'props', shape: op.shape, values };
      }
      case 'delete':
      case 'restore':
        return {
          kind: 'visibility',
          shape: op.shape,
          visible: this.#shape(op.shape).visible.value,
        };
      case 'metaSet':
        return { kind: 'meta', key: op.key, value: this.#meta.get(op.key)?.value };
      case 'textInsert':
        return {
          kind: 'inserted',
          shape: op.shape,
          chars: codePoints(op.chars).map((_, i) => charId(op.id, i)),
        };
      case 'textDelete':
        return {
          kind: 'deleted',
          shape: op.shape,
          runs: this.#shape(op.shape).text?.visibleRuns(op.targets) ?? [],
        };
    }
  }

  // ───────────────────────────── remote ops ─────────────────────────────

  /**
   * Integrates ops from another replica (any order, duplicates allowed).
   * Ops must be structurally valid (validated by `@trazo/protocol` at the edge).
   */
  applyRemote(ops: readonly Op[]): ApplyResult {
    let duplicates = 0;
    const candidates = new Set<ReplicaId>();
    const applied: Op[] = [];
    const shapes = new Set<ShapeId>();
    let meta = false;
    // Applies what is ready so far; only ops still waiting count against the limit (MR-04).
    const drain = () => {
      const done = this.#drain([...candidates]);
      candidates.clear();
      applied.push(...done.applied);
      for (const s of done.shapes) shapes.add(s);
      meta ||= done.meta;
    };
    const emit = () => {
      if (applied.length > 0) this.#emit({ origin: 'remote', ops: applied, shapes, meta });
    };
    for (const op of ops) {
      if (
        !isReplicaId(op.id.r) ||
        !isPositiveSafeInteger(op.id.c) ||
        !isPositiveSafeInteger(op.lamport)
      ) {
        throw new TypeError(`Malformed op id or lamport: ${JSON.stringify(op.id)}`);
      }
      const { r, c } = op.id;
      let queue = this.#pending.get(r);
      if (c <= vvGet(this.#vv, r) || queue?.has(c)) {
        duplicates++;
        continue;
      }
      if (this.#pendingCount >= this.#maxBuffered) {
        drain();
        if (this.#pendingCount >= this.#maxBuffered) {
          emit();
          throw new BufferOverflowError(this.#maxBuffered);
        }
        queue = this.#pending.get(r); // the drain may have emptied and dropped it
      }
      if (!queue) this.#pending.set(r, (queue = new Map<number, Op>()));
      queue.set(c, op);
      this.#pendingCount++;
      candidates.add(r);
    }

    drain();
    emit();
    return { applied: applied.length, buffered: this.#pendingCount, duplicates };
  }

  /** Applies every buffered op of `work`'s replicas that became ready, transitively. */
  #drain(work: ReplicaId[]): { applied: Op[]; shapes: Set<ShapeId>; meta: boolean } {
    const applied: Op[] = [];
    const shapes = new Set<ShapeId>();
    let meta = false;
    while (work.length > 0) {
      const r = work.pop() as ReplicaId;
      const queue = this.#pending.get(r);
      const next = queue?.get(vvGet(this.#vv, r) + 1);
      if (!queue || !next) continue;
      const missing = this.#missingDependency(next);
      if (missing !== undefined) {
        let waiting = this.#waitingOn.get(missing);
        if (!waiting) this.#waitingOn.set(missing, (waiting = new Set()));
        waiting.add(r);
        continue;
      }
      queue.delete(next.id.c);
      if (queue.size === 0) this.#pending.delete(r);
      this.#pendingCount--;
      this.#clock.observe(next.lamport);
      const changed = this.#apply(next);
      applied.push(next);
      if (changed.shape !== undefined) shapes.add(changed.shape);
      meta ||= changed.meta;
      work.push(r);
      if (next.kind === 'create' || next.kind === 'textInsert') {
        const key = opIdKey(next.id);
        const waiting = this.#waitingOn.get(key);
        if (waiting) {
          this.#waitingOn.delete(key);
          work.push(...waiting);
        }
      }
    }
    return { applied, shapes, meta };
  }

  /**
   * Key of an op this op depends on and that has not been applied yet: the
   * shape's create (MR-04) or the insert of a referenced char (MR-10).
   */
  #missingDependency(op: Op): string | undefined {
    if (op.kind === 'create' || op.kind === 'metaSet') return undefined;
    if (this.#purged.has(op.shape)) return undefined; // applied as a no-op
    if (!this.#shapes.has(op.shape)) return op.shape;
    const refs =
      op.kind === 'textInsert'
        ? op.before === undefined
          ? [op.after]
          : [op.after, op.before]
        : op.kind === 'textDelete'
          ? op.targets
          : [];
    for (const ref of refs) {
      if (ref === HEAD) continue;
      const parsed = parseCharId(ref);
      // Malformed or already-applied references never block; #apply ignores invalid ones.
      if (parsed && vvGet(this.#vv, parsed.op.r) < parsed.op.c) return opIdKey(parsed.op);
    }
    return undefined;
  }

  // ───────────────────────────── merge rules ─────────────────────────────

  /** Applies a ready op (contiguous and dependencies present). */
  #apply(op: Op): { shape: ShapeId | undefined; meta: boolean } {
    const ts = opTimestamp(op);
    const shapeId = op.kind === 'create' ? opIdKey(op.id) : opShape(op);
    if (shapeId !== undefined && this.#purged.has(shapeId)) {
      // MR-14: the shape is gone; the op still counts (per-replica contiguity).
      this.#appendToLog(op);
      return { shape: undefined, meta: false };
    }
    switch (op.kind) {
      case 'create': {
        const id = opIdKey(op.id);
        const props = new Map<string, Register<Json>>();
        for (const [key, value] of Object.entries(op.props)) props.set(key, { value, ts });
        props.set(Z_KEY, { value: op.z, ts });
        const top = this.#topZCache;
        if (top === null || (top !== undefined && op.z > top)) this.#topZCache = op.z;
        this.#shapes.set(id, {
          id,
          type: op.type,
          points: op.points,
          props,
          visible: { value: true, ts, c: op.id.c },
          text: undefined,
        });
        break;
      }
      case 'set':
        writeRegister(this.#shape(op.shape).props, op.key, op.value, ts);
        if (op.key === Z_KEY) this.#topZCache = undefined;
        break;
      case 'setMany': {
        const props = this.#shape(op.shape).props;
        if (Object.hasOwn(op.values, Z_KEY)) this.#topZCache = undefined;
        for (const [key, value] of Object.entries(op.values)) writeRegister(props, key, value, ts);
        break;
      }
      case 'delete':
      case 'restore': {
        const visible = this.#shape(op.shape).visible;
        if (compareTimestamps(ts, visible.ts) > 0) {
          visible.value = op.kind === 'restore';
          visible.ts = ts;
          visible.c = op.id.c;
        }
        break;
      }
      case 'metaSet':
        writeRegister(this.#meta, op.key, op.value, ts);
        break;
      case 'textInsert': {
        const shape = this.#shape(op.shape);
        shape.text ??= new RgaText();
        // Invalid references (MR-10) make the op a no-op on every replica alike.
        shape.text.insert(op.after, op.id, ts, codePoints(op.chars), op.before);
        break;
      }
      case 'textDelete': {
        const shape = this.#shape(op.shape);
        shape.text ??= new RgaText();
        for (const target of op.targets) shape.text.delete(target);
        break;
      }
      default:
        // MR-08: unknown kinds from newer clients are counted but have no effect.
        break;
    }
    this.#appendToLog(op);
    return { shape: opShape(op), meta: op.kind === 'metaSet' };
  }

  #shape(id: ShapeId): ShapeRecord {
    const shape = this.#shapes.get(id);
    if (!shape) throw new Error(`Invariant violated: op applied before create of ${id}`);
    return shape;
  }

  #appendToLog(op: Op): void {
    const { r, c } = op.id;
    let entry = this.#log.get(r);
    if (!entry) this.#log.set(r, (entry = { base: c, ops: [] }));
    entry.ops.push(op);
    this.#vv = vvWith(this.#vv, r, c);
  }

  #emit(event: ChangeEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }

  // ───────────────────────────── snapshots ─────────────────────────────

  /** Full CRDT state (registers with timestamps, tombstones, buffered ops). */
  snapshot(): DocSnapshot {
    const shapes = [...this.#shapes.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((s): SnapshotShape => ({
        id: s.id,
        type: s.type,
        ...(s.points ? { points: s.points } : {}),
        visible:
          s.visible.c === undefined
            ? [s.visible.value, s.visible.ts.lamport, s.visible.ts.r]
            : [s.visible.value, s.visible.ts.lamport, s.visible.ts.r, s.visible.c],
        props: snapshotRegisters(s.props),
        ...(s.text ? { text: s.text.snapshot() } : {}),
      }));
    const pending = [...this.#pending.values()]
      .flatMap((queue) => [...queue.values()])
      .sort((a, b) => compareTimestamps(opTimestamp(a), opTimestamp(b)));
    return {
      format: 2,
      vv: this.#vv,
      lamport: this.#clock.value,
      meta: snapshotRegisters(this.#meta),
      shapes,
      pending,
      ...(this.#purged.size > 0 ? { purged: [...this.#purged].sort() } : {}),
    };
  }

  /**
   * Rebuilds a replica from a snapshot. Ops older than the snapshot are not in
   * its log: `opsSince` for them throws {@link TooFarBehindError}, except
   * `retained` ones: ops already reflected in the snapshot that must still be
   * served (an offline outbox, PLAN §8.2). Per replica they must be the
   * contiguous run of counters ending at the snapshot's version vector.
   */
  static fromSnapshot(
    snapshot: DocSnapshot,
    options: DocOptions,
    retained: readonly Op[] = [],
  ): Doc {
    const format: unknown = snapshot.format; // snapshots come from storage: check at runtime
    if (format !== 2) throw new Error(`Unsupported snapshot format: ${JSON.stringify(format)}`);
    const doc = new Doc(options);
    doc.#vv = snapshot.vv;
    if (snapshot.lamport > 0) doc.#clock.observe(snapshot.lamport);
    for (const [r, c] of Object.entries(snapshot.vv)) doc.#log.set(r, { base: c + 1, ops: [] });
    const byReplica = new Map<ReplicaId, Op[]>();
    for (const op of retained) {
      const list = byReplica.get(op.id.r);
      if (list) list.push(op);
      else byReplica.set(op.id.r, [op]);
    }
    for (const [r, ops] of byReplica) {
      ops.sort((a, b) => a.id.c - b.id.c);
      const top = vvGet(snapshot.vv, r);
      const first = ops[0] as Op;
      const contiguous = ops.every((op, i) => op.id.c === first.id.c + i);
      if (!contiguous || first.id.c + ops.length - 1 !== top) {
        throw new Error(`Retained ops of ${r} must be contiguous and end at counter ${top}`);
      }
      doc.#log.set(r, { base: first.id.c, ops });
    }
    for (const [key, value, lamport, r] of snapshot.meta)
      doc.#meta.set(key, { value, ts: { lamport, r } });
    for (const s of snapshot.shapes) {
      const props = new Map<string, Register<Json>>();
      for (const [key, value, lamport, r] of s.props) props.set(key, { value, ts: { lamport, r } });
      const [visible, lamport, r, c] = s.visible;
      doc.#shapes.set(s.id, {
        id: s.id,
        type: s.type,
        points: s.points,
        props,
        visible: { value: visible, ts: { lamport, r }, c },
        text: s.text ? RgaText.fromSnapshot(s.text) : undefined,
      });
    }
    for (const id of snapshot.purged ?? []) doc.#purged.add(id);
    doc.applyRemote(snapshot.pending);
    return doc;
  }
}

/** Convenience factory: `createDoc({ replicaId, random })`. */
export function createDoc(options: DocOptions): Doc {
  return new Doc(options);
}

function writeRegister(
  map: Map<string, Register<Json>>,
  key: string,
  value: Json,
  ts: Timestamp,
): void {
  const current = map.get(key);
  if (!current || compareTimestamps(ts, current.ts) > 0) map.set(key, { value, ts });
}

function zOf(shape: ShapeRecord): string {
  const z = shape.props.get(Z_KEY)?.value;
  return typeof z === 'string' ? z : '';
}

/**
 * Plain record from registers with sorted keys. Uses `defineProperty` so keys
 * coming from the network (e.g. `__proto__`) stay ordinary own properties.
 */
function registersToRecord(map: Map<string, Register<Json>>, skip?: string): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const key of [...map.keys()].sort()) {
    if (key === skip) continue;
    const value = (map.get(key) as Register<Json>).value;
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function toShapeState(shape: ShapeRecord): ShapeState {
  const props = registersToRecord(shape.props, Z_KEY);
  return {
    id: shape.id,
    type: shape.type,
    z: zOf(shape),
    props,
    ...(shape.points ? { points: shape.points } : {}),
    ...(shape.text ? { text: shape.text.toString() } : {}),
  };
}

/** MR-09: paint order is (z, id), so equal z keys still order deterministically. */
function paintOrder(a: ShapeState, b: ShapeState): number {
  if (a.z !== b.z) return a.z < b.z ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function snapshotRegisters(map: Map<string, Register<Json>>): SnapshotRegister[] {
  return [...map.keys()].sort().map((key) => {
    const { value, ts } = map.get(key) as Register<Json>;
    return [key, value, ts.lamport, ts.r] as const;
  });
}
