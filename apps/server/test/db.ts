/**
 * Throwaway databases for integration tests: each test file gets its own
 * database, migrated from scratch and dropped afterwards.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { Db } from '../src/db';
import { createDb, migrateToLatest } from '../src/db';

export const ADMIN_URL = process.env.DATABASE_URL ?? 'postgres://trazo:trazo@localhost:5432/trazo';

export interface TestDb {
  readonly db: Db;
  readonly url: string;
  drop(): Promise<void>;
}

export async function createTestDb(options: { migrate?: boolean } = {}): Promise<TestDb> {
  const name = `trazo_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const db = createDb(url.toString(), { max: 4 });
  if (options.migrate !== false) await migrateToLatest(db);

  return {
    db,
    url: url.toString(),
    async drop() {
      await db.destroy();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
