import { replicaIdFromBytes } from '@trazo/crdt';

/**
 * A fresh replica id for this page load. TZ-18 replaces this with a per-board
 * pool guarded by Web Locks so ids (and their counters) are reused (PLAN §8.2).
 */
export function newReplicaId(): string {
  return replicaIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

/** Uniform numbers in [0, 1) from the platform CSPRNG, injected into the engine. */
export function cryptoRandom(): number {
  return (crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 2 ** 32;
}
