/**
 * IndexedDB storage for offline-first boards (docs/PLAN.md §8.2).
 *
 * Per (board, replica): the latest snapshot of the doc and an outbox of the
 * replica's own ops. The outbox is written ahead (every local op, at once);
 * the snapshot is saved in batches, and in the same transaction the outbox
 * drops what is both in the snapshot and acknowledged by the server. So after
 * any crash, snapshot + outbox hold every counter this replica ever used.
 */
import type { DocSnapshot, Op } from '@trazo/crdt';
import type { DBSchema, IDBPDatabase } from 'idb';
import { openDB } from 'idb';

interface Schema extends DBSchema {
  snapshots: { key: string; value: { snapshot: DocSnapshot; savedAt: number } };
  outbox: { key: [string, number]; value: Op };
  pools: { key: string; value: readonly string[] };
}

export interface Stored {
  readonly snapshot: DocSnapshot | undefined;
  /** Own ops, by counter. */
  readonly outbox: readonly Op[];
}

const keyOf = (board: string, replica: string) => `${board}/${replica}`;

export class OfflineStorage {
  readonly #db: IDBPDatabase<Schema>;

  private constructor(db: IDBPDatabase<Schema>) {
    this.#db = db;
  }

  /** Opens the database; rejects where IndexedDB is unavailable (e.g. some private modes). */
  static async open(name = 'trazo'): Promise<OfflineStorage> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(database) {
        database.createObjectStore('snapshots');
        database.createObjectStore('outbox');
        database.createObjectStore('pools');
      },
    });
    return new OfflineStorage(db);
  }

  close(): void {
    this.#db.close();
  }

  async load(board: string, replica: string): Promise<Stored> {
    const key = keyOf(board, replica);
    const tx = this.#db.transaction(['snapshots', 'outbox'], 'readonly');
    const [record, outbox] = await Promise.all([
      tx.objectStore('snapshots').get(key),
      tx.objectStore('outbox').getAll(IDBKeyRange.bound([key, 0], [key, Infinity])),
      tx.done,
    ]);
    return { snapshot: record?.snapshot, outbox };
  }

  async append(board: string, replica: string, ops: readonly Op[]): Promise<void> {
    if (ops.length === 0) return;
    const key = keyOf(board, replica);
    const tx = this.#db.transaction('outbox', 'readwrite');
    await Promise.all([...ops.map((op) => tx.store.put(op, [key, op.id.c])), tx.done]);
  }

  /** Saves the snapshot and drops outbox ops with counter ≤ `trimUpTo`, atomically. */
  async saveSnapshot(
    board: string,
    replica: string,
    snapshot: DocSnapshot,
    trimUpTo: number,
    now: number,
  ): Promise<void> {
    const key = keyOf(board, replica);
    const tx = this.#db.transaction(['snapshots', 'outbox'], 'readwrite');
    const writes: Promise<unknown>[] = [
      tx.objectStore('snapshots').put({ snapshot, savedAt: now }, key),
    ];
    if (trimUpTo > 0) {
      writes.push(tx.objectStore('outbox').delete(IDBKeyRange.bound([key, 0], [key, trimUpTo])));
    }
    await Promise.all([...writes, tx.done]);
  }

  /** Deletes a replica's snapshot and outbox and takes it out of the board's pool. */
  async forget(board: string, replica: string): Promise<void> {
    const key = keyOf(board, replica);
    const tx = this.#db.transaction(['snapshots', 'outbox', 'pools'], 'readwrite');
    const pools = tx.objectStore('pools');
    const ids = (await pools.get(board)) ?? [];
    await Promise.all([
      tx.objectStore('snapshots').delete(key),
      tx.objectStore('outbox').delete(IDBKeyRange.bound([key, 0], [key, Infinity])),
      pools.put(
        ids.filter((id) => id !== replica),
        board,
      ),
      tx.done,
    ]);
  }

  /** Deletes everything stored for a board, for every replica (the board was deleted). */
  async forgetBoard(board: string): Promise<void> {
    const tx = this.#db.transaction(['snapshots', 'outbox', 'pools'], 'readwrite');
    const prefix = IDBKeyRange.bound(`${board}/`, `${board}/\uffff`);
    await Promise.all([
      tx.objectStore('snapshots').delete(prefix),
      tx
        .objectStore('outbox')
        .delete(IDBKeyRange.bound([`${board}/`, 0], [`${board}/\uffff`, Infinity])),
      tx.objectStore('pools').delete(board),
      tx.done,
    ]);
  }

  async pool(board: string): Promise<readonly string[]> {
    return (await this.#db.get('pools', board)) ?? [];
  }

  async addToPool(board: string, replica: string): Promise<void> {
    const tx = this.#db.transaction('pools', 'readwrite');
    const ids = (await tx.store.get(board)) ?? [];
    if (!ids.includes(replica)) await tx.store.put([...ids, replica], board);
    await tx.done;
  }
}
