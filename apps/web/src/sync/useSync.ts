import type { Doc } from '@trazo/crdt';
import { useEffect, useState } from 'react';
import { BoardStore } from '../board/store';
import type { SyncStatus } from './client';
import { SyncClient } from './client';
import type { Identity } from './identity';

interface Params {
  readonly url: string;
  readonly boardId: string;
  readonly token: string | undefined;
  readonly identity: Identity;
  readonly createDoc: () => Doc;
  readonly random: () => number;
}

/** Owns the doc, its React store and the sync client for one board. */
export function useSync({ url, boardId, token, identity, createDoc, random }: Params) {
  const [store, setStore] = useState(() => new BoardStore(createDoc()));
  const [status, setStatus] = useState<SyncStatus>({ kind: 'connecting', pending: 0 });

  useEffect(() => {
    if (token === undefined) return;
    const client = new SyncClient({ url, boardId, token, ...identity, doc: store.doc, random });
    const offStatus = client.onStatus(setStatus);
    const offDoc = client.onDoc((doc) => {
      setStore(new BoardStore(doc));
    });
    client.start();
    return () => {
      offStatus();
      offDoc();
      client.stop();
    };
    // The client follows doc replacements itself; re-running on `store` would reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, boardId, token, identity, random]);

  useEffect(() => {
    store.attach();
    return () => {
      store.dispose();
    };
  }, [store]);

  return { store, status };
}
