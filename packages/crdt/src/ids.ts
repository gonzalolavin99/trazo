/**
 * Identifiers and timestamps (docs/PLAN.md §2, §4).
 */

/** Opaque replica identifier: 16 random bytes encoded as base64url (22 chars). */
export type ReplicaId = string;

/** Globally unique op identifier: replica + per-replica counter (1, 2, 3, …). */
export interface OpId {
  readonly r: ReplicaId;
  readonly c: number;
}

/** Timestamp used for last-writer-wins: total order by `(lamport, replica)`. */
export interface Timestamp {
  readonly lamport: number;
  readonly r: ReplicaId;
}

const REPLICA_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `value` is a syntactically valid replica id. */
export function isReplicaId(value: unknown): value is ReplicaId {
  return typeof value === 'string' && REPLICA_ID_PATTERN.test(value);
}

/** Whether `n` is a valid counter or Lamport value: a positive safe integer. */
export function isPositiveSafeInteger(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

/** Compares replica ids by UTF-16 code unit order, the order used for tie-breaks. */
export function compareReplicaIds(a: ReplicaId, b: ReplicaId): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Total order on timestamps: Lamport first, replica id as tie-break. */
export function compareTimestamps(a: Timestamp, b: Timestamp): number {
  return a.lamport - b.lamport || compareReplicaIds(a.r, b.r);
}

/** Total order on op ids: replica id first, then counter. Used for deterministic iteration. */
export function compareOpIds(a: OpId, b: OpId): number {
  return compareReplicaIds(a.r, b.r) || a.c - b.c;
}

export function opIdEquals(a: OpId, b: OpId): boolean {
  return a.r === b.r && a.c === b.c;
}

/** Stable string key for maps and sets: `counter@replica`. */
export function opIdKey(id: OpId): string {
  return `${id.c}@${id.r}`;
}

/** Inverse of {@link opIdKey}. Throws on malformed input. */
export function parseOpIdKey(key: string): OpId {
  const at = key.indexOf('@');
  const c = Number(key.slice(0, at));
  const r = key.slice(at + 1);
  if (at <= 0 || !isPositiveSafeInteger(c) || !isReplicaId(r)) {
    throw new Error(`Malformed op id key: ${key}`);
  }
  return { r, c };
}

/** Encodes bytes as unpadded base64url. */
function base64url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    const chars = i + 2 < bytes.length ? 4 : i + 1 < bytes.length ? 3 : 2;
    for (let k = 0; k < chars; k++) out += alphabet.charAt((n >> (18 - 6 * k)) & 63);
  }
  return out;
}

/**
 * Creates a replica id from 16 random bytes provided by the caller
 * (the engine never reads ambient randomness).
 */
export function replicaIdFromBytes(bytes: Uint8Array): ReplicaId {
  if (bytes.length !== 16) throw new Error('A replica id needs exactly 16 random bytes');
  return base64url(bytes);
}
