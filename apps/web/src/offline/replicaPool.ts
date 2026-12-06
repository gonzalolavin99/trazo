/**
 * Replica identity per tab (docs/PLAN.md §8.2): a tab takes a free id from the
 * board's pool, holding a Web Lock on it for as long as the page lives, so ids
 * and their counters are reused across reloads and two tabs never share one.
 */

/** The part of `navigator.locks` used here (injectable for tests). */
export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
}

export interface PoolStorage {
  pool(board: string): Promise<readonly string[]>;
  addToPool(board: string, replica: string): Promise<void>;
}

export interface Lease {
  readonly replicaId: string;
  /** Whether the id is exclusively ours (false: no Web Locks, a fresh id per load). */
  readonly reusable: boolean;
  release(): void;
}

/** Pools stop growing here; extra tabs then get one-off ids. */
export const MAX_POOL = 16;

/** Tries to take a lock without waiting; resolves to its release function, or null. */
function tryLock(locks: LockManagerLike, name: string): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve(null);
          return;
        }
        // Holding the callback's promise open holds the lock.
        return new Promise<void>((release) => {
          resolve(() => {
            release();
          });
        });
      })
      .catch(reject);
  });
}

export async function acquireReplica(
  board: string,
  storage: PoolStorage | undefined,
  locks: LockManagerLike | undefined,
  newId: () => string,
): Promise<Lease> {
  if (!locks || !storage) return { replicaId: newId(), reusable: false, release: () => undefined };
  const pool = await storage.pool(board);
  for (const id of pool) {
    const release = await tryLock(locks, `trazo:replica:${board}:${id}`);
    if (release) return { replicaId: id, reusable: true, release };
  }
  const id = newId();
  const release = await tryLock(locks, `trazo:replica:${board}:${id}`);
  if (release && pool.length < MAX_POOL) {
    await storage.addToPool(board, id);
    return { replicaId: id, reusable: true, release };
  }
  release?.();
  return { replicaId: id, reusable: false, release: () => undefined };
}
