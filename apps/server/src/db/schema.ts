/** Database types for Kysely (docs/PLAN.md §7.2). Keep in sync with migrations.ts. */
import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type JsonColumn<T> = ColumnType<T, string, string>;

export interface BoardsTable {
  id: string;
  title: ColumnType<string, string | undefined, string>;
  edit_token_hash: Buffer;
  view_token_hash: Buffer;
  created_at: Timestamp;
  last_activity_at: Timestamp;
  /** Last time GC purged shapes (MR-14); null if never. */
  last_gc_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export interface OpsTable {
  board_id: string;
  replica: string;
  counter: number;
  lamport: number;
  kind: string;
  /** The full op as sent on the wire. */
  payload: JsonColumn<unknown>;
  received_at: Timestamp;
}

export interface SnapshotsTable {
  board_id: string;
  version: Generated<number>;
  vv: JsonColumn<Record<string, number>>;
  state: JsonColumn<unknown>;
  created_at: Timestamp;
}

export interface ReplicasTable {
  board_id: string;
  replica: string;
  last_ack_vv: JsonColumn<Record<string, number>>;
  last_seen_at: Timestamp;
}

export interface Database {
  boards: BoardsTable;
  ops: OpsTable;
  snapshots: SnapshotsTable;
  replicas: ReplicasTable;
}

export type Board = Selectable<BoardsTable>;
export type NewBoard = Insertable<BoardsTable>;
