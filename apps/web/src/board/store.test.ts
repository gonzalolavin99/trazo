import { Doc, seededRandom } from '@trazo/crdt';
import { describe, expect, it, vi } from 'vitest';
import { BoardStore } from './store';

const doc = (r = 'a') => new Doc({ replicaId: r, random: seededRandom(1) });

describe('BoardStore', () => {
  it('notifies only the listeners of the shapes that changed', () => {
    const store = new BoardStore(doc());
    const s1 = store.doc.create('rect', { x: 0 });
    const s2 = store.doc.create('rect', { x: 0 });
    const l1 = vi.fn();
    const l2 = vi.fn();
    const order = vi.fn();
    store.subscribeShape(s1, l1);
    store.subscribeShape(s2, l2);
    store.subscribeOrder(order);

    const before = store.getShape(s1);
    expect(store.getShape(s1)).toBe(before); // cached: stable identity for React
    store.doc.set(s1, 'x', 5);
    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).not.toHaveBeenCalled();
    expect(order).not.toHaveBeenCalled(); // z and visibility unchanged
    expect(store.getShape(s1)?.props.x).toBe(5);
    expect(store.getShape(s1)).not.toBe(before);
  });

  it('keeps the paint order up to date for creates, deletes and z changes', () => {
    const store = new BoardStore(doc());
    const order = vi.fn();
    store.subscribeOrder(order);
    const s1 = store.doc.create('rect', {});
    const s2 = store.doc.create('rect', {});
    expect(store.getOrder()).toEqual([s1, s2]);
    store.doc.set(s1, 'z', store.doc.zBetween(store.doc.getShape(s2)?.z ?? null, null));
    expect(store.getOrder()).toEqual([s2, s1]);
    store.doc.delete(s2);
    expect(store.getOrder()).toEqual([s1]);
    expect(order).toHaveBeenCalledTimes(4);
  });

  it('applies remote changes and meta updates', () => {
    const remote = doc('b');
    const id = remote.create('ellipse', { x: 1 });
    remote.setMeta('title', 'Shared');
    const store = new BoardStore(doc());
    const meta = vi.fn();
    store.subscribeMeta(meta);
    store.doc.applyRemote(remote.opsSince({}));
    expect(store.getOrder()).toEqual([id]);
    expect(store.getMeta()).toEqual({ title: 'Shared' });
    expect(meta).toHaveBeenCalledTimes(1);
  });

  it('stops listening after dispose and catches up when re-attached', () => {
    const store = new BoardStore(doc());
    const kept = store.doc.create('rect', { x: 0 });
    expect(store.getShape(kept)?.props.x).toBe(0);
    const order = vi.fn();
    const shape = vi.fn();
    store.subscribeOrder(order);
    store.subscribeShape(kept, shape);
    store.dispose();
    const added = store.doc.create('rect', {});
    store.doc.set(kept, 'x', 9);
    expect(order).not.toHaveBeenCalled();
    store.attach();
    store.attach(); // idempotent
    expect(store.getOrder()).toEqual([kept, added]);
    expect(store.getShape(kept)?.props.x).toBe(9);
    expect(order).toHaveBeenCalledTimes(1);
    expect(shape).toHaveBeenCalledTimes(1);
    store.doc.set(kept, 'x', 10);
    expect(shape).toHaveBeenCalledTimes(2); // single subscription after double attach
  });

  it('draws the gesture preview over the doc and notifies only touched shapes', () => {
    const store = new BoardStore(new Doc({ replicaId: 'a', random: seededRandom(1) }));
    const a = store.doc.create('rect', { x: 0, y: 0 });
    const b = store.doc.create('rect', { x: 5, y: 5 });
    const onA = vi.fn();
    const onB = vi.fn();
    store.subscribeShape(a, onA);
    store.subscribeShape(b, onB);
    store.setPreview(new Map([[a, { x: 40 }]]));
    expect(store.getShape(a)?.props).toEqual({ x: 40, y: 0 });
    expect(store.doc.getProp(a, 'x')).toBe(0);
    expect(store.hasPreview).toBe(true);
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).not.toHaveBeenCalled();
    store.setPreview(new Map());
    expect(store.getShape(a)?.props.x).toBe(0);
    expect(onA).toHaveBeenCalledTimes(2);
  });
});
