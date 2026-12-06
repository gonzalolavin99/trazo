import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { UndoManager } from './undo';
import { makeDoc, randomSession, seededRandom, syncInto } from './testing';

function setup() {
  const a = makeDoc('a');
  const undo = new UndoManager(a);
  return { a, undo };
}

describe('undo / redo (MR-13)', () => {
  it('MR-13 undoes and redoes one transaction as one step', () => {
    const { a, undo } = setup();
    const r = a.create('rect', { x: 0, y: 0 });
    a.transact(() => {
      a.setMany(r, { x: 10, y: 20 });
      a.set(r, 'fill', '#ff0000');
    });
    expect(undo.undo()).toEqual({ done: true, skipped: 0 });
    expect(a.getShape(r)?.props).toEqual({ fill: null, x: 0, y: 0 });
    expect(undo.redo()).toEqual({ done: true, skipped: 0 });
    expect(a.getShape(r)?.props).toEqual({ fill: '#ff0000', x: 10, y: 20 });
    undo.undo();
    undo.undo(); // the create
    expect(a.isVisible(r)).toBe(false);
    expect(undo.canUndo).toBe(false);
    expect(undo.undo()).toEqual({ done: false, skipped: 0 });
    undo.redo();
    expect(a.isVisible(r)).toBe(true);
  });

  it('MR-13 writes new ops: history is never rewritten', () => {
    const { a, undo } = setup();
    const r = a.create('rect', { x: 1 });
    a.set(r, 'x', 2);
    const before = a.vv.a;
    undo.undo();
    expect(a.vv.a).toBe((before ?? 0) + 1);
    expect(a.getOp({ r: 'a', c: 2 })).toMatchObject({ kind: 'set', value: 2 });
  });

  it('MR-13 a new action clears the redo stack', () => {
    const { a, undo } = setup();
    const r = a.create('rect', { x: 1 });
    a.set(r, 'x', 2);
    undo.undo();
    expect(undo.canRedo).toBe(true);
    a.set(r, 'y', 5);
    expect(undo.canRedo).toBe(false);
  });

  it('MR-13 skips properties someone else changed later, and says so', () => {
    const { a, undo } = setup();
    const r = a.create('rect', { x: 0, y: 0 });
    const b = makeDoc('b');
    syncInto(a, b);
    a.setMany(r, { x: 10, y: 10 });
    syncInto(a, b);
    b.set(r, 'x', 99); // b changes x after a
    syncInto(b, a);
    expect(undo.undo()).toEqual({ done: true, skipped: 1 });
    expect(a.getShape(r)?.props).toMatchObject({ x: 99, y: 0 });
  });

  it('MR-13 undo never touches other users’ work', () => {
    const { a, undo } = setup();
    const b = makeDoc('b');
    const theirs = b.create('rect', { x: 5 });
    syncInto(b, a);
    const mine = a.create('ellipse', {});
    undo.undo();
    expect(a.isVisible(mine)).toBe(false);
    expect(a.isVisible(theirs)).toBe(true);
    expect(undo.undo()).toEqual({ done: false, skipped: 0 }); // nothing of mine left
  });

  it('MR-13 a step entirely superseded by others is dropped and the next one is undone', () => {
    const { a, undo } = setup();
    const r = a.create('rect', { x: 0 });
    a.set(r, 'y', 1);
    a.set(r, 'x', 1);
    const b = makeDoc('b');
    syncInto(a, b);
    b.set(r, 'x', 7);
    syncInto(b, a);
    expect(undo.undo()).toEqual({ done: true, skipped: 1 }); // x step skipped, y step undone
    expect(a.getShape(r)?.props).toMatchObject({ x: 7, y: null });
  });

  it('MR-13 delete ↔ restore, unless someone else changed visibility since', () => {
    const { a, undo } = setup();
    const r = a.create('rect', {});
    a.delete(r);
    undo.undo();
    expect(a.isVisible(r)).toBe(true);
    a.delete(r);
    const b = makeDoc('b');
    syncInto(a, b);
    b.restore(r);
    syncInto(b, a);
    // Both of a's visibility steps (the delete, then the create) were superseded by b's restore.
    expect(undo.undo()).toEqual({ done: false, skipped: 2 });
    expect(a.isVisible(r)).toBe(true);
  });

  it('MR-13 text: inserts are deleted; deletes are typed again at the same place', () => {
    const { a, undo } = setup();
    const t = a.create('text', {});
    a.insertText(t, 0, 'hello world');
    const b = makeDoc('b');
    syncInto(a, b);
    a.deleteText(t, 0, 6); // "world"
    b.insertText(t, 11, '!');
    syncInto(b, a);
    expect(a.getText(t)).toBe('world!');
    undo.undo();
    expect(a.getText(t)).toBe('hello world!');
    undo.undo(); // a's insert; b's "!" stays
    expect(a.getText(t)).toBe('!');
    undo.redo();
    undo.redo();
    expect(a.getText(t)).toBe('world!');
  });

  it('MR-13 meta keys revert to their previous value', () => {
    const { a, undo } = setup();
    a.setMeta('title', 'One');
    a.setMeta('title', 'Two');
    undo.undo();
    expect(a.materialize().meta.title).toBe('One');
    undo.undo();
    expect(a.materialize().meta.title).toBeNull();
  });

  it('notifies, caps its depth and ignores remote changes', () => {
    const a = makeDoc('a');
    const undo = new UndoManager(a, { maxSteps: 3 });
    const listener = vi.fn();
    undo.onChange(listener);
    const r = a.create('rect', {});
    for (let i = 0; i < 5; i++) a.set(r, 'x', i);
    expect(listener).toHaveBeenCalledTimes(6);
    const b = makeDoc('b');
    syncInto(a, b);
    b.set(r, 'y', 1);
    syncInto(b, a);
    expect(listener).toHaveBeenCalledTimes(6);
    let steps = 0;
    while (undo.undo().done) steps++;
    expect(steps).toBe(3);
    expect(a.getProp(r, 'x')).toBe(1);
    undo.clear();
    expect(undo.canRedo).toBe(false);
    undo.dispose();
    a.set(r, 'x', 9);
    expect(undo.canUndo).toBe(false);
    undo.attach();
    undo.attach(); // idempotent
    a.set(r, 'x', 10);
    expect(undo.undo()).toEqual({ done: true, skipped: 0 });
    expect(a.getProp(r, 'x')).toBe(9);
    expect(undo.canUndo).toBe(false);
  });

  it('undo then redo restores the materialized state (property)', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer({ min: 1, max: 60 }), (seed, steps) => {
        const random = seededRandom(seed);
        const a = makeDoc('a', seed);
        const undo = new UndoManager(a);
        randomSession([a], random, steps);
        const after = a.materialize();
        let n = 0;
        while (undo.undo().done) n++;
        for (let i = 0; i < n; i++) undo.redo();
        // Alone on the board, a full undo/redo round trip is lossless.
        expect(a.materialize()).toEqual(after);
      }),
      { numRuns: 150 },
    );
  });
});
