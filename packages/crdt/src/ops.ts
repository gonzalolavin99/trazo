/**
 * Operation types (docs/PLAN.md §4, docs/MERGE_RULES.md).
 */
import type { OpId, Timestamp } from './ids';
import { opIdKey } from './ids';
import type { CharId, CharRef } from './text';

/** JSON-compatible value stored in registers. */
export type Json =
  null | boolean | number | string | readonly Json[] | { readonly [k: string]: Json };

export const SHAPE_TYPES = [
  'rect',
  'ellipse',
  'line',
  'arrow',
  'path',
  'text',
  'sticky',
  'frame',
] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];

/** Shape id = `opIdKey` of the op that created the shape (MR-04). */
export type ShapeId = string;

/** Point of a freehand path, normalized to the shape box (0..1) (PLAN §3). */
export type Point = readonly [x: number, y: number];

/** Property key reserved for the z-order register (MR-06). */
export const Z_KEY = 'z';

interface OpBase {
  readonly id: OpId;
  readonly lamport: number;
  /** Transaction id shared by the ops of one user action (PLAN §2). */
  readonly tx?: string | undefined;
}

export interface CreateOp extends OpBase {
  readonly kind: 'create';
  readonly type: ShapeType;
  readonly props: Readonly<Record<string, Json>>;
  readonly z: string;
  readonly points?: readonly Point[] | undefined;
}

export interface SetOp extends OpBase {
  readonly kind: 'set';
  readonly shape: ShapeId;
  readonly key: string;
  readonly value: Json;
}

export interface SetManyOp extends OpBase {
  readonly kind: 'setMany';
  readonly shape: ShapeId;
  readonly values: Readonly<Record<string, Json>>;
}

export interface DeleteOp extends OpBase {
  readonly kind: 'delete';
  readonly shape: ShapeId;
}

export interface RestoreOp extends OpBase {
  readonly kind: 'restore';
  readonly shape: ShapeId;
}

export interface MetaSetOp extends OpBase {
  readonly kind: 'metaSet';
  readonly key: string;
  readonly value: Json;
}

/**
 * Inserts the code points of `chars` as one run (MR-10): as a right child of
 * `after`, or, when `before` is given, as a left child of `before` (Fugue).
 */
export interface TextInsertOp extends OpBase {
  readonly kind: 'textInsert';
  readonly shape: ShapeId;
  readonly after: CharRef;
  readonly before?: CharId | undefined;
  readonly chars: string;
}

/** Tombstones the given chars of a shape's text (MR-10). */
export interface TextDeleteOp extends OpBase {
  readonly kind: 'textDelete';
  readonly shape: ShapeId;
  readonly targets: readonly CharId[];
}

export type Op =
  CreateOp | SetOp | SetManyOp | DeleteOp | RestoreOp | MetaSetOp | TextInsertOp | TextDeleteOp;
export type OpKind = Op['kind'];

/** Distributes `Omit` over the union so each variant keeps its own fields. */
export type OpPayload = Op extends infer T
  ? T extends Op
    ? Omit<T, 'id' | 'lamport' | 'tx'>
    : never
  : never;

/** LWW timestamp of an op (MR-02). */
export function opTimestamp(op: Op): Timestamp {
  return { lamport: op.lamport, r: op.id.r };
}

/** Id of the shape an op creates or targets, if any. */
export function opShape(op: Op): ShapeId | undefined {
  switch (op.kind) {
    case 'create':
      return opIdKey(op.id);
    case 'metaSet':
      return undefined;
    default:
      return op.shape;
  }
}
