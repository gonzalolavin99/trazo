/** Op and replica persistence (docs/PLAN.md §7.2). */
import type { DocSnapshot, Op, OpId, VersionVector } from '@trazo/crdt';
import { opIdKey, vvMerge } from '@trazo/crdt';
import { sql } from 'kysely';
import type { Db } from '../db';

/** Persisted ops of a board not covered by `after`, in causal (Lamport) order. */
export async function loadOps(db: Db, boardId: string, after: VersionVector = {}): Promise<Op[]> {
  const rows = await db
    .selectFrom('ops')
    .select('payload')
    .where('board_id', '=', boardId)
    .where(
      'counter',
      '>',
      sql<number>`coalesce((${JSON.stringify(after)}::jsonb ->> replica)::bigint, 0)`,
    )
    .orderBy('lamport')
    .orderBy('replica')
    .orderBy('counter')
    .execute();
  return rows.map((r) => r.payload as Op);
}

/** Persists ops atomically and bumps the board's activity time. */
export async function insertOps(db: Db, boardId: string, ops: readonly Op[]): Promise<void> {
  if (ops.length === 0) return;
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('ops')
      .values(
        ops.map((op) => ({
          board_id: boardId,
          replica: op.id.r,
          counter: op.id.c,
          lamport: op.lamport,
          kind: op.kind,
          payload: JSON.stringify(op),
        })),
      )
      .execute();
    await trx
      .updateTable('boards')
      .set({ last_activity_at: sql`now()` })
      .where('id', '=', boardId)
      .execute();
  });
}

/** Records what a replica has acknowledged (used by tombstone GC, PLAN §7.3). */
export async function recordAck(
  db: Db,
  boardId: string,
  replica: string,
  vv: VersionVector,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const current = await trx
      .selectFrom('replicas')
      .select('last_ack_vv')
      .where('board_id', '=', boardId)
      .where('replica', '=', replica)
      .forUpdate()
      .executeTakeFirst();
    const merged = vvMerge(current?.last_ack_vv ?? {}, vv);
    await trx
      .insertInto('replicas')
      .values({ board_id: boardId, replica, last_ack_vv: JSON.stringify(merged) })
      .onConflict((oc) =>
        oc.columns(['board_id', 'replica']).doUpdateSet({
          last_ack_vv: JSON.stringify(merged),
          last_seen_at: sql`now()`,
        }),
      )
      .execute();
  });
}

/** Latest snapshot of a board, if any (PLAN §7.2). */
export async function loadLatestSnapshot(
  db: Db,
  boardId: string,
): Promise<DocSnapshot | undefined> {
  const row = await db
    .selectFrom('snapshots')
    .select('state')
    .where('board_id', '=', boardId)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.state as DocSnapshot | undefined;
}

export async function saveSnapshot(db: Db, boardId: string, snapshot: DocSnapshot): Promise<void> {
  await db
    .insertInto('snapshots')
    .values({ board_id: boardId, vv: JSON.stringify(snapshot.vv), state: JSON.stringify(snapshot) })
    .execute();
}

export interface ReplicaRow {
  readonly replica: string;
  readonly lastAckVv: VersionVector;
  readonly lastSeenAt: Date;
}

/** Every replica that ever joined or acked the board (PLAN §7.3). */
export async function loadReplicas(db: Db, boardId: string): Promise<ReplicaRow[]> {
  const rows = await db
    .selectFrom('replicas')
    .select(['replica', 'last_ack_vv', 'last_seen_at'])
    .where('board_id', '=', boardId)
    .execute();
  return rows.map((r) => ({
    replica: r.replica,
    lastAckVv: r.last_ack_vv,
    lastSeenAt: r.last_seen_at,
  }));
}

export async function loadReplica(
  db: Db,
  boardId: string,
  replica: string,
): Promise<ReplicaRow | undefined> {
  const row = await db
    .selectFrom('replicas')
    .select(['replica', 'last_ack_vv', 'last_seen_at'])
    .where('board_id', '=', boardId)
    .where('replica', '=', replica)
    .executeTakeFirst();
  return row && { replica: row.replica, lastAckVv: row.last_ack_vv, lastSeenAt: row.last_seen_at };
}

/** Keys of the ops among `ids` received at or after `since`. */
export async function receivedSince(
  db: Db,
  boardId: string,
  ids: readonly OpId[],
  since: Date,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectFrom('ops')
    .select(['replica', 'counter'])
    .where('board_id', '=', boardId)
    .where('received_at', '>=', since)
    .where((eb) =>
      eb.or(ids.map((id) => eb.and([eb('replica', '=', id.r), eb('counter', '=', id.c)]))),
    )
    .execute();
  return new Set(rows.map((r) => opIdKey({ r: r.replica, c: r.counter })));
}

export async function lastGcAt(db: Db, boardId: string): Promise<Date | null> {
  const row = await db
    .selectFrom('boards')
    .select('last_gc_at')
    .where('id', '=', boardId)
    .executeTakeFirst();
  return row?.last_gc_at ?? null;
}

export async function markGc(db: Db, boardId: string, at: Date): Promise<void> {
  await db.updateTable('boards').set({ last_gc_at: at }).where('id', '=', boardId).execute();
}

/**
 * Compaction (PLAN §7.3): drops ops covered by the snapshot with version
 * vector `covered` and received before `before`, and every snapshot but the
 * latest. Loading needs only the latest snapshot plus the ops after it.
 */
export async function compact(
  db: Db,
  boardId: string,
  covered: VersionVector,
  before: Date,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const deleted = await trx
      .deleteFrom('ops')
      .where('board_id', '=', boardId)
      .where('received_at', '<', before)
      .where(
        'counter',
        '<=',
        sql<number>`coalesce((${JSON.stringify(covered)}::jsonb ->> replica)::bigint, 0)`,
      )
      .executeTakeFirst();
    await trx
      .deleteFrom('snapshots')
      .where('board_id', '=', boardId)
      .where(
        'version',
        '<',
        trx
          .selectFrom('snapshots')
          .select((eb) => eb.fn.max('version').as('v'))
          .where('board_id', '=', boardId),
      )
      .execute();
    return Number(deleted.numDeletedRows);
  });
}
