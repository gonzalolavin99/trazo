/**
 * Deterministic pseudo-random generator (mulberry32). Pure: same seed, same
 * sequence. Used by tests and the simulator; production code injects any
 * `() => number` in [0, 1), e.g. one backed by `crypto.getRandomValues`.
 */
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
