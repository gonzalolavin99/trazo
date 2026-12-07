/**
 * Copy / paste / duplicate (TZ-23). Shapes travel as JSON, so they can move
 * between boards (PLAN §8.4); pasted shapes always get new ids and new z keys
 * on top (r2). Everything read from the clipboard is untrusted: each shape is
 * validated with the same schema the server applies to a `create` op.
 */
import type { Doc, Json, Point, ShapeId, ShapeState, ShapeType } from '@trazo/crdt';
import { codePoints } from '@trazo/crdt';
import { LIMITS, opSchema } from '@trazo/protocol';
import { translatePatch } from './transform';

export const CLIPBOARD_VERSION = 1;
const MAX_SHAPES = 5_000;
const MAX_TEXT = 100_000;
const REFS = ['parentFrame', 'bindStart', 'bindEnd'] as const;

export interface ClipShape {
  readonly id: ShapeId;
  readonly type: ShapeType;
  readonly props: Readonly<Record<string, Json>>;
  readonly points?: readonly Point[];
  readonly text?: string;
}

export interface Clip {
  readonly trazo: typeof CLIPBOARD_VERSION;
  readonly shapes: readonly ClipShape[];
}

/** Shapes (in paint order, arrows already resolved) → clipboard text. */
export function serialize(shapes: readonly ShapeState[]): string {
  const clip: Clip = {
    trazo: CLIPBOARD_VERSION,
    shapes: shapes.map((s) => {
      // z is assigned on paste; the rest is copied as is.
      const { z: _z, ...props } = s.props;
      return {
        id: s.id,
        type: s.type,
        props,
        ...(s.points ? { points: s.points } : {}),
        ...(s.text ? { text: s.text } : {}),
      };
    }),
  };
  return JSON.stringify(clip);
}

/** Clipboard text → shapes, or null when it is not a valid trazo clip. */
export function parse(text: string): Clip | null {
  if (text.length > LIMITS.maxMessageBytes) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { trazo, shapes } = data as { trazo?: unknown; shapes?: unknown };
  if (trazo !== CLIPBOARD_VERSION || !Array.isArray(shapes) || shapes.length > MAX_SHAPES) {
    return null;
  }
  const out: ClipShape[] = [];
  for (const raw of shapes as unknown[]) {
    const shape = validShape(raw);
    if (shape) out.push(shape);
  }
  return out.length > 0 ? { trazo: CLIPBOARD_VERSION, shapes: out } : null;
}

function validShape(raw: unknown): ClipShape | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { id, type, props, points, text } = raw as Record<string, unknown>;
  if (typeof id !== 'string') return null;
  const op = opSchema.safeParse({
    id: { r: 'clip', c: 1 },
    lamport: 1,
    kind: 'create',
    type,
    props,
    z: 'a0',
    ...(points !== undefined ? { points } : {}),
  });
  if (!op.success || op.data.kind !== 'create') return null;
  if (
    text !== undefined &&
    (typeof text !== 'string' || !text.isWellFormed() || codePoints(text).length > MAX_TEXT)
  ) {
    return null;
  }
  return {
    id,
    type: op.data.type,
    props: op.data.props,
    ...(op.data.points ? { points: op.data.points } : {}),
    ...(typeof text === 'string' && text !== '' ? { text } : {}),
  };
}

/**
 * Creates the clip's shapes on `doc`, offset by (dx, dy), as one transaction,
 * and returns their new ids. References between pasted shapes (frame, arrow
 * bindings) follow the new ids; references to anything else are dropped.
 */
export function paste(doc: Doc, clip: Clip, dx: number, dy: number): ShapeId[] {
  const ids = new Map<ShapeId, ShapeId>();
  const created: ShapeId[] = [];
  doc.transact(() => {
    // Frames first, so children can point to them.
    const ordered = [
      ...clip.shapes.filter((s) => s.type === 'frame'),
      ...clip.shapes.filter((s) => s.type !== 'frame'),
    ];
    const pending: [ShapeId, ClipShape][] = [];
    for (const shape of ordered) {
      const props: Record<string, Json> = Object.fromEntries(
        Object.entries(shape.props).filter(([key]) => !(REFS as readonly string[]).includes(key)),
      );
      const state: ShapeState = { id: '', type: shape.type, z: '', props };
      Object.assign(props, translatePatch(state, dx, dy));
      const id = doc.create(shape.type, props, shape.points ? { points: shape.points } : {});
      ids.set(shape.id, id);
      pending.push([id, shape]);
    }
    for (const [id, shape] of pending) {
      const refs: Record<string, Json> = {};
      for (const key of REFS) {
        const target = shape.props[key];
        const mapped = typeof target === 'string' ? ids.get(target) : undefined;
        if (mapped !== undefined && mapped !== id) refs[key] = mapped;
      }
      if (Object.keys(refs).length > 0) doc.setMany(id, refs);
      if (shape.text) doc.insertText(id, 0, shape.text);
    }
    // Keep the clip's paint order: creates went frames-first.
    for (const shape of clip.shapes) {
      const id = ids.get(shape.id);
      if (id !== undefined) created.push(id);
    }
  });
  return created;
}
