import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DocSnapshot } from './doc';
import { Doc } from './doc';
import type { Op } from './ops';
import { HEAD, MAX_TEXT_RUN, RgaText, charId, parseCharId } from './text';
import { makeDoc, randomSession, seededRandom, shuffle, syncInto } from './testing';

function withText(text = '') {
  const doc = makeDoc('a');
  const id = doc.create('text', {});
  doc.insertText(id, 0, text);
  return { doc, id };
}

describe('char ids', () => {
  it('round-trip and reject malformed input', () => {
    expect(charId({ r: 'abc', c: 12 }, 3)).toBe('12@abc:3');
    expect(parseCharId('12@abc:3')).toEqual({ op: { r: 'abc', c: 12 }, offset: 3 });
    for (const bad of ['HEAD', '0@a:0', '1@a:01', '1@a', '1@a:-1', '1@a b:0']) {
      expect(parseCharId(bad)).toBeUndefined();
    }
  });
});

describe('local text editing', () => {
  it('inserts, deletes and replaces by code-point index', () => {
    const { doc, id } = withText('hello');
    doc.insertText(id, 5, ' world');
    doc.insertText(id, 0, '¡');
    doc.deleteText(id, 1, 1);
    expect(doc.getText(id)).toBe('¡ello world');
    doc.replaceText(id, 1, 5, 'Hi');
    expect(doc.getText(id)).toBe('¡Hi world');
    expect(doc.getShape(id)?.text).toBe('¡Hi world');
  });

  it('clamps out-of-range indices and ignores empty edits', () => {
    const { doc, id } = withText('ab');
    const before = doc.vv;
    doc.insertText(id, 1, '');
    doc.deleteText(id, 5, 3);
    expect(doc.vv).toBe(before);
    doc.insertText(id, 99, 'c');
    doc.insertText(id, -4, '_');
    expect(doc.getText(id)).toBe('_abc');
  });

  it('never splits a surrogate pair', () => {
    const { doc, id } = withText('a😀b');
    doc.deleteText(id, 1, 1);
    expect(doc.getText(id)).toBe('ab');
    doc.insertText(id, 1, '👍🏽');
    expect(doc.getText(id)).toBe('a👍🏽b');
  });

  it('one replace is one transaction and one change event', () => {
    const { doc, id } = withText('abc');
    const events: Op[][] = [];
    doc.onChange((e) => events.push([...e.ops]));
    doc.replaceText(id, 0, 3, 'xyz');
    expect(events).toHaveLength(1);
    expect(events[0]?.map((op) => op.kind)).toEqual(['textDelete', 'textInsert']);
    expect(new Set(events[0]?.map((op) => op.tx)).size).toBe(1);
  });

  it('splits long texts into runs of MAX_TEXT_RUN', () => {
    const { doc, id } = withText();
    const ops: Op[] = [];
    doc.onChange((e) => ops.push(...e.ops));
    const long = 'x'.repeat(MAX_TEXT_RUN * 2 + 5);
    doc.insertText(id, 0, long);
    expect(ops).toHaveLength(3);
    expect(doc.getText(id)).toBe(long);
    doc.deleteText(id, 0, long.length);
    expect(ops).toHaveLength(6);
    expect(doc.getText(id)).toBe('');
  });

  it('shapes without text ops have no text field', () => {
    const doc = makeDoc('a');
    const id = doc.create('rect', {});
    expect(doc.getShape(id)).not.toHaveProperty('text');
    expect(doc.getText(id)).toBe('');
  });
});

describe('concurrent text (MR-10)', () => {
  it('concurrent inserts at the same place: the newer timestamp goes first, everywhere', () => {
    const { doc: a, id } = withText('ac');
    const b = makeDoc('b');
    syncInto(a, b);
    a.insertText(id, 1, 'X');
    b.insertText(id, 1, 'Y');
    b.insertText(id, 2, 'Z'); // b's clock is ahead: its run wins the left spot
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getText(id)).toBe(b.getText(id));
    expect(a.getText(id)).toBe('aYZXc');
  });

  it('forward typing never interleaves', () => {
    const { doc: a, id } = withText('[]');
    const b = makeDoc('b');
    syncInto(a, b);
    for (const ch of 'abc') a.insertText(id, a.getText(id).length - 1, ch);
    for (const ch of 'xyz') b.insertText(id, b.getText(id).length - 1, ch);
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getText(id)).toBe(b.getText(id));
    expect(['[abcxyz]', '[xyzabc]']).toContain(a.getText(id));
  });

  it('backward typing never interleaves either (Fugue left children)', () => {
    for (const start of ['', '[]']) {
      const { doc: a, id } = withText(start);
      const b = makeDoc('b');
      syncInto(a, b);
      const at = start === '' ? 0 : 1;
      // Each user types their word right to left, always at the same index.
      for (const ch of 'cba') a.insertText(id, at, ch);
      for (const ch of 'zyx') b.insertText(id, at, ch);
      syncInto(a, b);
      syncInto(b, a);
      expect(a.getText(id)).toBe(b.getText(id));
      const words = start === '' ? ['abcxyz', 'xyzabc'] : ['[abcxyz]', '[xyzabc]'];
      expect(words).toContain(a.getText(id));
    }
  });

  it('mixed forward and backward typing by several people never interleaves', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
        fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 3, maxLength: 3 }),
        (backward, lengths) => {
          const { doc: base, id } = withText('<>');
          const docs = ['p', 'q', 'r'].map((r) => {
            const d = makeDoc(r);
            syncInto(base, d);
            return d;
          });
          const words = docs.map((d, i) => {
            const word = d.replicaId.repeat(lengths[i] as number);
            for (let k = 0; k < word.length; k++) {
              // Forward: always after what this user typed; backward: always at index 1.
              d.insertText(id, backward[i] ? 1 : 1 + k, word[k] as string);
            }
            return word;
          });
          for (const d of docs) for (const other of docs) syncInto(d, other);
          const text = (docs[0] as Doc).getText(id);
          for (const d of docs) expect(d.getText(id)).toBe(text);
          for (const word of words) expect(text).toContain(word);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('a remote op with an unknown or newer `before` is a no-op on every replica', () => {
    const t = new RgaText();
    t.insert(HEAD, { r: 'a', c: 1 }, { lamport: 1, r: 'a' }, ['x']);
    expect(t.insert(HEAD, { r: 'a', c: 2 }, { lamport: 2, r: 'a' }, ['y'], '9@z:0')).toBe(false);
    expect(t.insert(HEAD, { r: 'b', c: 1 }, { lamport: 1, r: 'a' }, ['y'], '1@a:0')).toBe(false);
    expect(t.insert(HEAD, { r: 'b', c: 1 }, { lamport: 2, r: 'b' }, ['y'], '1@a:0')).toBe(true);
    expect(t.toString()).toBe('yx');
  });

  it('snapshots keep the tree: later concurrent inserts land the same as with the full history', () => {
    const { doc: a, id } = withText('mid');
    for (const ch of 'cba') a.insertText(id, 0, ch); // left children
    const b = Doc.fromSnapshot(a.snapshot(), { replicaId: 'b', random: seededRandom(2) });
    const c = makeDoc('c');
    syncInto(a, c);
    const base = a.vv;
    for (const d of [a, b, c]) d.insertText(id, 0, d.replicaId);
    const ops = [a, b, c].flatMap((d) => d.opsSince(base).filter((op) => op.id.r === d.replicaId));
    for (const d of [a, b, c]) d.applyRemote(ops);
    expect(b.getText(id)).toBe(a.getText(id));
    expect(c.getText(id)).toBe(a.getText(id));
  });

  it('a delete concurrent with an insert next to it keeps the insert', () => {
    const { doc: a, id } = withText('abc');
    const b = makeDoc('b');
    syncInto(a, b);
    a.deleteText(id, 1, 1);
    b.insertText(id, 2, '!');
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getText(id)).toBe('a!c');
    expect(b.getText(id)).toBe('a!c');
  });

  it('inserting after a char deleted concurrently still lands in the right place', () => {
    const { doc: a, id } = withText('abc');
    const b = makeDoc('b');
    syncInto(a, b);
    a.deleteText(id, 0, 3);
    b.insertText(id, 2, '+');
    syncInto(a, b);
    syncInto(b, a);
    expect(a.getText(id)).toBe('+');
    expect(b.getText(id)).toBe('+');
  });

  it('buffers text ops until the referenced chars arrive', () => {
    const { doc: a, id } = withText('ab');
    const b = makeDoc('b');
    syncInto(a, b);
    a.insertText(id, 2, 'cd'); // op 3 on a
    const c = makeDoc('c');
    syncInto(a, c);
    c.insertText(id, 4, 'e'); // depends on a's op 3
    const fromC = c.opsSince(b.vv).filter((op) => op.id.r === 'c');
    expect(b.applyRemote(fromC)).toMatchObject({ applied: 0, buffered: 1 });
    expect(b.applyRemote(a.opsSince(b.vv))).toMatchObject({ applied: 2, buffered: 0 });
    expect(b.getText(id)).toBe('abcde');
  });

  it('ops with invalid references are no-ops on every replica', () => {
    const { doc: a, id } = withText('ab');
    const b = makeDoc('b');
    syncInto(a, b);
    const [first] = a.opsSince({}).filter((op) => op.kind === 'textInsert');
    const opRef = first?.id ?? { r: 'a', c: 1 };
    const bad: Op[] = [
      // Offset past the end of an applied run.
      {
        kind: 'textInsert',
        id: { r: 'z', c: 1 },
        lamport: 50,
        shape: id,
        after: charId(opRef, 9),
        chars: 'Q',
      },
      // Reference with a newer timestamp than the op itself (impossible causally).
      {
        kind: 'textInsert',
        id: { r: 'z', c: 2 },
        lamport: 1,
        shape: id,
        after: charId(opRef, 0),
        chars: 'Q',
      },
      {
        kind: 'textInsert',
        id: { r: 'z', c: 3 },
        lamport: 51,
        shape: id,
        after: 'garbage',
        chars: 'Q',
      },
      {
        kind: 'textDelete',
        id: { r: 'z', c: 4 },
        lamport: 52,
        shape: id,
        targets: ['nope', charId(opRef, 7)],
      },
    ];
    expect(a.applyRemote(bad)).toMatchObject({ applied: 4, buffered: 0 });
    expect(b.applyRemote(bad)).toMatchObject({ applied: 4, buffered: 0 });
    expect(a.getText(id)).toBe('ab');
    expect(b.getText(id)).toBe('ab');
  });

  it('converges whatever the delivery order (property)', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer({ min: 1, max: 200 }), (seed, steps) => {
        const random = seededRandom(seed);
        const docs = ['a', 'b', 'c'].map((r) => makeDoc(r, seed));
        const ops = randomSession(docs, random, steps);
        const x = makeDoc('x');
        const y = makeDoc('y');
        x.applyRemote(shuffle(ops, random));
        for (const op of shuffle(ops, random)) y.applyRemote([op, op]);
        expect(x.bufferedCount).toBe(0);
        expect(y.materialize()).toEqual(x.materialize());
      }),
      { numRuns: 200 },
    );
  });
});

describe('cursor preservation', () => {
  it('keeps the cursor next to the same char across remote edits', () => {
    const { doc: a, id } = withText('hello world');
    const b = makeDoc('b');
    syncInto(a, b);
    const cursor = a.textAnchor(id, 5); // after "hello"
    b.insertText(id, 0, '>> ');
    b.insertText(id, b.getText(id).length, '!');
    syncInto(b, a);
    expect(a.textIndex(id, cursor)).toBe(8);
    b.deleteText(id, 3, 5); // deletes "hello", including the anchor char
    syncInto(b, a);
    expect(a.getText(id)).toBe('>>  world!');
    expect(a.textIndex(id, cursor)).toBe(3);
    expect(a.textIndex(id, a.textAnchor(id, 0))).toBe(0);
    expect(a.textAnchor(id, 0)).toBe(HEAD);
  });
});

describe('snapshots', () => {
  it('round-trip text, tombstones included', () => {
    const { doc, id } = withText('abc');
    doc.deleteText(id, 1, 1);
    const restored = Doc.fromSnapshot(JSON.parse(JSON.stringify(doc.snapshot())) as DocSnapshot, {
      replicaId: 'b',
      random: seededRandom(1),
    });
    expect(restored.getText(id)).toBe('ac');
    // A late op that targets the tombstone still applies cleanly.
    const late = makeDoc('c');
    syncInto(doc, late);
    late.insertText(id, 1, 'X');
    restored.applyRemote(late.opsSince(restored.vv));
    doc.applyRemote(late.opsSince(doc.vv));
    expect(restored.materialize()).toEqual(doc.materialize());
  });

  it('RgaText rejects malformed snapshot ids', () => {
    expect(() => RgaText.fromSnapshot([['bad', 'x', 1, 0, HEAD, 0]])).toThrow(/Malformed/);
    expect(() => RgaText.fromSnapshot([['1@a:0', 'x', 1, 0, '9@z:0', 0]])).toThrow(
      /Unknown parent/,
    );
  });
});
