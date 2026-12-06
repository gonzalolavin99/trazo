import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { migrations } from './migrations';
import type { Database } from './schema';

export type { Database } from './schema';
export type Db = Kysely<Database>;

/** int8 (counters, Lamport values) as JS numbers: they are always safe integers. */
const types = new pg.TypeOverrides();
types.setTypeParser(pg.types.builtins.INT8, Number);

export interface DbOptions {
  readonly max?: number;
  readonly ssl?: 'off' | 'require' | 'verify';
  /** CA certificate (PEM) for `ssl: 'verify'`; `\n` escapes are accepted. */
  readonly caCert?: string | undefined;
}

export function createDb(connectionString: string, options: DbOptions = {}): Db {
  const ssl =
    options.ssl === 'verify'
      ? { ca: options.caCert?.replace(/\\n/g, '\n'), rejectUnauthorized: true }
      : options.ssl === 'require'
        ? { rejectUnauthorized: false }
        : undefined;
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    types,
    ...(ssl ? { ssl } : {}),
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** Applies pending migrations; throws (with the failing migration) on error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- migrations run against any schema
export async function migrateToLatest(db: Kysely<any>): Promise<string[]> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(migrations) },
  });
  const { error, results = [] } = await migrator.migrateToLatest();
  const failed = results.find((r) => r.status === 'Error');
  if (error !== undefined || failed) {
    throw new Error(`Migration ${failed?.migrationName ?? '?'} failed`, { cause: error });
  }
  return results.map((r) => r.migrationName);
}
