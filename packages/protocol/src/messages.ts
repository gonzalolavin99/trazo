/**
 * WebSocket messages (docs/PLAN.md §6, docs/PROTOCOL.md).
 */
import type { DocSnapshot } from '@trazo/crdt';
import { z } from 'zod';
import { LIMITS } from './limits';
import {
  boardIdSchema,
  opSchema,
  replicaIdSchema,
  shapeIdSchema,
  versionVectorSchema,
} from './schemas';

/** Wire protocol version. Bump on any incompatible change. */
export const PROTOCOL_VERSION = 2;
/** Oldest client protocol version the server still accepts (2: Fugue text, snapshot format 2). */
export const MIN_PROTOCOL_VERSION = 2;

export const ERROR_CODES = [
  'BAD_TOKEN',
  'BOARD_NOT_FOUND',
  'TOO_FAR_BEHIND',
  'RATE_LIMIT',
  'INVALID_MESSAGE',
  'INVALID_OP',
  'MESSAGE_TOO_LARGE',
  'UPGRADE_REQUIRED',
  'READ_ONLY',
  'LIMIT_EXCEEDED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const finite = z.number().refine(Number.isFinite, 'must be finite');
const point = z.strictObject({ x: finite, y: finite });
const displayName = z.string().trim().min(1).max(64);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'invalid color');
const opsList = z.array(opSchema).max(LIMITS.maxOpsPerMessage);

/** Ephemeral presence fields, sent by clients and relayed by the server. */
const presenceFields = {
  cursor: point.nullable().optional(),
  selection: z.array(shapeIdSchema).max(LIMITS.maxSelection).optional(),
  viewport: z.strictObject({ x: finite, y: finite, w: finite, h: finite }).optional(),
  typing: shapeIdSchema.nullable().optional(),
  draft: z
    .array(z.tuple([finite, finite]))
    .max(LIMITS.maxPathPoints)
    .nullable()
    .optional(),
};

const ping = z.strictObject({ type: z.literal('ping'), t: finite.optional() });
const pong = z.strictObject({ type: z.literal('pong'), t: finite.optional() });

// ───────────────────────── client → server ─────────────────────────

export const helloSchema = z.strictObject({
  type: z.literal('hello'),
  protocol: z.int().positive(),
  board: boardIdSchema,
  replicaId: replicaIdSchema,
  vv: versionVectorSchema,
  token: z.string().min(1).max(128),
  name: displayName,
  color,
});

export const clientMessageSchema = z.discriminatedUnion('type', [
  helloSchema,
  z.strictObject({ type: z.literal('ops'), ops: opsList }),
  z.strictObject({ type: z.literal('ack'), vv: versionVectorSchema }),
  z.strictObject({ type: z.literal('presence'), ...presenceFields }),
  ping,
  pong,
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type HelloMessage = z.infer<typeof helloSchema>;

// ───────────────────────── server → client ─────────────────────────

/** Snapshots are produced by the server's own engine; only the envelope is checked. */
const snapshotSchema = z.custom<DocSnapshot>(
  (v) => typeof v === 'object' && v !== null && (v as { format?: unknown }).format === 2,
  'invalid snapshot',
);

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('welcome'),
    protocol: z.int().positive(),
    vv: versionVectorSchema,
    role: z.enum(['edit', 'view']),
    serverTime: finite,
    snapshot: snapshotSchema.optional(),
  }),
  z.strictObject({ type: z.literal('ops'), ops: opsList }),
  /** What the server has persisted: the client may trim its outbox up to here. */
  z.strictObject({ type: z.literal('ack'), vv: versionVectorSchema }),
  z.strictObject({
    type: z.literal('presence'),
    replicaId: replicaIdSchema,
    name: displayName,
    color,
    ...presenceFields,
  }),
  z.strictObject({ type: z.literal('leave'), replicaId: replicaIdSchema }),
  /** GC removed these deleted shapes (MR-14); clients drop them too. */
  z.strictObject({
    type: z.literal('purge'),
    shapes: z.array(shapeIdSchema).min(1).max(LIMITS.maxShapesPerBoard),
  }),
  z.strictObject({
    type: z.literal('error'),
    code: z.enum(ERROR_CODES),
    message: z.string().max(500),
    retryable: z.boolean(),
  }),
  ping,
  pong,
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;
