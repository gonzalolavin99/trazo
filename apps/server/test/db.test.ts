import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateToLatest } from '../src/db';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

let t: TestDb;
beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb({ migrate: false });
});
afterAll(async () => {
  if (!hasTestDb) return;
  await t.drop();
});

describe.skipIf(!hasTestDb)('migrations', () => {
  it('apply from an empty database and are idempotent', async () => {
    expect(await migrateToLatest(t.db)).toEqual([
      '0001_init',
      '0002_row_level_security',
      '0003_gc',
    ]);
    expect(await migrateToLatest(t.db)).toEqual([]);
    const { rows } = await sql<{ table_name: string }>`
      select table_name from information_schema.tables
      where table_schema = 'public' and table_name not like 'kysely_%' order by table_name`.execute(
      t.db,
    );
    expect(rows.map((r) => r.table_name)).toEqual(['boards', 'ops', 'replicas', 'snapshots']);
    const rls = await sql<{ relname: string; relrowsecurity: boolean }>`
      select relname, relrowsecurity from pg_class
      where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`.execute(t.db);
    expect(rls.rows.every((r) => r.relrowsecurity)).toBe(true);
    expect(rls.rows).toHaveLength(6);
  });

  it('reads int8 columns as numbers and enforces the op primary key', async () => {
    await t.db
      .insertInto('boards')
      .values({
        id: 'board_0001',
        edit_token_hash: Buffer.alloc(32),
        view_token_hash: Buffer.alloc(32),
      })
      .execute();
    const op = {
      board_id: 'board_0001',
      replica: 'r',
      counter: 1,
      lamport: 2 ** 40,
      kind: 'delete',
      payload: JSON.stringify({ any: 'op' }),
    };
    await t.db.insertInto('ops').values(op).execute();
    const row = await t.db.selectFrom('ops').selectAll().executeTakeFirstOrThrow();
    expect(row.lamport).toBe(2 ** 40);
    expect(row.payload).toEqual({ any: 'op' });
    await expect(t.db.insertInto('ops').values(op).execute()).rejects.toThrow(/duplicate key/);
    await t.db.deleteFrom('boards').execute();
    expect(await t.db.selectFrom('ops').selectAll().execute()).toEqual([]); // cascade
  });
});
