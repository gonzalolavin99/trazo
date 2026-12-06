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
  /** Visibility register driven by create/delete/restore (MR-05). */
  readonly visible: Register<boolean>;
}

/** Materialized, render-ready shape. Keys of `props` are sorted. */
export interface ShapeState {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly z: string;
  readonly props: Readonly<Record<string, Json>>;
  readonly points?: readonly Point[];
}

/** Materialized board: visible shapes in paint order (MR-09). */
export interface BoardState {
  readonly meta: Readonly<Record<string, Json>>;
  readonly shapes: readonly ShapeState[];
}

export interface ChangeEvent {
  readonly origin: 'local' | 'remote';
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
  readonly format: 1;
  readonly vv: VersionVector;
  readonly lamport: number;
  readonly meta: readonly SnapshotRegister[];
  readonly shapes: readonly SnapshotShape[];
  /** Ops received but not yet applied. */
  readonly pending: readonly Op[];
}

type SnapshotRegister = readonly [key: string, value: Json, lamport: number, replica: ReplicaId];

interface SnapshotShape {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly points?: readonly Point[];
  readonly visible: readonly [value: boolean, lamport: number, replica: ReplicaId];
  readonly props: readonly SnapshotRegister[];
}

const DEFAULT_MAX_BUFFERED = 10_000;

export class Doc {
  readonly replicaId: ReplicaId;
  readonly #random: Random;
  readonly #maxBuffered: number;
  readonly #clock: LamportClock;
  #vv: VersionVector = EMPTY_VV;

  readonly #shapes = new Map<ShapeId, ShapeRecord>();
  readonly #meta = new Map<string, Register<Json>>();

  /** Applied ops per replica, in counter order; `base` is the counter of `ops[0]`. */
  readonly #log = new Map<ReplicaId, { base: number; ops: Op[] }>();
  /** Received ops that are not applied yet, per replica and counter. */
  readonly #pending = new Map<ReplicaId, Map<number, Op>>();
  #pendingCount = 0;
  /** Replicas whose next op waits for a shape to be created. */
  readonly #waitingOnShape = new Map<ShapeId, Set<ReplicaId>>();

  readonly #listeners = new Set<ChangeListener>();
  #tx: { id: string | undefined; ops: Op[]; shapes: Set<ShapeId>; meta: boolean } | undefined;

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

  /** Whether the shape exists (it may be deleted). */
  hasShape(id: ShapeId): boolean {
    return this.#shapes.has(id);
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
    this.#tx = { id: undefined, ops: [], shapes: new Set(), meta: false };
    try {
      return fn();
    } finally {
      const tx = this.#tx;
      this.#tx = undefined;
      if (tx.ops.length > 0) {
        this.#emit({ origin: 'local', ops: tx.ops, shapes: tx.shapes, meta: tx.meta });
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
    let top: string | null = null;
    for (const shape of this.#shapes.values()) {
      const z = zOf(shape);
      if (top === null || z > top) top = z;
    }
    return top;
  }

  #local(payload: OpPayload): Op {
    const id: OpId = { r: this.replicaId, c: vvGet(this.#vv, this.replicaId) + 1 };
    const lamport = this.#clock.tick();
    const tx = this.#tx;
    const txId = tx ? (tx.id ??= opIdKey(id)) : undefined;
    const op = { ...payload, id, lamport, ...(txId === undefined ? {} : { tx: txId }) } as Op;
    const changed = this.#apply(op);
    if (tx) {
      tx.ops.push(op);
      if (changed.shape !== undefined) tx.shapes.add(changed.shape);
      tx.meta ||= changed.meta;
    } else {
      this.#emit({
        origin: 'local',
        ops: [op],
        shapes: new Set(changed.shape === undefined ? [] : [changed.shape]),
        meta: changed.meta,
      });
    }
    return op;
  }

  // ───────────────────────────── remote ops ─────────────────────────────

  /**
   * Integrates ops from another replica (any order, duplicates allowed).
   * Ops must be structurally valid (validated by `@trazo/protocol` at the edge).
   */
  applyRemote(ops: readonly Op[]): ApplyResult {
    let duplicates = 0;
    const candidates = new Set<ReplicaId>();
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
      if (this.#pendingCount >= this.#maxBuffered) throw new BufferOverflowError(this.#maxBuffered);
      if (!queue) this.#pending.set(r, (queue = new Map<number, Op>()));
      queue.set(c, op);
      this.#pendingCount++;
      candidates.add(r);
    }

    const applied: Op[] = [];
    const shapes = new Set<ShapeId>();
    let meta = false;
    const work = [...candidates];
    while (work.length > 0) {
      const r = work.pop() as ReplicaId;
      const queue = this.#pending.get(r);
      const next = queue?.get(vvGet(this.#vv, r) + 1);
      if (!queue || !next) continue;
      const missing = this.#missingShape(next);
      if (missing !== undefined) {
        let waiting = this.#waitingOnShape.get(missing);
        if (!waiting) this.#waitingOnShape.set(missing, (waiting = new Set()));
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
      if (next.kind === 'create') {
        const id = opIdKey(next.id);
        const waiting = this.#waitingOnShape.get(id);
        if (waiting) {
          this.#waitingOnShape.delete(id);
          work.push(...waiting);
        }
      }
    }

    if (applied.length > 0) this.#emit({ origin: 'remote', ops: applied, shapes, meta });
    return { applied: applied.length, buffered: this.#pendingCount, duplicates };
  }

  /** Shape an op depends on that has not been created yet (MR-04). */
  #missingShape(op: Op): ShapeId | undefined {
    if (op.kind === 'create' || op.kind === 'metaSet') return undefined;
    return this.#shapes.has(op.shape) ? undefined : op.shape;
  }

  // ───────────────────────────── merge rules ─────────────────────────────

  /** Applies a ready op (contiguous and dependencies present). */
  #apply(op: Op): { shape: ShapeId | undefined; meta: boolean } {
    const ts = opTimestamp(op);
    switch (op.kind) {
      case 'create': {
        const id = opIdKey(op.id);
        const props = new Map<string, Register<Json>>();
        for (const [key, value] of Object.entries(op.props)) props.set(key, { value, ts });
        props.set(Z_KEY, { value: op.z, ts });
        this.#shapes.set(id, {
          id,
          type: op.type,
          points: op.points,
          props,
          visible: { value: true, ts },
        });
        break;
      }
      case 'set':
        writeRegister(this.#shape(op.shape).props, op.key, op.value, ts);
        break;
      case 'setMany': {
        const props = this.#shape(op.shape).props;
        for (const [key, value] of Object.entries(op.values)) writeRegister(props, key, value, ts);
        break;
      }
      case 'delete':
      case 'restore': {
        const visible = this.#shape(op.shape).visible;
        if (compareTimestamps(ts, visible.ts) > 0) {
          visible.value = op.kind === 'restore';
          visible.ts = ts;
        }
        break;
      }
      case 'metaSet':
        writeRegister(this.#meta, op.key, op.value, ts);
        break;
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
        visible: [s.visible.value, s.visible.ts.lamport, s.visible.ts.r],
        props: snapshotRegisters(s.props),
      }));
    const pending = [...this.#pending.values()]
      .flatMap((queue) => [...queue.values()])
      .sort((a, b) => compareTimestamps(opTimestamp(a), opTimestamp(b)));
    return {
      format: 1,
      vv: this.#vv,
      lamport: this.#clock.value,
      meta: snapshotRegisters(this.#meta),
      shapes,
      pending,
    };
  }

  /**
   * Rebuilds a replica from a snapshot. Ops older than the snapshot are not in
   * its log: `opsSince` for them throws {@link TooFarBehindError}.
   */
  static fromSnapshot(snapshot: DocSnapshot, options: DocOptions): Doc {
    const format: unknown = snapshot.format; // snapshots come from storage: check at runtime
    if (format !== 1) throw new Error(`Unsupported snapshot format: ${JSON.stringify(format)}`);
    const doc = new Doc(options);
    doc.#vv = snapshot.vv;
    if (snapshot.lamport > 0) doc.#clock.observe(snapshot.lamport);
    for (const [r, c] of Object.entries(snapshot.vv)) doc.#log.set(r, { base: c + 1, ops: [] });
    for (const [key, value, lamport, r] of snapshot.meta)
      doc.#meta.set(key, { value, ts: { lamport, r } });
    for (const s of snapshot.shapes) {
      const props = new Map<string, Register<Json>>();
      for (const [key, value, lamport, r] of s.props) props.set(key, { value, ts: { lamport, r } });
      const [visible, lamport, r] = s.visible;
      doc.#shapes.set(s.id, {
        id: s.id,
        type: s.type,
        points: s.points,
        props,
        visible: { value: visible, ts: { lamport, r } },
      });
    }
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
