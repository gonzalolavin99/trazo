/**
 * Keeps a board's IndexedDB copy up to date (docs/PLAN.md §8.2): appends
 * every local op to the outbox right away, saves a snapshot shortly after
 * changes (and when the page is hidden), and trims what the server has.
 */
import type { Doc, Op, VersionVector } from '@trazo/crdt';
import { vvGet } from '@trazo/crdt';
import type { ServerMessage } from '@trazo/protocol';
import type { OfflineStorage } from './storage';

/** The part of SyncClient this needs. */
export interface SyncSource {
  readonly doc: Doc;
  onDoc(listener: (doc: Doc) => void): () => void;
  onMessage(listener: (message: ServerMessage) => void): () => void;
}

export interface PersistenceOptions {
  /** Delay between a change and the snapshot save. */
  readonly saveMs?: number;
  readonly now?: () => number;
  /** Reports storage failures (quota, private mode); editing continues in memory. */
  readonly onError?: (error: unknown) => void;
}

export class Persistence {
  readonly #storage: Pick<OfflineStorage, 'append' | 'saveSnapshot' | 'forget'>;
  readonly #board: string;
  readonly #source: SyncSource;
  readonly #saveMs: number;
  readonly #now: () => number;
  readonly #onError: (error: unknown) => void;
  #doc: Doc;
  /** Own counter the server has acknowledged. */
  #acked = 0;
  /** Serializes writes so appends and saves land in order. */
  #queue: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #cleanups: (() => void)[] = [];

  constructor(
    storage: Pick<OfflineStorage, 'append' | 'saveSnapshot' | 'forget'>,
    board: string,
    source: SyncSource,
    options: PersistenceOptions = {},
  ) {
    this.#storage = storage;
    this.#board = board;
    this.#source = source;
    this.#doc = source.doc;
    this.#saveMs = options.saveMs ?? 1000;
    this.#now = options.now ?? Date.now;
    this.#onError = options.onError ?? (() => undefined);
  }

  #discarded = false;

  start(): void {
    let unwatch = this.#watch(this.#doc);
    this.#cleanups.push(
      () => {
        unwatch();
      },
      this.#source.onDoc((doc) => {
        // The server replaced the doc (snapshot rebase): follow it and save at once.
        unwatch();
        this.#doc = doc;
        unwatch = this.#watch(doc);
        void this.save();
      }),
      this.#source.onMessage((message) => {
        if (message.type === 'ack' || message.type === 'welcome') this.#ack(message.vv);
      }),
    );
    void this.save();
  }

  /** Stops listening; pending writes still complete (await `flush`). */
  stop(): void {
    clearTimeout(this.#timer);
    this.#cleanups.splice(0).forEach((c) => {
      c();
    });
  }

  /**
   * Stops for good and deletes this replica's offline copy, after pending
   * writes (TOO_FAR_BEHIND: the copy can never be merged, PLAN §7.3).
   */
  async discard(): Promise<void> {
    this.stop();
    this.#discarded = true;
    await this.flush();
    await this.#storage.forget(this.#board, this.#doc.replicaId);
  }

  /** Saves a snapshot now (page hidden, before unload) and waits for every pending write. */
  save(): Promise<void> {
    if (this.#discarded) return this.flush();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const doc = this.#doc;
    const snapshot = doc.snapshot();
    const trim = Math.min(this.#acked, vvGet(snapshot.vv, doc.replicaId));
    return this.#enqueue(() =>
      this.#storage.saveSnapshot(this.#board, doc.replicaId, snapshot, trim, this.#now()),
    );
  }

  /** Resolves when every write queued so far has finished. */
  flush(): Promise<void> {
    return this.#queue;
  }

  #watch(doc: Doc): () => void {
    return doc.onChange((event) => {
      if (event.origin === 'local') {
        const own: Op[] = event.ops.filter((op) => op.id.r === doc.replicaId);
        void this.#enqueue(() => this.#storage.append(this.#board, doc.replicaId, own));
      }
      this.#timer ??= setTimeout(() => {
        void this.save();
      }, this.#saveMs);
    });
  }

  #ack(vv: VersionVector): void {
    this.#acked = Math.max(this.#acked, vvGet(vv, this.#doc.replicaId));
  }

  #enqueue(write: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(write).catch((error: unknown) => {
      this.#onError(error);
    });
    return this.#queue;
  }
}
