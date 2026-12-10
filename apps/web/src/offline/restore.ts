import type { Op } from '@trazo/crdt';
import { Doc, vvGet, vvSize } from '@trazo/crdt';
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

/**
 * A fresh replica (a second tab, offline) starts from the most complete copy
 * another replica of this device keeps, instead of an empty board. Those ops
 * belong to the other replica: this one never sends them, the other one will.
 */
export function seedDoc(
  others: readonly { readonly replicaId: string; readonly stored: Stored }[],
  replicaId: string,
  random: () => number,
): Doc | undefined {
  let best: Doc | undefined;
  for (const { replicaId: other, stored } of others) {
    if (!stored.snapshot && stored.outbox.length === 0) continue;
    let doc: Doc;
    try {
      doc = restoreDoc(stored, other, random);
    } catch {
      continue; // a corrupt copy is no seed
    }
    if (!best || vvSize(doc.vv) > vvSize(best.vv)) best = doc;
  }
  return best && Doc.fromSnapshot(best.snapshot(), { replicaId, random });
}
