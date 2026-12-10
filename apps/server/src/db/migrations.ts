/**
 * Forward-only migrations, listed in order (docs/PLAN.md §7.2). Never edit a
 * migration that has been released: add a new one.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { sql } from 'kysely';

export const migrations: Record<string, Migration> = {
  '0001_init': {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable('boards')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('title', 'text', (c) => c.notNull().defaultTo(''))
        .addColumn('edit_token_hash', 'bytea', (c) => c.notNull())
        .addColumn('view_token_hash', 'bytea', (c) => c.notNull())
        .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .addColumn('last_activity_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .execute();

      await db.schema
        .createTable('ops')
        .addColumn('board_id', 'text', (c) =>
          c.notNull().references('boards.id').onDelete('cascade'),
        )
        .addColumn('replica', 'text', (c) => c.notNull())
        .addColumn('counter', 'bigint', (c) => c.notNull())
        .addColumn('lamport', 'bigint', (c) => c.notNull())
        .addColumn('kind', 'text', (c) => c.notNull())
        .addColumn('payload', 'jsonb', (c) => c.notNull())
        .addColumn('received_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .addPrimaryKeyConstraint('ops_pkey', ['board_id', 'replica', 'counter'])
        .execute();
      await db.schema
        .createIndex('ops_board_lamport')
        .on('ops')
        .columns(['board_id', 'lamport'])
        .execute();

      await db.schema
        .createTable('snapshots')
        .addColumn('board_id', 'text', (c) =>
          c.notNull().references('boards.id').onDelete('cascade'),
        )
        .addColumn('version', 'integer', (c) => c.notNull().generatedByDefaultAsIdentity())
        .addColumn('vv', 'jsonb', (c) => c.notNull())
        .addColumn('state', 'jsonb', (c) => c.notNull())
        .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .addPrimaryKeyConstraint('snapshots_pkey', ['board_id', 'version'])
        .execute();

      await db.schema
        .createTable('replicas')
        .addColumn('board_id', 'text', (c) =>
          c.notNull().references('boards.id').onDelete('cascade'),
        )
        .addColumn('replica', 'text', (c) => c.notNull())
        .addColumn('last_ack_vv', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
        .addColumn('last_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
        .addPrimaryKeyConstraint('replicas_pkey', ['board_id', 'replica'])
        .execute();
    },
  },

  /**
   * Hosted Postgres (e.g. Supabase) may expose the public schema through a REST
   * API. Row level security with no policies denies that path entirely; the
   * server's role owns the tables and is not affected.
   */
  '0002_row_level_security': {
    async up(db: Kysely<unknown>) {
      for (const table of [
        'boards',
        'ops',
        'snapshots',
        'replicas',
        'kysely_migration',
        'kysely_migration_lock',
      ]) {
        await sql`alter table ${sql.table(table)} enable row level security`.execute(db);
      }
    },
  },

  /** Tombstone GC (MR-14, PLAN §7.3): when a board last purged shapes. */
  '0003_gc': {
    async up(db: Kysely<unknown>) {
      await db.schema.alterTable('boards').addColumn('last_gc_at', 'timestamptz').execute();
    },
  },
};
