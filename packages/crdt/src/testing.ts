/**
 * Shared fast-check arbitraries for engine tests. Not exported from the package entry point.
 */
import fc from 'fast-check';
import type { VersionVector } from './vv';
import { vvWith, EMPTY_VV } from './vv';

/** A small replica alphabet so generated vectors overlap often. */
export const arbReplica = fc.constantFrom('a', 'b', 'c', 'd', 'e');

export const arbVersionVector: fc.Arbitrary<VersionVector> = fc
  .array(fc.tuple(arbReplica, fc.integer({ min: 1, max: 20 })), { maxLength: 6 })
  .map((entries) => entries.reduce((vv, [r, c]) => vvWith(vv, r, c), EMPTY_VV));

/** Small deterministic PRNG (mulberry32) for tests and the simulator. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
