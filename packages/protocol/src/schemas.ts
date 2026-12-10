/**
 * Zod schemas for ops and props (docs/PLAN.md §3, §4, §6). Everything a peer
 * sends is validated here before it reaches the engine.
 */
import type { Json, Op } from '@trazo/crdt';
import { HEAD, SHAPE_TYPES, Z_KEY, codePoints, isValidKey } from '@trazo/crdt';
import { z } from 'zod';
import { isBoundedJson } from './json';
import { LIMITS } from './limits';

export const replicaIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid replica id');
export const boardIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'invalid board id');
export const counterSchema = z.int().positive();
export const opIdSchema = z.strictObject({ r: replicaIdSchema, c: counterSchema });
/** Shape ids are op id keys: `<counter>@<replica>`. */
export const shapeIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}@[A-Za-z0-9_-]{1,64}$/, 'invalid shape id');
/** Char ids: `<counter>@<replica>:<code-point offset>` (MR-10). */
export const charIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}@[A-Za-z0-9_-]{1,64}:(0|[1-9][0-9]{0,8})$/, 'invalid char id');
export const propKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'invalid property key');
export const jsonSchema = z.custom<Json>(isBoundedJson, 'invalid or oversized JSON value');

export const versionVectorSchema = z
  .record(replicaIdSchema, counterSchema)
  .refine((vv) => Object.keys(vv).length <= 100_000, 'version vector too large');

const finite = z.number().refine(Number.isFinite, 'must be finite');
const color = z
  .string()
  .regex(/^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|transparent|[a-z][a-z0-9-]{0,31})$/, 'invalid color');
const shapeRef = shapeIdSchema.nullable();

/**
 * Known shape properties and their value schemas. Unknown keys are accepted as
 * bounded JSON (forward compatibility, PLAN §3) but not rendered.
 */
export const KNOWN_PROPS: Readonly<Record<string, z.ZodType<Json>>> = {
  x: finite,
  y: finite,
  w: finite.refine((n) => n >= 0, 'must be >= 0'),
  h: finite.refine((n) => n >= 0, 'must be >= 0'),
  rotation: finite,
  x1: finite,
  y1: finite,
  x2: finite,
  y2: finite,
  opacity: z.number().min(0).max(1),
  strokeWidth: z.number().min(0).max(100),
  fontSize: z.number().min(1).max(512),
  fill: color,
  stroke: color,
  parentFrame: shapeRef,
  bindStart: shapeRef,
  bindEnd: shapeRef,
  [Z_KEY]: z.string().refine(isValidKey, 'invalid fractional index'),
};

function checkProp(
  key: string,
  value: Json,
  ctx: z.RefinementCtx,
  path: (string | number)[],
): void {
  const schema = Object.hasOwn(KNOWN_PROPS, key) ? KNOWN_PROPS[key] : undefined;
  // null unsets a property (undo of a first write, MR-13); every shape keeps its z.
  if (!schema || (value === null && key !== Z_KEY)) return;
  const result = schema.safeParse(value);
  if (!result.success) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: `${key}: ${result.error.issues[0]?.message ?? 'invalid'}`,
    });
  }
}

const propsSchema = z
  .record(propKeySchema, jsonSchema)
  .refine((p) => Object.keys(p).length <= LIMITS.maxPropsPerOp, 'too many properties')
  .superRefine((props, ctx) => {
    for (const [key, value] of Object.entries(props)) checkProp(key, value, ctx, [key]);
  });

const pointSchema = z.tuple([finite, finite]).readonly();

const opBase = {
  id: opIdSchema,
  lamport: counterSchema,
  tx: z.string().max(80).optional(),
};

const createOp = z
  .strictObject({
    ...opBase,
    kind: z.literal('create'),
    type: z.enum(SHAPE_TYPES),
    props: propsSchema,
    z: z.string().refine(isValidKey, 'invalid fractional index'),
    points: z.array(pointSchema).max(LIMITS.maxPathPoints).optional(),
  })
  .refine((op) => op.type === 'path' || op.points === undefined, 'only paths have points');

const setOp = z
  .strictObject({
    ...opBase,
    kind: z.literal('set'),
    shape: shapeIdSchema,
    key: propKeySchema,
    value: jsonSchema,
  })
  .superRefine((op, ctx) => {
    checkProp(op.key, op.value, ctx, ['value']);
  });

const setManyOp = z
  .strictObject({
    ...opBase,
    kind: z.literal('setMany'),
    shape: shapeIdSchema,
    values: propsSchema,
  })
  .refine((op) => Object.keys(op.values).length > 0, 'setMany needs at least one value');

const deleteOp = z.strictObject({ ...opBase, kind: z.literal('delete'), shape: shapeIdSchema });
const restoreOp = z.strictObject({ ...opBase, kind: z.literal('restore'), shape: shapeIdSchema });
const metaSetOp = z
  .strictObject({ ...opBase, kind: z.literal('metaSet'), key: propKeySchema, value: jsonSchema })
  .refine(
    (op) =>
      op.key !== 'title' ||
      op.value === null ||
      (typeof op.value === 'string' && op.value.length <= 200),
    'title must be a string of at most 200 chars (or null)',
  );

const textInsertOp = z.strictObject({
  ...opBase,
  kind: z.literal('textInsert'),
  shape: shapeIdSchema,
  after: z.union([z.literal(HEAD), charIdSchema]),
  before: charIdSchema.optional(),
  // Cheap UTF-16 bound first, then the exact code-point count.
  chars: z
    .string()
    .min(1)
    .max(LIMITS.maxTextChars * 2)
    .refine(
      (s) => codePoints(s).length <= LIMITS.maxTextChars,
      `at most ${LIMITS.maxTextChars} code points`,
    )
    .refine((s) => s.isWellFormed(), 'lone surrogate'),
});

const textDeleteOp = z.strictObject({
  ...opBase,
  kind: z.literal('textDelete'),
  shape: shapeIdSchema,
  targets: z.array(charIdSchema).min(1).max(LIMITS.maxTextChars),
});

/** Any op this protocol version understands. Unknown kinds are rejected. */
export const opSchema: z.ZodType<Op> = z.discriminatedUnion('kind', [
  createOp,
  setOp,
  setManyOp,
  deleteOp,
  restoreOp,
  metaSetOp,
  textInsertOp,
  textDeleteOp,
]);
