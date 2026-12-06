import type { OpId, ReplicaId } from './ids';
import { compareReplicaIds, isPositiveSafeInteger, isReplicaId } from './ids';

/**
 * Version vector: highest contiguous counter seen per replica (docs/PLAN.md §2, ADR 0003).
 * Immutable plain object so it can be serialized as-is. Missing entries mean 0.
 */
export type VersionVector = Readonly<Record<ReplicaId, number>>;

export const EMPTY_VV: VersionVector = Object.freeze(record());

/**
 * Null-prototype object: replica ids come from the network, and a key such as
 * `__proto__` must stay an ordinary entry.
 */
function record(): Record<ReplicaId, number> {
  return Object.create(null) as Record<ReplicaId, number>;
}

/** Counter seen for `replica` (0 if none). */
export function vvGet(vv: VersionVector, replica: ReplicaId): number {
  return Object.hasOwn(vv, replica) ? (vv[replica] ?? 0) : 0;
}

/** Whether the op is already included in `vv`. */
export function vvIncludes(vv: VersionVector, id: OpId): boolean {
  return id.c <= vvGet(vv, id.r);
}

/** Returns a copy of `vv` with `replica` set to `counter` (entries are never lowered). */
export function vvWith(vv: VersionVector, replica: ReplicaId, counter: number): VersionVector {
  if (counter <= vvGet(vv, replica)) return vv;
  const out = copy(vv);
  out[replica] = counter;
  return normalize(out);
}

/** Pointwise maximum. Commutative, associative and idempotent. */
export function vvMerge(a: VersionVector, b: VersionVector): VersionVector {
  const out = copy(a);
  for (const [r, c] of Object.entries(b)) {
    if (c > (Object.hasOwn(out, r) ? (out[r] ?? 0) : 0)) out[r] = c;
  }
  return normalize(out);
}

/** Pointwise minimum (what every given vector has seen). Used by tombstone GC. */
export function vvMeet(vectors: readonly VersionVector[]): VersionVector {
  const [first, ...rest] = vectors;
  if (first === undefined) return EMPTY_VV;
  const out = record();
  for (const [r, c] of Object.entries(first)) {
    let min = c;
    for (const v of rest) min = Math.min(min, vvGet(v, r));
    if (min > 0) out[r] = min;
  }
  return normalize(out);
}

/** Whether `a` has seen everything `b` has (a ≥ b pointwise). */
export function vvCovers(a: VersionVector, b: VersionVector): boolean {
  for (const [r, c] of Object.entries(b)) {
    if (vvGet(a, r) < c) return false;
  }
  return true;
}

export function vvEquals(a: VersionVector, b: VersionVector): boolean {
  return vvCovers(a, b) && vvCovers(b, a);
}

/** Inclusive counter range of one replica's ops. */
export interface CounterRange {
  readonly r: ReplicaId;
  readonly from: number;
  readonly to: number;
}

/**
 * Ops that `have` contains and `known` lacks, as one contiguous range per replica,
 * sorted by replica id. This is what to send to a peer whose VV is `known`.
 */
export function vvDiff(have: VersionVector, known: VersionVector): CounterRange[] {
  const ranges: CounterRange[] = [];
  for (const [r, c] of Object.entries(have)) {
    const from = vvGet(known, r) + 1;
    if (from <= c) ranges.push({ r, from, to: c });
  }
  return ranges.sort((x, y) => compareReplicaIds(x.r, y.r));
}

/** Total number of ops represented by `vv`. */
export function vvSize(vv: VersionVector): number {
  let n = 0;
  for (const c of Object.values(vv)) n += c;
  return n;
}

/** Validates untrusted input (e.g. from the network) and returns a normalized VV. */
export function parseVersionVector(value: unknown): VersionVector {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Version vector must be an object');
  }
  const out = record();
  for (const [r, c] of Object.entries(value)) {
    if (!isReplicaId(r))
      throw new TypeError(`Invalid replica id in version vector: ${JSON.stringify(r)}`);
    if (!isPositiveSafeInteger(c))
      throw new TypeError(`Invalid counter for ${r}: ${JSON.stringify(c)}`);
    out[r] = c;
  }
  return normalize(out);
}

function copy(vv: VersionVector): Record<ReplicaId, number> {
  const out = record();
  for (const [r, c] of Object.entries(vv)) out[r] = c;
  return out;
}

/** Sorted keys and frozen object, so equal vectors serialize identically. */
function normalize(vv: Record<ReplicaId, number>): VersionVector {
  const out = record();
  for (const r of Object.keys(vv).sort(compareReplicaIds)) {
    const c = vv[r];
    if (c !== undefined && c > 0) out[r] = c;
  }
  return Object.freeze(out);
}
