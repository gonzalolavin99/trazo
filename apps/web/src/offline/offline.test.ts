import 'fake-indexeddb/auto';
import type { Doc, Op } from '@trazo/crdt';
import { seededRandom } from '@trazo/crdt';
import type { ServerMessage } from '@trazo/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Persistence } from './persistence';
import type { LockManagerLike } from './replicaPool';
import { MAX_POOL, acquireReplica } from './replicaPool';
import { restoreDoc, seedDoc } from './restore';
import { OfflineStorage } from './storage';

let storage: OfflineStorage;
let dbCount = 0;

beforeEach(async () => {
  storage = await OfflineStorage.open(`test-${++dbCount}`);
});
afterEach(() => {
  storage.close();
});

const random = () => seededRandom(7);

/** A fake SyncClient: just the doc and the two event sources Persistence uses. */
function source(doc: Doc) {
  const docListeners = new Set<(d: Doc) => void>();
  const messageListeners = new Set<(m: ServerMessage) => void>();
  const s = {
    doc,
    onDoc: (l: (d: Doc) => void) => (docListeners.add(l), () => docListeners.delete(l)),
    onMessage: (l: (m: ServerMessage) => void) => (
      messageListeners.add(l),
      () => messageListeners.delete(l)
    ),
    emit: (m: ServerMessage) => {
      messageListeners.forEach((l) => {
        l(m);
      });
    },
    replace: (d: Doc) => {
      s.doc = d;
      docListeners.forEach((l) => {
        l(d);
      });
    },
  };
  return s;
}

describe('OfflineStorage', () => {
  it('stores outbox ops and snapshots per board and replica, trimming atomically', async () => {
    const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    const ops: Op[] = [];
    doc.onChange((e) => ops.push(...e.ops));
    const r = doc.create('rect', {});
    doc.set(r, 'x', 1);
    doc.set(r, 'x', 2);
    await storage.append('b1', 'me', ops);
    await storage.append('b2', 'me', ops.slice(0, 1));
    expect((await storage.load('b1', 'me')).outbox).toEqual(ops);
    await storage.saveSnapshot('b1', 'me', doc.snapshot(), 2, 1);
    const loaded = await storage.load('b1', 'me');
    expect(loaded.snapshot).toEqual(doc.snapshot());
    expect(loaded.outbox).toEqual(ops.slice(2));
    expect((await storage.load('b2', 'me')).outbox).toHaveLength(1);
    expect(await storage.load('b1', 'other')).toEqual({ snapshot: undefined, outbox: [] });
  });

  it('keeps a pool of replica ids per board', async () => {
    await storage.addToPool('b', 'x');
    await storage.addToPool('b', 'y');
    await storage.addToPool('b', 'x');
    expect(await storage.pool('b')).toEqual(['x', 'y']);
    expect(await storage.pool('other')).toEqual([]);
  });

  it('forgets everything of one board, for every replica, and nothing else', async () => {
    const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    const ops: Op[] = [];
    doc.onChange((e) => ops.push(...e.ops));
    doc.create('rect', {});
    for (const [board, replica] of [
      ['b1', 'me'],
      ['b1', 'tab2'],
      ['b10', 'me'], // same prefix, another board
    ] as const) {
      await storage.append(board, replica, ops);
      await storage.saveSnapshot(board, replica, doc.snapshot(), 0, 1);
      await storage.addToPool(board, replica);
    }
    await storage.forgetBoard('b1');
    const empty = { snapshot: undefined, outbox: [] };
    expect(await storage.load('b1', 'me')).toEqual(empty);
    expect(await storage.load('b1', 'tab2')).toEqual(empty);
    expect(await storage.pool('b1')).toEqual([]);
    expect((await storage.load('b10', 'me')).outbox).toHaveLength(1);
    expect(await storage.pool('b10')).toEqual(['me']);
  });
});

describe('restoreDoc', () => {
  it('continues counters from snapshot + outbox and can resend unacked ops', () => {
    const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    const ops: Op[] = [];
    doc.onChange((e) => ops.push(...e.ops));
    const r = doc.create('rect', {});
    doc.set(r, 'x', 1);
    const snapshot = doc.snapshot(); // counters 1–2, server acked only 1
    doc.set(r, 'x', 2); // counter 3, after the snapshot
    const restored = restoreDoc({ snapshot, outbox: ops.slice(1) }, 'me', random());
    expect(restored.materialize()).toEqual(doc.materialize());
    expect(restored.opsSince({ me: 1 })).toEqual(ops.slice(1)); // still sendable
    restored.set(r, 'y', 0);
    expect(restored.vv.me).toBe(4); // no counter reused
  });

  it('works from the outbox alone', () => {
    const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    const ops: Op[] = [];
    doc.onChange((e) => ops.push(...e.ops));
    doc.create('rect', { x: 3 });
    const restored = restoreDoc({ snapshot: undefined, outbox: ops }, 'me', random());
    expect(restored.materialize()).toEqual(doc.materialize());
  });
});

describe('acquireReplica', () => {
  /** In-memory Web Locks with `ifAvailable` semantics. */
  function fakeLocks(): LockManagerLike & { held: Set<string> } {
    const held = new Set<string>();
    return {
      held,
      async request(name, _options, callback) {
        if (held.has(name)) return callback(null);
        held.add(name);
        void Promise.resolve(callback({ name })).then(() => held.delete(name));
        return undefined;
      },
    };
  }
  let n = 0;
  const newId = () => `id${++n}`;

  it('reuses a free pooled id, and gives a second tab another one', async () => {
    const locks = fakeLocks();
    const first = await acquireReplica('b', storage, locks, newId);
    expect(first).toMatchObject({ reusable: true });
    const second = await acquireReplica('b', storage, locks, newId);
    expect(second.replicaId).not.toBe(first.replicaId);
    first.release();
    await Promise.resolve();
    const third = await acquireReplica('b', storage, locks, newId);
    expect(third.replicaId).toBe(first.replicaId); // the reload case
    expect(await storage.pool('b')).toEqual([first.replicaId, second.replicaId]);
  });

  it('falls back to one-off ids without Web Locks or past the pool limit', async () => {
    expect(await acquireReplica('b', storage, undefined, newId)).toMatchObject({ reusable: false });
    const locks = fakeLocks();
    for (let i = 0; i < MAX_POOL; i++) await acquireReplica('c', storage, locks, newId);
    expect(await acquireReplica('c', storage, locks, newId)).toMatchObject({ reusable: false });
  });
});

describe('Persistence', () => {
  it('writes the outbox ahead, saves snapshots, trims acknowledged ops', async () => {
    {
      const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
      const src = source(doc);
      const p = new Persistence(storage, 'b', src, { saveMs: 60_000, now: () => 5 });
      p.start();
      const r = doc.create('rect', {});
      doc.set(r, 'x', 1);
      await p.flush();
      expect((await storage.load('b', 'me')).outbox).toHaveLength(2);

      src.emit({ type: 'ack', vv: { me: 1 } });
      await p.save(); // what the debounce timer (or hiding the page) does
      const saved = await storage.load('b', 'me');
      expect(saved.snapshot?.vv).toEqual({ me: 2 });
      expect(saved.outbox.map((op) => op.id.c)).toEqual([2]); // 1 is acked and in the snapshot

      // Reload: the same state, and op 2 can be sent again.
      const restored = restoreDoc(saved, 'me', random());
      expect(restored.materialize()).toEqual(doc.materialize());
      expect(restored.opsSince({ me: 1 })).toHaveLength(1);
      p.stop();
    }
  });

  it('follows a replaced doc and reports storage errors', async () => {
    const doc = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    const src = source(doc);
    const failing = {
      append: () => Promise.reject(new Error('quota')),
      saveSnapshot: vi.fn(() => Promise.resolve()),
      forget: () => Promise.resolve(),
    };
    const onError = vi.fn();
    const p = new Persistence(failing, 'b', src, { onError });
    p.start();
    doc.create('rect', {});
    await p.flush();
    expect(onError).toHaveBeenCalledWith(new Error('quota'));
    const next = restoreDoc({ snapshot: undefined, outbox: [] }, 'me', random());
    src.replace(next);
    await p.flush();
    expect(failing.saveSnapshot).toHaveBeenLastCalledWith(
      'b',
      'me',
      next.snapshot(),
      0,
      expect.any(Number),
    );
    p.stop();
  });
});

describe('seedDoc', () => {
  it('starts a fresh replica from the most complete copy another replica keeps', () => {
    const x = restoreDoc({ snapshot: undefined, outbox: [] }, 'x', random());
    const xOps: Op[] = [];
    x.onChange((e) => xOps.push(...e.ops));
    const a = x.create('rect', { x: 1 });
    const snapshot = x.snapshot();
    x.set(a, 'x', 2); // only in x's outbox, after its snapshot
    const y = restoreDoc({ snapshot: undefined, outbox: [] }, 'y', random());
    y.create('ellipse', {});

    const seeded = seedDoc(
      [
        { replicaId: 'y', stored: { snapshot: y.snapshot(), outbox: [] } },
        { replicaId: 'x', stored: { snapshot, outbox: xOps } },
        { replicaId: 'empty', stored: { snapshot: undefined, outbox: [] } },
      ],
      'fresh',
      random(),
    );
    expect(seeded?.replicaId).toBe('fresh');
    expect(seeded?.materialize()).toEqual(x.materialize());
    // Its own ops start at 1 and it never claims the other replica's ops as its own.
    seeded?.create('rect', {});
    const own = seeded?.opsSince({ x: 2 }).filter((op) => op.id.r === 'fresh');
    expect(own?.map((op) => op.id.c)).toEqual([1]);
    expect(seedDoc([], 'fresh', random())).toBeUndefined();
  });
});
