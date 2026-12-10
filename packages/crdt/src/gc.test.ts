import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Doc } from './doc';
import { makeDoc, randomSession, seededRandom, syncInto } from './testing';
import type { VersionVector } from './vv';

/** Pointwise minimum: what every one of `vvs` has seen. */
function minVv(vvs: readonly VersionVector[]): VersionVector {
  const out: Record<string, number> = {};
  const keys = new Set(vvs.flatMap((vv) => Object.keys(vv)));
  for (const key of keys) out[key] = Math.min(...vvs.map((vv) => vv[key] ?? 0));
  return out;
}

describe('MR-14 tombstone GC', () => {
  it('MR-14 offers only deleted shapes whose delete every replica has seen', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const kept = a.create('rect', {});
    const gone = a.create('rect', {});
    syncInto(a, b);
    a.delete(gone);
    expect(a.purgeCandidates(minVv([a.vv, b.vv]))).toEqual([]); // b has not seen it
    syncInto(a, b);
    expect(a.purgeCandidates(minVv([a.vv, b.vv]))).toEqual([
      { shape: gone, deletedBy: { r: 'a', c: 3 } },
    ]);
    b.restore(gone);
    syncInto(b, a);
    expect(a.purgeCandidates(minVv([a.vv, b.vv]))).toEqual([]); // visible again
    expect(a.isVisible(kept)).toBe(true);
  });

  it('MR-14 a purged shape is gone and later ops on it are counted no-ops', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const s = a.create('rect', { x: 1 });
    a.insertText(s, 0, 'hi');
    syncInto(a, b);
    b.delete(s);
    syncInto(b, a);
    expect(a.purge([s])).toEqual([s]);
    expect(a.hasShape(s)).toBe(false);
    expect(a.isPurged(s)).toBe(true);
    expect(a.purgedCount).toBe(1);
    // b, which has not purged yet, keeps editing the deleted shape.
    b.restore(s);
    b.set(s, 'x', 9);
    b.insertText(s, 2, '!');
    const result = a.applyRemote(b.opsSince(a.vv));
    expect(result).toMatchObject({ applied: 3, buffered: 0 });
    expect(a.vv).toEqual(b.vv);
    expect(a.materialize().shapes).toEqual([]);
    // Once b applies the server's list, both agree.
    b.purge(a.purgedIds());
    expect(b.materialize()).toEqual(a.materialize());
    expect(a.purge([s])).toEqual([]);
  });

  it('MR-14 a replica that never saw the shape drops its ops, and unblocks waiting ones', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const s = a.create('rect', {});
    syncInto(a, b);
    b.set(s, 'x', 3);
    const [create] = a.opsSince({});
    const late = makeDoc('c');
    late.applyRemote(b.opsSince(a.vv)); // b's set waits for a's create
    expect(late.bufferedCount).toBe(1);
    late.purge([s]);
    expect(late.bufferedCount).toBe(0);
    late.applyRemote(create ? [create] : []);
    expect(late.hasShape(s)).toBe(false);
    expect(late.vv).toEqual(b.vv);
  });

  it('MR-14 snapshots keep purged ids and who deleted each shape', () => {
    const a = makeDoc('a');
    const s = a.create('rect', {});
    const t = a.create('rect', {});
    a.delete(s);
    a.delete(t);
    a.purge([s]);
    const copy = Doc.fromSnapshot(a.snapshot(), { replicaId: 'z', random: seededRandom(1) });
    expect(copy.isPurged(s)).toBe(true);
    expect(copy.purgeCandidates(a.vv)).toEqual([{ shape: t, deletedBy: { r: 'a', c: 4 } }]);
    expect(copy.snapshot()).toEqual({ ...a.snapshot() });
  });

  it('MR-14 convergence holds after GC on a server and late edits by replicas (property)', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer({ min: 10, max: 80 }), (seed, steps) => {
        const random = seededRandom(seed);
        const replicas = ['a', 'b', 'c'].map((r) => makeDoc(r, seed));
        randomSession(replicas, random, steps);
        const server = makeDoc('s');
        for (const r of replicas) syncInto(r, server);
        // Replicas sync partially with the server; it purges what all have seen.
        for (const r of replicas) if (random() < 0.7) syncInto(server, r);
        const stable = minVv(replicas.map((r) => r.vv));
        server.purge(server.purgeCandidates(stable).map((c) => c.shape));
        // More concurrent edits, possibly on purged shapes, then full sync and
        // delivery of the purge list (broadcast or welcome snapshot).
        randomSession(replicas, random, steps);
        for (const r of replicas) syncInto(r, server);
        for (const r of replicas) {
          syncInto(server, r);
          r.purge(server.purgedIds());
        }
        const expected = server.materialize();
        for (const r of replicas) expect(r.materialize()).toEqual(expected);
      }),
      { numRuns: 300 },
    );
  });
});
