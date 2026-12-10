import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ChangeEvent } from './doc';
import { BufferOverflowError, Doc, TooFarBehindError, createDoc } from './doc';
import { opIdKey } from './ids';
import type { Op } from './ops';
import { makeDoc, randomSession, seededRandom, shuffle, syncInto } from './testing';

/** Every permutation of a small array (Heap's algorithm). */
function permutations<T>(xs: readonly T[]): T[][] {
  const out: T[][] = [];
  const a = [...xs];
  const c = new Array<number>(a.length).fill(0);
  out.push([...a]);
  let i = 1;
  while (i < a.length) {
    if ((c[i] ?? 0) < i) {
      const j = i % 2 === 0 ? 0 : (c[i] ?? 0);
      [a[j], a[i]] = [a[i] as T, a[j] as T];
      out.push([...a]);
      c[i] = (c[i] ?? 0) + 1;
      i = 1;
    } else {
      c[i] = 0;
      i++;
    }
  }
  return out;
}

describe('Doc — local editing', () => {
  it('creates shapes on top of each other and materializes them in paint order', () => {
    const doc = makeDoc('a');
    const s1 = doc.create('rect', { x: 1, y: 2 });
    const s2 = doc.create('ellipse', { x: 3, y: 4 });
    const state = doc.materialize();
    expect(state.shapes.map((s) => s.id)).toEqual([s1, s2]);
    expect(state.shapes[0]).toMatchObject({ id: s1, type: 'rect', props: { x: 1, y: 2 } });
    expect(s1).toBe(opIdKey({ r: 'a', c: 1 }));
    expect(doc.vv).toEqual({ a: 2 });
    expect(doc.lamport).toBe(2);
  });

  it('materializes props with sorted keys and without the z register', () => {
    const doc = makeDoc('a');
    const id = doc.create('rect', { y: 1, x: 2, a: 3 }, { z: 'a0' });
    const shape = doc.getShape(id);
    expect(Object.keys(shape?.props ?? {})).toEqual(['a', 'x', 'y']);
    expect(shape?.z).toBe('a0');
    expect(doc.getProp(id, 'x')).toBe(2);
    expect(doc.getProp(id, 'missing')).toBeUndefined();
    expect(doc.getShape('nope')).toBeUndefined();
  });

  it('keeps freehand points on the shape', () => {
    const doc = makeDoc('a');
    const id = doc.create(
      'path',
      { x: 0, y: 0, w: 10, h: 10 },
      {
        points: [
          [0, 0],
          [1, 1],
        ],
      },
    );
    expect(doc.getShape(id)?.points).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('refuses local edits of unknown shapes', () => {
    const doc = makeDoc('a');
    expect(() => {
      doc.set('1@zz', 'x', 1);
    }).toThrow(/Unknown shape/);
    expect(() => {
      doc.setMany('1@zz', { x: 1 });
    }).toThrow();
    expect(() => {
      doc.delete('1@zz');
    }).toThrow();
    expect(() => {
      doc.restore('1@zz');
    }).toThrow();
  });

  it('rejects invalid replica ids', () => {
    expect(() => createDoc({ replicaId: 'not valid', random: () => 0 })).toThrow(TypeError);
  });

  it('emits one event per local op, and one per transaction with a shared tx id', () => {
    const doc = makeDoc('a');
    const events: ChangeEvent[] = [];
    const off = doc.onChange((e) => events.push(e));
    const id = doc.create('rect', { x: 0 });
    doc.transact(() => {
      doc.set(id, 'x', 1);
      doc.transact(() => {
        doc.setMeta('title', 'Plan');
      });
      doc.set(id, 'y', 2);
    });
    doc.transact(() => undefined); // empty: no event
    off();
    doc.set(id, 'x', 5); // after unsubscribe: no event
    expect(events).toHaveLength(2);
    const [first, tx] = events as [ChangeEvent, ChangeEvent];
    expect(first.origin).toBe('local');
    expect(first.ops[0]?.tx).toBeUndefined();
    expect(tx.ops).toHaveLength(3);
    expect(new Set(tx.ops.map((o) => o.tx))).toEqual(new Set(['2@a']));
    expect(tx.shapes).toEqual(new Set([id]));
    expect(tx.meta).toBe(true);
  });
});

describe('Doc — merge rules (intention tests)', () => {
  it('MR-01 applies a replica’s ops in counter order, buffering gaps and ignoring duplicates', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { x: 0 });
    a.set(id, 'x', 1);
    a.set(id, 'x', 2);
    const [c1, c2, c3] = a.opsSince({}) as [Op, Op, Op];
    const b = makeDoc('b');
    expect(b.applyRemote([c3, c2])).toEqual({ applied: 0, buffered: 2, duplicates: 0 });
    expect(b.bufferedCount).toBe(2);
    expect(b.applyRemote([c2, c1])).toEqual({ applied: 3, buffered: 0, duplicates: 1 });
    expect(b.applyRemote([c1, c2, c3])).toEqual({ applied: 0, buffered: 0, duplicates: 3 });
    expect(b.getProp(id, 'x')).toBe(2);
    expect(b.vv).toEqual({ a: 3 });
  });

  it('MR-02 advances the Lamport clock past received ops', () => {
    const a = makeDoc('a');
    for (let i = 0; i < 5; i++) a.setMeta('n', i);
    const b = makeDoc('b');
    syncInto(a, b);
    expect(b.lamport).toBe(5);
    b.setMeta('n', 'b');
    expect(b.opsSince(a.vv)[0]?.lamport).toBe(6);
  });

  it('MR-03 concurrent writes to one property: higher (lamport, replica) wins on every replica', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { fill: 'white' });
    const b = makeDoc('b');
    syncInto(a, b);
    a.set(id, 'fill', 'red'); // lamport 2, replica a
    b.set(id, 'fill', 'blue'); // lamport 2, replica b → wins the tie
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getProp(id, 'fill')).toBe('blue');
    expect(b.getProp(id, 'fill')).toBe('blue');
  });

  it('MR-03 setMany merges key by key', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { x: 0, y: 0 });
    const b = makeDoc('b');
    syncInto(a, b);
    b.set(id, 'y', 9);
    b.set(id, 'y', 10); // lamport 3 for y
    a.setMany(id, { x: 5, y: 5 }); // lamport 2: wins x, loses y
    syncInto(a, b);
    syncInto(b, a);
    expect(a.materialize()).toEqual(b.materialize());
    expect(a.getShape(id)?.props).toEqual({ x: 5, y: 10 });
  });

  it('MR-04 ops on a shape wait for its create, even from another replica', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { x: 0 });
    const b = makeDoc('b');
    syncInto(a, b);
    b.set(id, 'x', 42);
    const c = makeDoc('c');
    expect(c.applyRemote(b.opsSince(a.vv))).toMatchObject({ applied: 0, buffered: 1 });
    expect(c.hasShape(id)).toBe(false);
    expect(c.applyRemote(a.opsSince({}))).toMatchObject({ applied: 2, buffered: 0 });
    expect(c.getProp(id, 'x')).toBe(42);
  });

  it('MR-05 delete vs concurrent edit: the edit is kept and shows up again on restore', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { fill: 'white' });
    const b = makeDoc('b');
    syncInto(a, b);
    a.delete(id);
    b.set(id, 'fill', 'red');
    syncInto(a, b);
    syncInto(b, a);
    expect(a.isVisible(id)).toBe(false);
    expect(a.materialize().shapes).toEqual([]);
    a.restore(id);
    syncInto(a, b);
    expect(b.isVisible(id)).toBe(true);
    expect(b.getShape(id)?.props.fill).toBe('red');
  });

  it('MR-05 concurrent delete and restore: the later timestamp wins', () => {
    const a = makeDoc('a');
    const id = a.create('rect', {});
    a.delete(id);
    const b = makeDoc('b');
    syncInto(a, b);
    b.restore(id); // lamport 3, replica b
    a.delete(id); // lamport 3, replica a → loses the tie
    syncInto(a, b);
    syncInto(b, a);
    expect(a.isVisible(id)).toBe(true);
    expect(b.isVisible(id)).toBe(true);
    expect(a.isVisible('unknown')).toBe(false);
  });

  it('MR-06 z-order: setting z reorders; equal z keys fall back to shape id', () => {
    const a = makeDoc('a');
    const s1 = a.create('rect', {}, { z: 'a0' });
    const s2 = a.create('rect', {}, { z: 'a0' });
    expect(a.materialize().shapes.map((s) => s.id)).toEqual([s1, s2]);
    a.set(s1, 'z', a.zBetween('a0', null));
    expect(a.materialize().shapes.map((s) => s.id)).toEqual([s2, s1]);
    const s3 = a.create('rect', {});
    expect(a.materialize().shapes.at(-1)?.id).toBe(s3);
  });

  it('MR-06 a new shape goes on top after any z change, remote create or purge', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const top = () => a.materialize().shapes.at(-1)?.id;
    const s1 = a.create('rect', {});
    const s2 = a.create('rect', {});
    a.setMany(s1, { z: a.zBetween(null, 'a0') }); // to the back via setMany
    expect(top()).toBe(s2);
    a.set(s1, 'z', a.zBetween(a.getProp(s2, 'z') as string, null)); // to the front via set
    expect(a.create('rect', {})).toBe(top());
    b.create('rect', {}, { z: 'zzzz' });
    syncInto(a, b); // a remote create above everything
    expect(a.create('rect', {})).toBe(top());
    a.delete(s2);
    a.purge([s2]);
    expect(a.create('rect', {})).toBe(top());
  });

  it('MR-07 board meta is a map of LWW registers', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    a.setMeta('title', 'A');
    b.setMeta('title', 'B');
    b.setMeta('grid', true);
    syncInto(a, b);
    syncInto(b, a);
    expect(a.materialize().meta).toEqual({ grid: true, title: 'B' });
    expect(Object.keys(b.materialize().meta)).toEqual(['grid', 'title']);
  });

  it('MR-08 ops of unknown kinds are counted but have no effect', () => {
    const b = makeDoc('b');
    const future = { id: { r: 'a', c: 1 }, lamport: 1, kind: 'teleport' } as unknown as Op;
    expect(b.applyRemote([future])).toMatchObject({ applied: 1 });
    expect(b.vv).toEqual({ a: 1 });
    expect(b.materialize()).toEqual({ meta: {}, shapes: [] });
  });

  it('keeps network-provided keys such as __proto__ as plain data', () => {
    const a = makeDoc('a');
    const props = JSON.parse('{"__proto__": {"polluted": true}, "x": 1}') as Record<string, number>;
    const id = a.create('rect', props);
    const shape = a.getShape(id);
    expect(Object.keys(shape?.props ?? {})).toEqual(['__proto__', 'x']);
    expect(Object.getPrototypeOf(shape?.props)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Doc — sync', () => {
  it('opsSince returns only missing ops, in causal (Lamport) order', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const id = a.create('rect', {});
    syncInto(a, b);
    b.set(id, 'x', 1);
    a.set(id, 'x', 2);
    syncInto(b, a);
    const ops = a.opsSince({});
    expect(ops.map((o) => o.lamport)).toEqual([...ops.map((o) => o.lamport)].sort((x, y) => x - y));
    expect(a.opsSince(a.vv)).toEqual([]);
    expect(a.opsSince({ a: 1 }).every((o) => !(o.id.r === 'a' && o.id.c === 1))).toBe(true);
  });

  it('looks up applied ops by id', () => {
    const a = makeDoc('a');
    a.setMeta('k', 1);
    a.setMeta('k', 2);
    expect(a.getOp({ r: 'a', c: 2 })).toMatchObject({ kind: 'metaSet', value: 2 });
    expect(a.getOp({ r: 'a', c: 3 })).toBeUndefined();
    expect(a.getOp({ r: 'b', c: 1 })).toBeUndefined();
    const restored = Doc.fromSnapshot(a.snapshot(), { replicaId: 'a', random: () => 0 });
    expect(restored.getOp({ r: 'a', c: 1 })).toBeUndefined();
  });

  it('throws BufferOverflowError when too many ops wait for dependencies', () => {
    const a = makeDoc('a');
    for (let i = 0; i < 5; i++) a.setMeta('n', i);
    const [, ...rest] = a.opsSince({});
    const b = new Doc({ replicaId: 'b', random: () => 0, maxBuffered: 3 });
    expect(() => b.applyRemote(rest)).toThrow(BufferOverflowError);
  });

  it('MR-04 the buffer limit counts only ops that wait: a long ready batch applies in one call', () => {
    const a = makeDoc('a');
    const id = a.create('rect', { x: 0 });
    for (let i = 1; i < 20; i++) a.set(id, 'x', i);
    const b = new Doc({ replicaId: 'b', random: () => 0, maxBuffered: 3 });
    const events: number[] = [];
    b.onChange((e) => events.push(e.ops.length));
    expect(b.applyRemote(a.opsSince({}))).toMatchObject({ applied: 20, buffered: 0 });
    expect(b.getProp(id, 'x')).toBe(19);
    expect(events).toEqual([20]); // still one change event per call
  });

  it('rejects malformed op ids', () => {
    const b = makeDoc('b');
    const bad = { id: { r: 'a', c: 0 }, lamport: 1, kind: 'metaSet', key: 'k', value: 1 } as Op;
    expect(() => b.applyRemote([bad])).toThrow(TypeError);
  });

  it('converges for every delivery order of a small concurrent history (exhaustive, ≤ 5 ops)', () => {
    const a = makeDoc('a');
    const b = makeDoc('b');
    const id = a.create('rect', { x: 0 });
    syncInto(a, b);
    a.set(id, 'x', 1);
    b.delete(id);
    b.set(id, 'fill', 'red');
    a.restore(id);
    const ops = [...a.opsSince({}), ...b.opsSince(a.vv)];
    expect(ops).toHaveLength(5);
    let expected: unknown;
    for (const order of permutations(ops)) {
      const c = makeDoc('c');
      c.applyRemote(order);
      expect(c.bufferedCount).toBe(0);
      expected ??= c.materialize();
      expect(c.materialize()).toEqual(expected);
    }
  });

  it('property: any delivery order, with duplicates, converges to the same state', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer({ min: 5, max: 80 }), (seed, steps) => {
        const random = seededRandom(seed);
        const docs = ['a', 'b', 'c'].map((r) => makeDoc(r, seed));
        const ops = randomSession(docs, random, steps);
        const x = makeDoc('x');
        const y = makeDoc('y');
        x.applyRemote(ops);
        const delivery = shuffle([...ops, ...ops.slice(0, steps / 3)], random);
        for (let i = 0; i < delivery.length; i += 7) y.applyRemote(delivery.slice(i, i + 7));
        expect(y.bufferedCount).toBe(0);
        expect(y.materialize()).toEqual(x.materialize());
        expect(y.vv).toEqual(x.vv);
        // Full mesh sync makes the authors converge too.
        for (const d of docs) for (const e of docs) syncInto(d, e);
        for (const d of docs) expect(d.materialize()).toEqual(x.materialize());
      }),
      { numRuns: 100 },
    );
  });
});

describe('Doc — snapshots', () => {
  it('round-trips the full CRDT state, including tombstones and buffered ops', () => {
    fc.assert(
      fc.property(fc.integer(), (seed) => {
        const random = seededRandom(seed);
        const [a, b] = [makeDoc('a', seed), makeDoc('b', seed)] as [Doc, Doc];
        randomSession([a, b], random, 40);
        // Leave some ops buffered in `a` to check they survive the snapshot.
        const late = b.opsSince(a.vv);
        a.applyRemote(late.slice(1));

        const snap = a.snapshot();
        const restored = Doc.fromSnapshot(JSON.parse(JSON.stringify(snap)) as typeof snap, {
          replicaId: 'a',
          random: seededRandom(seed + 1),
        });
        expect(restored.snapshot()).toEqual(snap);
        expect(restored.materialize()).toEqual(a.materialize());
        expect(restored.lamport).toBe(a.lamport);

        // Both behave identically for what comes next.
        const next = randomSession([b], random, 20);
        const fullHistory = [...late, ...next];
        a.applyRemote(fullHistory);
        restored.applyRemote(fullHistory);
        expect(restored.materialize()).toEqual(a.materialize());
        expect(restored.vv).toEqual(a.vv);
      }),
      { numRuns: 50 },
    );
  });

  it('continues the local counter and clock after a restore', () => {
    const a = makeDoc('a');
    const id = a.create('rect', {});
    a.delete(id);
    const restored = Doc.fromSnapshot(a.snapshot(), { replicaId: 'a', random: () => 0.5 });
    restored.restore(id);
    expect(restored.vv).toEqual({ a: 3 });
    expect(restored.lamport).toBe(3);
    expect(restored.isVisible(id)).toBe(true);
  });

  it('cannot serve ops older than the snapshot', () => {
    const a = makeDoc('a');
    a.setMeta('k', 1);
    const restored = Doc.fromSnapshot(a.snapshot(), { replicaId: 'r', random: () => 0 });
    expect(() => restored.opsSince({})).toThrow(TooFarBehindError);
    expect(restored.opsSince({ a: 1 })).toEqual([]);
  });

  it('rejects unknown snapshot formats', () => {
    // Format 1 (before Fugue text) cannot be read: its chars have no parents.
    const snap = { ...makeDoc('a').snapshot(), format: 1 } as unknown as ReturnType<
      Doc['snapshot']
    >;
    expect(() => Doc.fromSnapshot(snap, { replicaId: 'a', random: () => 0 })).toThrow(/format/);
  });
});

describe('snapshots with retained ops', () => {
  it('serves retained ops again and rejects gaps', () => {
    const a = makeDoc('a');
    const r = a.create('rect', {});
    a.set(r, 'x', 1);
    a.set(r, 'x', 2);
    const ops = a.opsSince({});
    const snapshot = a.snapshot();
    const restored = Doc.fromSnapshot(
      snapshot,
      { replicaId: 'a', random: seededRandom(1) },
      ops.slice(1),
    );
    expect(restored.opsSince({ a: 1 })).toEqual(ops.slice(1));
    expect(() => restored.opsSince({})).toThrow(TooFarBehindError);
    const opts = { replicaId: 'a', random: seededRandom(1) };
    expect(() => Doc.fromSnapshot(snapshot, opts, [ops[0] as Op, ops[2] as Op])).toThrow(
      /contiguous/,
    );
    expect(() => Doc.fromSnapshot(snapshot, opts, ops.slice(0, 2))).toThrow(/end at counter 3/);
  });

  it('refuses local edits while own restored ops wait for dependencies', () => {
    const b = makeDoc('b');
    const shape = b.create('rect', {});
    const a = makeDoc('a');
    syncInto(b, a);
    a.set(shape, 'x', 1);
    const outbox = a.opsSince({}).filter((op) => op.id.r === 'a');
    // A fresh replica of 'a' that lost b's create (e.g. a crash before the snapshot).
    const restored = makeDoc('a');
    restored.applyRemote(outbox);
    expect(restored.bufferedOwn).toBe(1);
    expect(() => restored.create('rect', {})).toThrow(/sync before editing/);
    restored.applyRemote(b.opsSince({}));
    expect(restored.bufferedOwn).toBe(0);
    restored.create('rect', {});
    expect(restored.vv.a).toBe(2);
  });
});
