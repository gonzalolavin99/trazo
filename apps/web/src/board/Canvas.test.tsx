import { Doc, seededRandom } from '@trazo/crdt';
import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Canvas } from './Canvas';
import { BoardStore } from './store';

function seeded() {
  const doc = new Doc({ replicaId: 'a', random: seededRandom(3) });
  const rect = doc.create('rect', { x: 10, y: 20, w: 100, h: 50, fill: '#ff0000', rotation: 45 });
  const ellipse = doc.create('ellipse', { x: 0, y: 0, w: 40, h: 20 });
  const sticky = doc.create('sticky', { x: 5, y: 5, w: 10, h: 10 });
  return { store: new BoardStore(doc), rect, ellipse, sticky };
}

describe('Canvas', () => {
  it('renders a seeded document in paint order with an accessible name', () => {
    const { store, rect, ellipse, sticky } = seeded();
    const { container, getByRole } = render(<Canvas store={store} />);
    expect(getByRole('application', { name: 'Whiteboard canvas' })).toBeTruthy();
    const shapes = [...container.querySelectorAll('[data-shape-id]')];
    expect(shapes.map((s) => s.getAttribute('data-shape-id'))).toEqual([rect, ellipse, sticky]);
    const r = shapes[0] as SVGRectElement;
    expect(r.tagName).toBe('rect');
    expect(r.getAttribute('width')).toBe('100');
    expect(r.getAttribute('fill')).toBe('#ff0000');
    expect(r.getAttribute('transform')).toBe('rotate(45 60 45)');
    expect(shapes[1]?.tagName).toBe('ellipse');
    expect(shapes[1]?.getAttribute('rx')).toBe('20');
    // Sticky notes draw their background and their text.
    expect(shapes[2]?.getAttribute('data-shape-type')).toBe('sticky');
    expect(shapes[2]?.querySelector('foreignObject .shape-text')).toBeTruthy();
  });

  it('updates when the document changes, and ignores invalid prop values', () => {
    const { store, rect } = seeded();
    const { container } = render(<Canvas store={store} camera={{ x: 10, y: 0, zoom: 2 }} />);
    act(() => {
      store.doc.set(rect, 'w', 'oops'); // a bad value from an old client must not crash rendering
      store.doc.set(rect, 'opacity', 7);
    });
    const r = container.querySelector(`[data-shape-id="${rect}"]`);
    expect(r?.getAttribute('width')).toBe('0');
    expect(r?.getAttribute('opacity')).toBe('1');
    expect(container.querySelector('g')?.getAttribute('transform')).toBe(
      'translate(-20 0) scale(2)',
    );
    act(() => {
      store.doc.delete(rect);
    });
    expect(container.querySelector(`[data-shape-id="${rect}"]`)).toBeNull();
  });

  it('renders text and hides it while the shape is being edited', () => {
    const { store, sticky } = seeded();
    store.doc.insertText(sticky, 0, 'Remember 😀');
    const { container, rerender } = render(<Canvas store={store} />);
    expect(container.querySelector('.shape-text')?.textContent).toBe('Remember 😀');
    rerender(<Canvas store={store} editing={sticky} />);
    expect(container.querySelector('.shape-text')).toBeNull();
  });

  it('draws frames behind every other shape, with a label', () => {
    const { store, rect } = seeded();
    const frame = store.doc.create('frame', { x: 0, y: 0, w: 500, h: 500, name: 'Ideas' });
    const { container } = render(<Canvas store={store} />);
    const ids = [...container.querySelectorAll('[data-shape-id]')].map((s) =>
      s.getAttribute('data-shape-id'),
    );
    expect(ids[0]).toBe(frame); // created last, painted first
    expect(ids[1]).toBe(rect);
    expect(container.querySelector('.frame-label')?.textContent).toBe('Ideas');
  });

  it('draws freehand paths from points normalized to their box', () => {
    const { store } = seeded();
    const path = store.doc.create(
      'path',
      { x: 10, y: 10, w: 100, h: 50 },
      {
        points: [
          [0, 0],
          [0.5, 1],
          [1, 0],
        ],
      },
    );
    const { container } = render(<Canvas store={store} />);
    const d = container.querySelector(`[data-shape-id="${path}"] path`)?.getAttribute('d');
    expect(d).toBe('M10 10 L60 60 L110 10');
  });

  it('draws a bound arrow on the outline of its shapes, and follows them', () => {
    const doc = new Doc({ replicaId: 'a', random: seededRandom(3) });
    const a = doc.create('rect', { x: 0, y: 0, w: 100, h: 100 });
    const b = doc.create('rect', { x: 300, y: 0, w: 100, h: 100 });
    const arrow = doc.create('arrow', {
      x1: 50,
      y1: 50,
      x2: 350,
      y2: 50,
      bindStart: a,
      bindEnd: b,
    });
    const store = new BoardStore(doc);
    const { container } = render(<Canvas store={store} />);
    const line = () => container.querySelector(`[data-shape-id="${arrow}"] line`);
    expect([line()?.getAttribute('x1'), line()?.getAttribute('x2')]).toEqual(['100', '300']);
    expect(container.querySelector(`[data-shape-id="${arrow}"] polygon`)).toBeTruthy();
    act(() => {
      doc.set(b, 'x', 500);
    });
    expect(line()?.getAttribute('x2')).toBe('500');
    act(() => {
      doc.delete(b); // falls back to the stored end
    });
    expect(line()?.getAttribute('x2')).toBe('350');
  });

  it('renders lines with a wide invisible hit stroke', () => {
    const { store } = seeded();
    const line = store.doc.create('line', { x1: 0, y1: 0, x2: 30, y2: 40, stroke: '#000000' });
    const { container } = render(<Canvas store={store} />);
    const g = container.querySelector(`[data-shape-id="${line}"]`);
    expect(g?.tagName).toBe('g');
    const [visible, hit] = [...(g?.querySelectorAll('line') ?? [])];
    expect(visible?.getAttribute('x2')).toBe('30');
    expect(hit?.getAttribute('class')).toBe('hit');
  });
});
