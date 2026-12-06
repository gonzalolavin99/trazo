/**
 * Shared fast-check arbitraries for engine tests. Not exported from the package entry point.
 */
import fc from 'fast-check';
import { Doc } from './doc';
import type { Op, ShapeType } from './ops';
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

/** New doc with a deterministic RNG. */
export function makeDoc(replicaId: string, seed = 0): Doc {
  return new Doc({ replicaId, random: seededRandom(seed + replicaId.charCodeAt(0)) });
}

/** One-way sync: `to` receives what it is missing from `from`. */
export function syncInto(from: Doc, to: Doc): void {
  to.applyRemote(from.opsSince(to.vv));
}

const TYPES: readonly ShapeType[] = ['rect', 'ellipse', 'text', 'sticky'];
const KEYS = ['x', 'y', 'fill', 'stroke'] as const;

/**
 * Performs `steps` random local edits on random docs, with occasional pairwise
 * syncs, using only the public API. Returns every op produced.
 */
export function randomSession(docs: readonly Doc[], random: () => number, steps: number): Op[] {
  const ops: Op[] = [];
  const unsubscribe = docs.map((d) =>
    d.onChange((e) => {
      if (e.origin === 'local') ops.push(...e.ops);
    }),
  );
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T;
  for (let i = 0; i < steps; i++) {
    const doc = pick(docs);
    const known = doc.shapeIds();
    const roll = random();
    if (roll < 0.1 && docs.length > 1) {
      syncInto(pick(docs), doc);
    } else if (roll < 0.3 || known.length === 0) {
      doc.create(pick(TYPES), { x: Math.floor(random() * 100), y: Math.floor(random() * 100) });
    } else if (roll < 0.6) {
      doc.set(pick(known), pick(KEYS), Math.floor(random() * 10));
    } else if (roll < 0.7) {
      doc.setMany(pick(known), { x: Math.floor(random() * 100), y: Math.floor(random() * 100) });
    } else if (roll < 0.78) {
      doc.delete(pick(known));
    } else if (roll < 0.85) {
      doc.restore(pick(known));
    } else if (roll < 0.92) {
      doc.set(pick(known), 'z', doc.zBetween(null, null));
    } else {
      doc.setMeta(pick(['title', 'grid']), Math.floor(random() * 5));
    }
  }
  unsubscribe.forEach((u) => {
    u();
  });
  return ops;
}

/** Fisher–Yates shuffle with an injected RNG. */
export function shuffle<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
