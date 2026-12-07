import { Doc, seededRandom } from '@trazo/crdt';
import { describe, expect, it } from 'vitest';
import { parse, paste, serialize } from './clipboard';

function board() {
  const doc = new Doc({ replicaId: 'a', random: seededRandom(5) });
  const frame = doc.create('frame', { x: 0, y: 0, w: 300, h: 300 });
  const note = doc.create('sticky', { x: 10, y: 10, w: 100, h: 100, parentFrame: frame });
  doc.insertText(note, 0, 'hi 👋');
  const other = doc.create('rect', { x: 500, y: 0, w: 10, h: 10 });
  const arrow = doc.create('arrow', {
    x1: 110,
    y1: 50,
    x2: 500,
    y2: 5,
    bindStart: note,
    bindEnd: other,
  });
  const path = doc.create(
    'path',
    { x: 0, y: 0, w: 10, h: 10 },
    {
      points: [
        [0, 0],
        [1, 1],
      ],
    },
  );
  return { doc, frame, note, other, arrow, path };
}

describe('clipboard', () => {
  it('round-trips shapes with new ids, offset, text, points and internal references', () => {
    const { doc, frame, note, arrow, path } = board();
    const shapes = [frame, note, arrow, path]
      .map((id) => doc.getShape(id))
      .filter((s) => s !== undefined);
    const clip = parse(serialize(shapes));
    expect(clip?.shapes).toHaveLength(4);
    const target = new Doc({ replicaId: 'b', random: seededRandom(6) });
    const ids = paste(target, clip ?? { trazo: 1, shapes: [] }, 20, 20);
    expect(ids).toHaveLength(4);
    const [f, n, a, p] = ids.map((id) => target.getShape(id));
    expect(f?.type).toBe('frame');
    expect(n?.props).toMatchObject({ x: 30, y: 30, parentFrame: f?.id });
    expect(n?.text).toBe('hi 👋');
    // Bound to the pasted note; the binding to a shape not copied is dropped.
    expect(a?.props).toMatchObject({ bindStart: n?.id, x1: 130, x2: 520 });
    expect(a?.props.bindEnd).toBeUndefined();
    expect(p?.points).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id.endsWith('@b')).toBe(true);
  });

  it('pastes on top of everything, in the copied order', () => {
    const { doc, note, other } = board();
    const text = serialize(
      [doc.getShape(other), doc.getShape(note)].filter((s) => s !== undefined),
    );
    const clip = parse(text);
    const ids = clip ? paste(doc, clip, 0, 0) : [];
    const order = doc.materialize().shapes.map((s) => s.id);
    expect(order.slice(-2)).toEqual(ids);
  });

  it('rejects anything that is not a valid trazo clip', () => {
    expect(parse('hello')).toBeNull();
    expect(parse('{"trazo":2,"shapes":[]}')).toBeNull();
    expect(parse('{"trazo":1,"shapes":[]}')).toBeNull();
    expect(parse('{"trazo":1,"shapes":[{"id":"1@a","type":"blob","props":{}}]}')).toBeNull();
    expect(parse('{"trazo":1,"shapes":[{"id":"1@a","type":"rect","props":{"x":"7"}}]}')).toBeNull();
    expect(
      parse('{"trazo":1,"shapes":[{"id":"1@a","type":"rect","props":{},"points":[[0,0]]}]}'),
    ).toBeNull();
    // Invalid shapes are skipped, valid ones kept.
    const mixed = parse(
      '{"trazo":1,"shapes":[{"id":"1@a","type":"rect","props":{"fill":"url(x)"}},{"id":"2@a","type":"rect","props":{"x":1}}]}',
    );
    expect(mixed?.shapes.map((s) => s.id)).toEqual(['2@a']);
  });
});
