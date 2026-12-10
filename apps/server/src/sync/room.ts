/**
 * One active board: the server's replica of the document, the connections
 * on it, and a queue that serializes every state change (validate → persist →
 * apply → broadcast) so the order seen by clients is the order persisted.
 */
import { randomInt } from 'node:crypto';
import type { Op, ShapeId, VersionVector } from '@trazo/crdt';
import { Doc, HEAD, opIdKey, parseCharId, vvGet, vvSize } from '@trazo/crdt';
import type { ErrorCode } from '@trazo/protocol';
import { LIMITS } from '@trazo/protocol';
import type { Db } from '../db';
import { canonicalJson } from './canonical';
import {
  compact,
  insertOps,
  lastGcAt,
  loadLatestSnapshot,
  loadOps,
  loadReplicas,
  markGc,
  receivedSince,
  saveSnapshot,
} from './store';

export const SERVER_REPLICA_ID = 'server';

const cryptoRandom = () => randomInt(2 ** 32) / 2 ** 32;

export interface Rejection {
  readonly code: ErrorCode;
  readonly message: string;
}

export interface Member {
  readonly replicaId: string;
}

/** Tombstone GC policy (PLAN §7.3, MR-14). */
export interface GcPolicy {
  readonly now: number;
  /** A replica not seen for this long is dead: GC stops waiting for it. */
  readonly replicaTtlMs: number;
  /** Deletes and ops younger than this are kept (undo, late peers, compaction). */
  readonly tombstoneTtlMs: number;
}

export interface GcResult {
  readonly purged: readonly ShapeId[];
  readonly compactedOps: number;
}

/** What every replica in `vvs` has seen, capped by what `cap` holds. */
export function stableVv(vvs: readonly VersionVector[], cap: VersionVector): VersionVector {
  const out: Record<string, number> = {};
  for (const [r, c] of Object.entries(cap)) {
    out[r] = Math.min(c, ...vvs.map((vv) => vvGet(vv, r)));
  }
  return out;
}

export class Room<M extends Member = Member> {
  readonly members = new Set<M>();
  #queue: Promise<unknown> = Promise.resolve();

  /** Size of the version vector at the last snapshot. */
  #snapshotSize: number;
  /** Version vector of the latest persisted snapshot, if any. */
  #snapshotVv: VersionVector | undefined;
  /** Last time GC purged shapes on this board (ms), or null. */
  lastGcAt: number | null;

  private constructor(
    readonly boardId: string,
    readonly doc: Doc,
    readonly snapshotEvery: number,
    snapshotVv: VersionVector | undefined,
    gcAt: Date | null,
  ) {
    this.#snapshotSize = vvSize(doc.vv);
    this.#snapshotVv = snapshotVv;
    this.lastGcAt = gcAt?.getTime() ?? null;
  }

  /**
   * Loads a board: latest snapshot (if any) plus the ops after it (PLAN §7.2).
   * A snapshot is taken every `snapshotEvery` applied ops.
   */
  static async load<M extends Member>(
    db: Db,
    boardId: string,
    options: { snapshotEvery?: number } = {},
  ): Promise<Room<M>> {
    const docOptions = {
      replicaId: SERVER_REPLICA_ID,
      random: cryptoRandom,
      maxBuffered: Number.MAX_SAFE_INTEGER,
    };
    const snapshot = await loadLatestSnapshot(db, boardId);
    const doc = snapshot ? Doc.fromSnapshot(snapshot, docOptions) : new Doc(docOptions);
    doc.applyRemote(await loadOps(db, boardId, doc.vv));
    return new Room<M>(
      boardId,
      doc,
      options.snapshotEvery ?? 1000,
      snapshot?.vv,
      await lastGcAt(db, boardId),
    );
  }

  /** Runs `task` after every previously queued task; errors don't block the queue. */
  run<T>(task: () => Promise<T> | T): Promise<T> {
    const result = this.#queue.then(task);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /**
   * Checks ops sent by `author` (docs/PROTOCOL.md "Validation"). Returns the new
   * ops to persist (retransmitted ones are dropped) or a rejection.
   */
  validate(author: string, ops: readonly Op[]): { ops: Op[] } | { reject: Rejection } {
    const fresh: Op[] = [];
    let next = vvGet(this.doc.vv, author) + 1;
    const createdHere = new Set<string>();
    let creates = 0;
    const maxLamport = this.doc.lamport + LIMITS.maxLamportSkew;

    for (const op of ops) {
      const fail = (message: string) => ({
        reject: { code: 'INVALID_OP' as const, message: `${opIdKey(op.id)}: ${message}` },
      });
      if (op.id.r !== author) return fail('ops must be authored by the connection’s replica');
      if (op.lamport > maxLamport) return fail('Lamport value too far ahead');
      if (op.id.c < next) {
        const stored = this.doc.getOp(op.id);
        if (stored && canonicalJson(stored) === canonicalJson(op)) continue; // retransmit
        if (fresh.some((f) => f.id.c === op.id.c)) return fail('duplicate op in message');
        return fail('counter already used with a different payload');
      }
      if (op.id.c !== next) return fail(`expected counter ${next}`);
      next++;
      if (op.kind === 'create') {
        createdHere.add(opIdKey(op.id));
        creates++;
      } else if (
        op.kind !== 'metaSet' &&
        !this.doc.hasShape(op.shape) &&
        !this.doc.isPurged(op.shape) && // a no-op, but its counter must be stored (MR-14)
        !createdHere.has(op.shape)
      ) {
        return fail(`unknown shape ${op.shape}`);
      }
      // Text ops may only reference chars the server has, or that this
      // message created before them: the server never buffers (MR-10).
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
        const target = parseCharId(ref)?.op;
        const known =
          target !== undefined &&
          (vvGet(this.doc.vv, target.r) >= target.c || (target.r === author && target.c < op.id.c));
        if (!known) return fail(`unknown char ${ref}`);
      }
      fresh.push(op);
    }
    if (creates > 0 && this.doc.shapeIds().length + creates > LIMITS.maxShapesPerBoard) {
      return {
        reject: {
          code: 'LIMIT_EXCEEDED',
          message: `A board holds at most ${LIMITS.maxShapesPerBoard} shapes`,
        },
      };
    }
    return { ops: fresh };
  }

  /** Persists then applies validated ops. Call inside `run`. */
  /** Persists then applies validated ops; returns how long each step took, in seconds. */
  async commit(db: Db, ops: readonly Op[]): Promise<{ persist: number; apply: number }> {
    const started = performance.now();
    await insertOps(db, this.boardId, ops);
    const persisted = performance.now();
    const result = this.doc.applyRemote(ops);
    const applied = performance.now();
    if (result.buffered > 0) {
      // Validation guarantees readiness; anything else is a bug worth crashing loudly on.
      throw new Error(`Invariant violated: ${result.buffered} ops buffered on the server`);
    }
    if (vvSize(this.doc.vv) - this.#snapshotSize >= this.snapshotEvery) await this.snapshot(db);
    return { persist: (persisted - started) / 1000, apply: (applied - persisted) / 1000 };
  }

  /** Persists a snapshot of the current state. Call inside `run`. */
  async snapshot(db: Db): Promise<void> {
    const snapshot = this.doc.snapshot();
    await saveSnapshot(db, this.boardId, snapshot);
    this.#snapshotSize = vvSize(this.doc.vv);
    this.#snapshotVv = snapshot.vv;
  }

  /**
   * Tombstone GC and compaction (PLAN §7.3, MR-14). Call inside `run`.
   *
   * Purges deleted shapes whose delete every live replica has acknowledged
   * and that is older than the tombstone TTL; then drops persisted ops that
   * the latest snapshot covers and that are older than the same TTL. The
   * caller tells connected clients which shapes were purged.
   */
  async gc(db: Db, policy: GcPolicy): Promise<GcResult> {
    const cutoff = new Date(policy.now - policy.tombstoneTtlMs);
    const live = (await loadReplicas(db, this.boardId)).filter(
      (r) => r.lastSeenAt.getTime() >= policy.now - policy.replicaTtlMs,
    );
    const stable = stableVv(
      live.map((r) => r.lastAckVv),
      this.doc.vv,
    );
    const candidates = this.doc.purgeCandidates(stable);
    const recent = await receivedSince(
      db,
      this.boardId,
      candidates.map((c) => c.deletedBy),
      cutoff,
    );
    const purged = this.doc.purge(
      candidates.filter((c) => !recent.has(opIdKey(c.deletedBy))).map((c) => c.shape),
    );
    if (purged.length > 0) {
      await this.snapshot(db);
      await markGc(db, this.boardId, new Date(policy.now));
      this.lastGcAt = policy.now;
    }
    const compactedOps = this.#snapshotVv
      ? await compact(db, this.boardId, this.#snapshotVv, cutoff)
      : 0;
    return { purged, compactedOps };
  }
}
