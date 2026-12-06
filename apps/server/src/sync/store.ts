/** Op and replica persistence (docs/PLAN.md §7.2). */
import type { DocSnapshot, Op, VersionVector } from '@trazo/crdt';
import { vvMerge } from '@trazo/crdt';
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
