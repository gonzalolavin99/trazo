/** Board persistence and access control (docs/PLAN.md §7.4). */
import { sql } from 'kysely';
import type { Db } from './db';
import { generateBoardId, generateToken, hashToken, tokenMatches } from './tokens';

export type Role = 'edit' | 'view';

export interface CreatedBoard {
  readonly id: string;
  readonly title: string;
  readonly editToken: string;
  readonly viewToken: string;
  readonly createdAt: Date;
}

export async function createBoard(db: Db, title: string): Promise<CreatedBoard> {
  const editToken = generateToken();
  const viewToken = generateToken();
  const row = await db
    .insertInto('boards')
    .values({
      id: generateBoardId(),
      title,
      edit_token_hash: hashToken(editToken),
      view_token_hash: hashToken(viewToken),
    })
    .returning(['id', 'title', 'created_at'])
    .executeTakeFirstOrThrow();
  return { id: row.id, title: row.title, editToken, viewToken, createdAt: row.created_at };
}

export type Authorization =
  | { readonly status: 'ok'; readonly role: Role; readonly title: string; readonly createdAt: Date }
  | { readonly status: 'not_found' }
  | { readonly status: 'bad_token' };

/** Resolves a token to a role. Both hashes are always compared (no timing hint). */
export async function authorize(db: Db, boardId: string, token: string): Promise<Authorization> {
  const board = await db
    .selectFrom('boards')
    .select(['title', 'created_at', 'edit_token_hash', 'view_token_hash'])
    .where('id', '=', boardId)
    .executeTakeFirst();
  if (!board) return { status: 'not_found' };
  const isEdit = tokenMatches(token, board.edit_token_hash);
  const isView = tokenMatches(token, board.view_token_hash);
  if (!isEdit && !isView) return { status: 'bad_token' };
  return {
    status: 'ok',
    role: isEdit ? 'edit' : 'view',
    title: board.title,
    createdAt: board.created_at,
  };
}

export interface NewTokens {
  readonly editToken: string;
  readonly viewToken: string;
}

/**
 * Replaces both tokens of a board (PLAN §7.4): the old edit and view links
 * stop working. Returns the new tokens, or undefined if the board is gone.
 */
export async function rotateTokens(db: Db, boardId: string): Promise<NewTokens | undefined> {
  const editToken = generateToken();
  const viewToken = generateToken();
  const row = await db
    .updateTable('boards')
    .set({ edit_token_hash: hashToken(editToken), view_token_hash: hashToken(viewToken) })
    .where('id', '=', boardId)
    .returning('id')
    .executeTakeFirst();
  return row ? { editToken, viewToken } : undefined;
}

/** Deletes a board and, by cascade, its ops, snapshots and replicas. */
export async function deleteBoard(db: Db, boardId: string): Promise<boolean> {
  const result = await db.deleteFrom('boards').where('id', '=', boardId).executeTakeFirst();
  return result.numDeletedRows > 0n;
}

/** Marks a board as used now (opening it counts, not only editing). */
export async function touchBoard(db: Db, boardId: string): Promise<void> {
  await db
    .updateTable('boards')
    .set({ last_activity_at: sql`now()` })
    .where('id', '=', boardId)
    .execute();
}

/**
 * Deletes boards nobody opened or edited since `before` (PLAN §10, privacy),
 * except the ones listed in `keep` (open right now). Returns their ids.
 */
export async function deleteInactiveBoards(
  db: Db,
  before: Date,
  keep: readonly string[] = [],
  limit = 500,
): Promise<string[]> {
  const stale = db
    .selectFrom('boards')
    .select('id')
    .where('last_activity_at', '<', before)
    .$if(keep.length > 0, (q) => q.where('id', 'not in', keep))
    .limit(limit);
  const rows = await db.deleteFrom('boards').where('id', 'in', stale).returning('id').execute();
  return rows.map((r) => r.id);
}
