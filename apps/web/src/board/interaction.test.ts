import type { ChangeEvent } from '@trazo/crdt';
import { Doc, seededRandom } from '@trazo/crdt';
import { describe, expect, it } from 'vitest';
import { Interaction } from './interaction';
import { BoardStore } from './store';

function setup(tool: 'select' | 'rect' = 'select') {
  const doc = new Doc({ replicaId: 'a', random: seededRandom(1) });
  const a = doc.create('rect', { x: 0, y: 0, w: 10, h: 10 });
  const b = doc.create('rect', { x: 100, y: 0, w: 10, h: 10 });
  const store = new BoardStore(doc);
  const ui = new Interaction(store, { tool });
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push(e));
  return { doc, store, ui, a, b, events };
}

const canvas = { kind: 'canvas' } as const;

describe('Interaction', () => {
  it('draws a rectangle, then selects it and switches back to select', () => {
    const { doc, ui, events } = setup('rect');
    ui.down({ x: 10, y: 10 }, canvas);
    ui.move({ x: 50, y: 30 });
    expect(ui.getState().draft).toEqual({ tool: 'rect', box: { x: 10, y: 10, w: 40, h: 20 } });
    ui.up({ x: 50, y: 30 });
    const [created] = ui.getState().selection;
    expect(created && doc.getShape(created)?.props).toMatchObject({ x: 10, y: 10, w: 40, h: 20 });
    expect(ui.getState()).toMatchObject({ tool: 'select', draft: null, gesture: null });
    expect(events).toHaveLength(1);
  });

  it('cycles the selection through shapes with the keyboard, then lets go', () => {
    const { ui, a, b } = setup();
    expect(ui.cycle()).toBe(a);
    expect(ui.cycle()).toBe(b);
    expect(ui.cycle()).toBeNull(); // past the last one: focus may leave the board
    expect(ui.getState().selection).toEqual([]);
    expect(ui.cycle(true)).toBe(b);
    expect(ui.cycle(true)).toBe(a);
    expect(ui.cycle(true)).toBeNull();
    ui.select([a, b]);
    expect(ui.cycle()).toBeNull(); // a multiple selection is left by Tab
  });

  it('inserts a shape of the current tool at a point, for keyboard users', () => {
    const { doc, ui } = setup('rect');
    const id = ui.insertAt({ x: 200, y: 200 });
    expect(id && doc.getShape(id)?.props).toMatchObject({ x: 120, y: 150, w: 160, h: 100 });
    expect(ui.getState()).toMatchObject({ tool: 'select', selection: [id] });
    ui.setTool('arrow');
    const arrow = ui.insertAt({ x: 0, y: 300 });
    expect(arrow && doc.getShape(arrow)?.type).toBe('arrow');
    ui.setTool('pen');
    expect(ui.insertAt({ x: 0, y: 0 })).toBeUndefined();
    ui.setTool('rect');
    ui.setCanEdit(false);
    expect(ui.insertAt({ x: 0, y: 0 })).toBeUndefined();
  });

  it('ignores tiny drags when drawing (a click is not a shape)', () => {
    const { doc, ui } = setup('rect');
    ui.down({ x: 10, y: 10 }, canvas);
    ui.up({ x: 11, y: 11 });
    expect(doc.shapeIds()).toHaveLength(2);
  });

  it('draws lines, snapping to 45° with shift', () => {
    const { doc, ui } = setup();
    ui.setTool('line');
    ui.down({ x: 0, y: 0 }, canvas);
    ui.up({ x: 10, y: 9 }, { shift: true });
    const id = ui.getState().selection[0] ?? '';
    const p = doc.getShape(id)?.props ?? {};
    expect(doc.getShape(id)?.type).toBe('line');
    expect(p.x2).toBeCloseTo(p.y2 as number);
  });

  it('moves the selection as a preview, then commits one transaction', () => {
    const { doc, store, ui, a, events } = setup();
    ui.down({ x: 5, y: 5 }, { kind: 'shape', id: a });
    ui.move({ x: 25, y: 15 });
    expect(store.getShape(a)?.props).toMatchObject({ x: 20, y: 10 });
    expect(doc.getProp(a, 'x')).toBe(0); // nothing written yet
    expect(events).toHaveLength(0);
    ui.up({ x: 35, y: 25 });
    expect(doc.getShape(a)?.props).toMatchObject({ x: 30, y: 20 });
    expect(store.hasPreview).toBe(false);
    expect(events).toHaveLength(1);
    expect(new Set(events[0]?.ops.map((op) => op.tx)).size).toBe(1);
  });

  it('a click on a shape selects it without writing anything', () => {
    const { ui, a, events } = setup();
    ui.down({ x: 5, y: 5 }, { kind: 'shape', id: a });
    ui.up({ x: 5, y: 5 });
    expect(ui.getState().selection).toEqual([a]);
    expect(ui.getState().frame).toEqual({ x: 0, y: 0, w: 10, h: 10, rotation: 0 });
    expect(events).toHaveLength(0);
  });

  it('shift-click toggles; a click on the canvas clears', () => {
    const { ui, a, b } = setup();
    ui.down({ x: 0, y: 0 }, { kind: 'shape', id: a });
    ui.up({ x: 0, y: 0 });
    ui.down({ x: 0, y: 0 }, { kind: 'shape', id: b }, { shift: true });
    expect(ui.getState().selection).toEqual([a, b]);
    ui.down({ x: 0, y: 0 }, { kind: 'shape', id: a }, { shift: true });
    expect(ui.getState().selection).toEqual([b]);
    ui.down({ x: 500, y: 500 }, canvas);
    ui.up({ x: 500, y: 500 });
    expect(ui.getState().selection).toEqual([]);
  });

  it('marquee selects what it touches', () => {
    const { ui, a, b } = setup();
    ui.down({ x: -5, y: -5 }, canvas);
    ui.move({ x: 50, y: 50 });
    expect(ui.getState().marquee).toEqual({ x: -5, y: -5, w: 55, h: 55 });
    expect(ui.getState().selection).toEqual([a]);
    ui.up({ x: 105, y: 5 });
    expect(ui.getState().selection).toEqual([a, b]);
    expect(ui.getState().marquee).toBeNull();
  });

  it('resizes from a handle', () => {
    const { doc, ui, a } = setup();
    ui.select([a]);
    ui.down({ x: 10, y: 10 }, { kind: 'handle', handle: 'se' });
    ui.up({ x: 30, y: 20 });
    expect(doc.getShape(a)?.props).toMatchObject({ x: 0, y: 0, w: 30, h: 20 });
  });

  it('rotates with the rotate handle, snapping with shift', () => {
    const { doc, ui, a } = setup();
    ui.select([a]);
    ui.down({ x: 5, y: -20 }, { kind: 'handle', handle: 'rotate' });
    ui.up({ x: 30, y: 4 }, { shift: true });
    expect(doc.getProp(a, 'rotation')).toBe(90);
  });

  it('cancel drops the preview and writes nothing', () => {
    const { doc, store, ui, a, events } = setup();
    ui.down({ x: 0, y: 0 }, { kind: 'shape', id: a });
    ui.move({ x: 50, y: 50 });
    ui.cancel();
    expect(store.getShape(a)?.props.x).toBe(0);
    expect(doc.getProp(a, 'x')).toBe(0);
    expect(events).toHaveLength(0);
  });

  it('deletes and nudges the selection, one transaction each', () => {
    const { doc, ui, a, b, events } = setup();
    ui.selectAll();
    ui.nudge(0, 10);
    expect(doc.getProp(b, 'y')).toBe(10);
    ui.deleteSelection();
    expect(doc.isVisible(a) || doc.isVisible(b)).toBe(false);
    expect(ui.getState().selection).toEqual([]);
    expect(events).toHaveLength(2);
  });

  it('view-only: selecting works, editing does not', () => {
    const { doc, ui, a, events } = setup();
    ui.setCanEdit(false);
    ui.down({ x: 0, y: 0 }, { kind: 'shape', id: a });
    ui.move({ x: 40, y: 40 });
    ui.up({ x: 40, y: 40 });
    ui.nudge(5, 5);
    ui.deleteSelection();
    ui.setTool('rect');
    ui.down({ x: 0, y: 0 }, canvas);
    ui.up({ x: 50, y: 50 });
    expect(ui.getState().selection).toEqual([]);
    expect(doc.isVisible(a)).toBe(true);
    expect(events).toHaveLength(0);
  });

  it('dispose then attach resumes following the doc (React StrictMode)', () => {
    const { doc, ui, a } = setup();
    ui.select([a]);
    ui.dispose();
    ui.attach();
    ui.attach();
    doc.set(a, 'x', 33);
    expect(ui.getState().frame?.x).toBe(33);
  });

  it('a click with the sticky tool creates a note and starts editing it', () => {
    const { doc, ui } = setup();
    ui.setTool('sticky');
    ui.down({ x: 300, y: 300 }, canvas);
    ui.up({ x: 300, y: 300 });
    const id = ui.getState().editing ?? '';
    expect(doc.getShape(id)).toMatchObject({
      type: 'sticky',
      props: { x: 200, y: 200, w: 200, h: 200, fill: '#fde68a' },
    });
    expect(ui.getState()).toMatchObject({ tool: 'select', selection: [id] });
  });

  it('empty text shapes disappear when editing stops; sticky notes stay', () => {
    const { doc, ui } = setup();
    ui.setTool('text');
    ui.down({ x: 0, y: 0 }, canvas);
    ui.up({ x: 0, y: 0 });
    const text = ui.getState().editing ?? '';
    ui.down({ x: 900, y: 900 }, canvas); // clicking elsewhere ends editing
    expect(ui.getState().editing).toBeNull();
    expect(doc.isVisible(text)).toBe(false);

    ui.setTool('sticky');
    ui.down({ x: 0, y: 0 }, canvas);
    ui.up({ x: 0, y: 0 });
    const note = ui.getState().editing ?? '';
    ui.stopEditing();
    expect(doc.isVisible(note)).toBe(true);
  });

  it('Enter edits a single selected text shape; other shapes cannot be edited', () => {
    const { doc, ui, a } = setup();
    const note = doc.create('sticky', {});
    ui.select([note]);
    ui.editSelection();
    expect(ui.getState().editing).toBe(note);
    ui.stopEditing();
    ui.edit(a);
    expect(ui.getState().editing).toBeNull();
    ui.setCanEdit(false);
    ui.edit(note);
    expect(ui.getState().editing).toBeNull();
  });

  it('follows remote edits and drops shapes deleted elsewhere from the selection', () => {
    const { doc, ui, a, b } = setup();
    const remote = new Doc({ replicaId: 'b', random: seededRandom(2) });
    remote.applyRemote(doc.opsSince({}));
    ui.select([a, b]);
    remote.set(a, 'x', -50);
    remote.delete(b);
    doc.applyRemote(remote.opsSince(doc.vv));
    expect(ui.getState().selection).toEqual([a]);
    expect(ui.getState().frame?.x).toBe(-50);
  });

  describe('arrows (TZ-21)', () => {
    it('binds both ends to the shapes under the pointer, drawn on their outlines', () => {
      const { doc, ui, a, b } = setup();
      ui.setTool('arrow');
      ui.down({ x: 5, y: 5 }, canvas);
      ui.move({ x: 105, y: 5 });
      const draft = ui.getState().draft;
      expect(draft).toMatchObject({ tool: 'arrow', bindStart: a, bindEnd: b });
      expect(draft?.tool === 'arrow' && draft.targets).toHaveLength(2);
      ui.up({ x: 105, y: 5 });
      const id = ui.getState().selection[0] ?? '';
      expect(doc.getShape(id)?.props).toMatchObject({
        bindStart: a,
        bindEnd: b,
        x1: 10,
        y1: 5,
        x2: 100,
        y2: 5,
      });
    });

    it('leaves free ends unbound, and never binds both ends to one shape', () => {
      const { doc, ui, a } = setup();
      ui.setTool('arrow');
      ui.down({ x: 2, y: 2 }, canvas);
      ui.up({ x: 8, y: 8 });
      expect(doc.shapeIds()).toHaveLength(2); // too short once both ends sit on `a`
      ui.setTool('arrow');
      ui.down({ x: 5, y: 5 }, canvas);
      ui.up({ x: 50, y: 50 });
      const id = ui.getState().selection[0] ?? '';
      expect(doc.getShape(id)?.props).toMatchObject({ bindStart: a, x2: 50, y2: 50 });
      expect(doc.getShape(id)?.props.bindEnd).toBeUndefined();
    });

    it('moving a bound shape re-stores the arrow ends in the same transaction', () => {
      const { doc, ui, a, b, events } = setup();
      ui.setTool('arrow');
      ui.down({ x: 5, y: 5 }, canvas);
      ui.up({ x: 105, y: 5 });
      const arrow = ui.getState().selection[0] ?? '';
      events.length = 0;
      ui.down({ x: 105, y: 5 }, { kind: 'shape', id: b });
      ui.up({ x: 205, y: 5 });
      expect(events).toHaveLength(1);
      expect(doc.getShape(arrow)?.props).toMatchObject({ bindStart: a, bindEnd: b, x2: 200 });
    });

    it('dragging the arrow alone detaches it from shapes that stay behind', () => {
      const { doc, ui, store } = setup();
      ui.setTool('arrow');
      ui.down({ x: 5, y: 5 }, canvas);
      ui.up({ x: 105, y: 5 });
      const arrow = ui.getState().selection[0] ?? '';
      ui.down({ x: 50, y: 5 }, { kind: 'shape', id: arrow });
      ui.move({ x: 50, y: 105 });
      expect(store.getShape(arrow)?.props).toMatchObject({ bindStart: null, y1: 105 });
      ui.up({ x: 50, y: 105 });
      expect(doc.getShape(arrow)?.props).toMatchObject({
        bindStart: null,
        bindEnd: null,
        x1: 10,
        y1: 105,
        x2: 100,
        y2: 105,
      });
    });

    it('moving an arrow with both its shapes keeps the bindings', () => {
      const { doc, ui, a, b } = setup();
      ui.setTool('arrow');
      ui.down({ x: 5, y: 5 }, canvas);
      ui.up({ x: 105, y: 5 });
      const arrow = ui.getState().selection[0] ?? '';
      ui.selectAll();
      ui.down({ x: 5, y: 5 }, { kind: 'shape', id: a });
      ui.up({ x: 5, y: 55 });
      expect(doc.getShape(arrow)?.props).toMatchObject({ bindStart: a, bindEnd: b, y1: 55 });
    });
  });

  describe('pen (TZ-21)', () => {
    it('commits one simplified path with normalized points', () => {
      const { doc, ui, events } = setup();
      ui.setTool('pen');
      ui.down({ x: 200, y: 200 }, canvas);
      for (let i = 1; i <= 50; i++) ui.move({ x: 200 + i * 2, y: 200 + i });
      expect(ui.getState().draft).toMatchObject({ tool: 'pen' });
      expect(events).toHaveLength(0);
      ui.up({ x: 300, y: 250 });
      expect(events).toHaveLength(1);
      const id = ui.getState().selection[0] ?? '';
      const path = doc.getShape(id);
      expect(path?.type).toBe('path');
      expect(path?.props).toMatchObject({ x: 200, y: 200, w: 100, h: 50 });
      expect(path?.points).toEqual([
        [0, 0],
        [1, 1],
      ]);
      expect(ui.getState()).toMatchObject({ tool: 'select', draft: null });
    });

    it('a click draws a dot', () => {
      const { doc, ui } = setup();
      ui.setTool('pen');
      ui.down({ x: 300, y: 300 }, canvas);
      ui.up({ x: 300, y: 300 });
      const id = ui.getState().selection[0] ?? '';
      expect(doc.getShape(id)?.points).toEqual([
        [0, 0],
        [0, 0],
      ]);
    });
  });

  describe('frames (TZ-21)', () => {
    function framed() {
      const env = setup();
      env.ui.setTool('frame');
      env.ui.down({ x: -20, y: -20 }, canvas);
      env.ui.up({ x: 50, y: 50 });
      const frame = env.ui.getState().selection[0] ?? '';
      return { ...env, frame };
    }

    it('adopts the shapes whose center it covers', () => {
      const { doc, a, b, frame } = framed();
      expect(doc.getShape(frame)?.type).toBe('frame');
      expect(doc.getProp(a, 'parentFrame')).toBe(frame);
      expect(doc.getProp(b, 'parentFrame')).toBeUndefined();
    });

    it('new shapes drawn inside join it', () => {
      const { doc, ui, frame } = framed();
      ui.setTool('rect');
      ui.down({ x: 20, y: 20 }, canvas);
      ui.up({ x: 40, y: 40 });
      const id = ui.getState().selection[0] ?? '';
      expect(doc.getProp(id, 'parentFrame')).toBe(frame);
    });

    it('moves its children with it, in one transaction', () => {
      const { doc, ui, a, b, frame, events } = framed();
      events.length = 0;
      ui.down({ x: 40, y: 40 }, { kind: 'shape', id: frame });
      ui.up({ x: 140, y: 40 });
      expect(events).toHaveLength(1);
      expect(doc.getShape(frame)?.props).toMatchObject({ x: 80 });
      expect(doc.getShape(a)?.props).toMatchObject({ x: 100, parentFrame: frame });
      expect(doc.getShape(b)?.props).toMatchObject({ x: 100 }); // not a child
    });

    it('shapes dragged out leave it, and dragged in join it', () => {
      const { doc, ui, a, b, frame } = framed();
      ui.select([a]);
      ui.down({ x: 5, y: 5 }, { kind: 'shape', id: a });
      ui.up({ x: 305, y: 5 });
      expect(doc.getProp(a, 'parentFrame')).toBeNull();
      ui.down({ x: 105, y: 5 }, { kind: 'shape', id: b });
      ui.up({ x: 15, y: 15 });
      expect(doc.getProp(b, 'parentFrame')).toBe(frame);
    });

    it('deleting a frame deletes its children', () => {
      const { doc, ui, a, b, frame } = framed();
      ui.select([frame]);
      ui.deleteSelection();
      expect(doc.isVisible(frame)).toBe(false);
      expect(doc.isVisible(a)).toBe(false);
      expect(doc.isVisible(b)).toBe(true);
    });

    it('arrow keys nudge a frame with its children', () => {
      const { doc, ui, a, frame } = framed();
      ui.select([frame]);
      ui.nudge(10, 0);
      expect(doc.getShape(a)?.props).toMatchObject({ x: 10 });
      expect(doc.getProp(a, 'parentFrame')).toBe(frame);
    });
  });

  describe('style, arrange, clipboard (TZ-23)', () => {
    it('styles the selection in one transaction', () => {
      const { doc, ui, a, b, events } = setup();
      ui.select([a, b]);
      ui.setStyle({ stroke: '#dc2626', strokeWidth: 4 });
      expect(events).toHaveLength(1);
      expect(doc.getShape(b)?.props).toMatchObject({ stroke: '#dc2626', strokeWidth: 4 });
    });

    it('brings to front and sends to back', () => {
      const { doc, ui, a, b } = setup();
      const order = () => doc.materialize().shapes.map((s) => s.id);
      expect(order()).toEqual([a, b]);
      ui.select([a]);
      ui.arrange('front');
      expect(order()).toEqual([b, a]);
      ui.arrange('back');
      expect(order()).toEqual([a, b]);
      ui.arrange('backward'); // already at the back: nothing written
      expect(order()).toEqual([a, b]);
    });

    it('duplicates with an offset that grows on repeated pastes', () => {
      const { doc, ui, a } = setup();
      ui.select([a]);
      const text = ui.copy() ?? '';
      expect(ui.paste(text)).toBe(true);
      const first = ui.getState().selection[0] ?? '';
      expect(doc.getShape(first)?.props).toMatchObject({ x: 16, y: 16 });
      ui.paste(text);
      const second = ui.getState().selection[0] ?? '';
      expect(doc.getShape(second)?.props).toMatchObject({ x: 32, y: 32 });
      expect(ui.paste('not a clip')).toBe(false);
    });

    it('cut removes the shapes; a pasted frame comes with its children, selected as one', () => {
      const { doc, ui, a } = setup();
      ui.setTool('frame');
      ui.down({ x: -20, y: -20 }, canvas);
      ui.up({ x: 50, y: 50 });
      const frame = ui.getState().selection[0] ?? '';
      const text = ui.cut() ?? '';
      expect(doc.isVisible(frame)).toBe(false);
      expect(doc.isVisible(a)).toBe(false);
      ui.paste(text);
      const [pastedFrame, ...rest] = ui.getState().selection;
      expect(rest).toEqual([]);
      expect(doc.getShape(pastedFrame ?? '')?.type).toBe('frame');
      expect(doc.shapeIds().filter((id) => doc.isVisible(id))).toHaveLength(3);
    });

    it('exports the selection, or everything when nothing is selected', () => {
      const { ui, a } = setup();
      expect(ui.exportShapes()).toHaveLength(2);
      ui.select([a]);
      expect(ui.exportShapes().map((s) => s.id)).toEqual([a]);
    });
  });
});
