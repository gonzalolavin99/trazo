import type { Op } from '@trazo/crdt';
import { Doc, vvGet } from '@trazo/crdt';
import type { Stored } from './storage';

/**
 * Rebuilds a replica from what IndexedDB holds: the snapshot, with the outbox
 * ops it already contains kept in the log (to be sent again), then the outbox
 * ops written after it applied on top.
 */
export function restoreDoc(stored: Stored, replicaId: string, random: () => number): Doc {
  const options = { replicaId, random };
  const own: Op[] = stored.outbox.filter((op) => op.id.r === replicaId);
  if (!stored.snapshot) {
    const doc = new Doc(options);
    doc.applyRemote(own);
    return doc;
  }
  const top = vvGet(stored.snapshot.vv, replicaId);
  const doc = Doc.fromSnapshot(
    stored.snapshot,
    options,
    own.filter((op) => op.id.c <= top),
  );
  doc.applyRemote(own.filter((op) => op.id.c > top));
  return doc;
}
