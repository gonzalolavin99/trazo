/**
 * Owns one board session: replica lease, offline copy, doc, React store and
 * sync client (docs/PLAN.md §8.2). Opens from IndexedDB first, then syncs.
 */
import type { Doc } from '@trazo/crdt';
import { useEffect, useState } from 'react';
import { BoardStore } from '../board/store';
import { Persistence } from '../offline/persistence';
import type { Lease } from '../offline/replicaPool';
import { acquireReplica } from '../offline/replicaPool';
import { restoreDoc, seedDoc } from '../offline/restore';
import type { Stored } from '../offline/storage';
import { OfflineStorage } from '../offline/storage';
import type { SyncStatus } from './client';
import { SyncClient } from './client';
import type { Identity } from './identity';
import type { PresenceFields } from './presence';
import { PresenceSender, PresenceStore } from './presence';

interface Params {
  readonly url: string;
  readonly boardId: string;
  readonly token: string | undefined;
  readonly identity: Identity;
  readonly newReplicaId: () => string;
  readonly random: () => number;
}

/** What the user can do when the server refuses this replica (TOO_FAR_BEHIND, PLAN §7.3). */
export interface Recovery {
  /** Own ops the server never acknowledged. */
  readonly unsent: () => number;
  readonly download: () => void;
  /** Forgets this device's copy of the board and reloads it from the server. */
  readonly startOver: () => Promise<void>;
}

const EMPTY: Stored = { snapshot: undefined, outbox: [] };

async function openStorage(): Promise<OfflineStorage | undefined> {
  try {
    return await OfflineStorage.open();
  } catch (error) {
    console.warn('Offline storage unavailable; this board lives in memory only.', error);
    return undefined;
  }
}

/** Restores the replica's offline copy; a corrupt one is set aside for a fresh replica. */
async function openDoc(
  storage: OfflineStorage | undefined,
  boardId: string,
  lease: Lease,
  newReplicaId: () => string,
  random: () => number,
): Promise<Doc> {
  const stored = storage ? await storage.load(boardId, lease.replicaId) : EMPTY;
  if (storage && !stored.snapshot && stored.outbox.length === 0) {
    const ids = (await storage.pool(boardId)).filter((id) => id !== lease.replicaId);
    const others = await Promise.all(
      ids.map(async (id) => ({ replicaId: id, stored: await storage.load(boardId, id) })),
    );
    const seeded = seedDoc(others, lease.replicaId, random);
    if (seeded) return seeded;
  }
  try {
    return restoreDoc(stored, lease.replicaId, random);
  } catch (error) {
    console.error('Could not restore the offline copy of this board.', error);
    return restoreDoc(EMPTY, newReplicaId(), random);
  }
}

export function useSync({ url, boardId, token, identity, newReplicaId, random }: Params) {
  const [store, setStore] = useState<BoardStore | null>(null);
  const [status, setStatus] = useState<SyncStatus>({ kind: 'connecting', pending: 0 });
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [live, setLive] = useState<{
    readonly presence: PresenceStore;
    readonly updatePresence: (fields: PresenceFields) => void;
    /** Stops syncing and deletes this board's offline copy (after deleting the board). */
    readonly forget: () => Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (token === undefined) return;
    // An object, so TypeScript does not narrow it across the awaits below.
    const effect = { cancelled: false };
    let teardown: (() => void) | undefined;

    void (async () => {
      const storage = await openStorage();
      const lease = await acquireReplica(
        boardId,
        storage,
        typeof navigator !== 'undefined' ? navigator.locks : undefined,
        newReplicaId,
      );
      const doc = await openDoc(storage, boardId, lease, newReplicaId, random);
      if (effect.cancelled) {
        lease.release();
        storage?.close();
        return;
      }
      const client = new SyncClient({ url, boardId, token, ...identity, doc, random });
      const persistence = storage
        ? new Persistence(storage, boardId, client, {
            onError: (error) => {
              console.warn('Could not save this board offline.', error);
            },
          })
        : undefined;
      setRecovery({
        unsent: () => client.unsentOps().length,
        download: () => {
          const ops = client.unsentOps();
          const json = JSON.stringify(
            {
              trazo: 'unsent-ops',
              board: boardId,
              replica: lease.replicaId,
              exportedAt: new Date().toISOString(),
              ops,
            },
            null,
            2,
          );
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
          a.download = `trazo-${boardId}-unsent.json`;
          a.click();
        },
        startOver: async () => {
          client.stop();
          await persistence?.discard();
          location.reload();
        },
      });
      const save = () => {
        void persistence?.save();
      };
      const saveIfHidden = () => {
        if (document.visibilityState === 'hidden') save();
      };
      const presence = new PresenceStore();
      const sender = new PresenceSender((fields) => {
        const { selection, ...rest } = fields;
        client.sendPresence(
          selection === undefined ? rest : { ...rest, selection: [...selection] },
        );
      });
      const offMessages = client.onMessage((message) => {
        if (message.type === 'welcome') {
          // A (re)connection: peers will announce themselves again, and so do we.
          presence.clear();
          sender.resend();
        }
        presence.handle(message);
      });
      const expiry = setInterval(() => {
        presence.expire();
      }, 5000);
      const offStatus = client.onStatus(setStatus);
      const offDoc = client.onDoc((next) => {
        setStore(new BoardStore(next));
      });
      document.addEventListener('visibilitychange', saveIfHidden);
      window.addEventListener('pagehide', save);
      persistence?.start();
      client.start();
      sender.start();
      setStore(new BoardStore(doc));
      setLive({
        presence,
        updatePresence: (fields) => {
          sender.update(fields);
        },
        forget: async () => {
          client.stop();
          await persistence?.discard();
          await storage?.forgetBoard(boardId);
        },
      });
      teardown = () => {
        document.removeEventListener('visibilitychange', saveIfHidden);
        window.removeEventListener('pagehide', save);
        offStatus();
        offDoc();
        offMessages();
        clearInterval(expiry);
        sender.stop();
        client.stop();
        persistence?.stop();
        void (persistence?.save() ?? Promise.resolve()).finally(() => {
          lease.release();
          storage?.close();
        });
      };
    })();

    return () => {
      effect.cancelled = true;
      teardown?.();
      setStore(null);
      setLive(null);
    };
  }, [url, boardId, token, identity, newReplicaId, random]);

  useEffect(() => {
    if (!store) return;
    store.attach();
    return () => {
      store.dispose();
    };
  }, [store]);

  return { store, status, live, recovery };
}
