/** Board persistence and access control (docs/PLAN.md §7.4). */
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
