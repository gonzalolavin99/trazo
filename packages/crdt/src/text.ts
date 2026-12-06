/**
 * RGA text sequence (docs/PLAN.md §5.4, docs/MERGE_RULES.md MR-10).
 *
 * Every character has a {@link CharId}: the id of the op that inserted it plus
 * its code-point offset in that op's run. An insert goes right after its
 * reference character, skipping the neighbours that have a greater timestamp
 * (they were inserted concurrently at the same place and win the left spot).
 * Deleted characters stay as tombstones so later ops can still refer to them.
 *
 * Indices in this API count Unicode code points, never UTF-16 units, so a
 * character id never points inside a surrogate pair.
 *
 * The representation is a flat array: O(n) per operation, simple and fast
 * enough for shape labels and sticky notes. PLAN §5.4 allows switching to an
 * indexed tree if the benchmarks (§11) ever ask for it.
 */
import type { OpId, ReplicaId, Timestamp } from './ids';
import { compareTimestamps, isPositiveSafeInteger, isReplicaId, opIdKey } from './ids';

/** `<counter>@<replica>:<offset>`. */
export type CharId = string;
/** Reference to the start of the text. */
export const HEAD = 'HEAD';
/** A char id or {@link HEAD}. */
export type CharRef = string;

/** Longest run one text op may carry (mirrors the protocol limit). */
export const MAX_TEXT_RUN = 10_000;

export function charId(op: OpId, offset: number): CharId {
  return `${opIdKey(op)}:${offset}`;
}

const CHAR_ID = /^([1-9][0-9]{0,15})@([A-Za-z0-9_-]{1,64}):(0|[1-9][0-9]{0,8})$/;

/** Parses a char id; undefined when malformed. */
export function parseCharId(id: string): { op: OpId; offset: number } | undefined {
  const m = CHAR_ID.exec(id);
  if (!m) return undefined;
  const c = Number(m[1]);
  const r = m[2] as ReplicaId;
  if (!isPositiveSafeInteger(c) || !isReplicaId(r)) return undefined;
  return { op: { r, c }, offset: Number(m[3]) };
}

/** Splits a string into code points (what a CharId addresses). */
export const codePoints = (s: string): string[] => Array.from(s);

interface CharNode {
  readonly id: CharId;
  readonly ch: string;
  readonly ts: Timestamp;
  deleted: boolean;
}

/** Serialized char: id, code point, Lamport of its insert, deleted flag. */
export type SnapshotChar = readonly [id: CharId, ch: string, lamport: number, deleted: 0 | 1];

export class RgaText {
  #nodes: CharNode[] = [];
  readonly #byId = new Map<CharId, CharNode>();
  #visible = 0;

  /** Number of visible code points. */
  get length(): number {
    return this.#visible;
  }

  has(id: CharId): boolean {
    return this.#byId.has(id);
  }

  toString(): string {
    let out = '';
    for (const n of this.#nodes) if (!n.deleted) out += n.ch;
    return out;
  }

  /**
   * Integrates the run `chars` inserted by op `id` at `ts`, after `after`.
   * Returns false (and changes nothing) when the op is invalid: unknown
   * reference, or a reference that is not causally older than the op.
   */
  insert(after: CharRef, id: OpId, ts: Timestamp, chars: readonly string[]): boolean {
    if (chars.length === 0 || this.#byId.has(charId(id, 0))) return false;
    let pos = 0;
    if (after !== HEAD) {
      const ref = this.#byId.get(after);
      // Causality guarantees ts > ref.ts; enforcing it keeps every replica's
      // result identical even for a malformed op.
      if (!ref || compareTimestamps(ts, ref.ts) <= 0) return false;
      pos = this.#nodes.indexOf(ref) + 1;
    }
    while (
      pos < this.#nodes.length &&
      compareTimestamps((this.#nodes[pos] as CharNode).ts, ts) > 0
    ) {
      pos++;
    }
    const run = chars.map((ch, offset): CharNode => ({
      id: charId(id, offset),
      ch,
      ts,
      deleted: false,
    }));
    for (const node of run) this.#byId.set(node.id, node);
    this.#nodes.splice(pos, 0, ...run);
    this.#visible += run.length;
    return true;
  }

  /** Marks a char deleted; returns whether anything changed. */
  delete(id: CharId): boolean {
    const node = this.#byId.get(id);
    if (!node || node.deleted) return false;
    node.deleted = true;
    this.#visible--;
    return true;
  }

  /**
   * Reference for a cursor at `index` (0..length): the visible char just
   * before it, or HEAD. Resolve it later with {@link indexOf} to keep the
   * cursor in place across remote edits.
   */
  anchorAt(index: number): CharRef {
    if (index <= 0) return HEAD;
    let seen = 0;
    let last: CharRef = HEAD;
    for (const n of this.#nodes) {
      if (n.deleted) continue;
      last = n.id;
      if (++seen === index) return n.id;
    }
    return last;
  }

  /** Cursor index for an anchor: the number of visible chars up to and including it. */
  indexOf(anchor: CharRef): number {
    if (anchor === HEAD) return 0;
    const target = this.#byId.get(anchor);
    if (!target) return 0;
    let count = 0;
    for (const n of this.#nodes) {
      if (!n.deleted) count++;
      if (n === target) return count;
    }
    return count;
  }

  /** Ids of the visible chars in [start, end). */
  idsInRange(start: number, end: number): CharId[] {
    const out: CharId[] = [];
    let i = 0;
    for (const n of this.#nodes) {
      if (n.deleted) continue;
      if (i >= end) break;
      if (i >= start) out.push(n.id);
      i++;
    }
    return out;
  }

  /**
   * The visible chars among `ids`, grouped into runs that were adjacent in
   * the visible text, each with the visible char before it (or HEAD): enough
   * to re-insert them where they were (undo of a delete, PLAN §8.5).
   */
  visibleRuns(ids: Iterable<CharId>): { after: CharRef; text: string; ids: CharId[] }[] {
    const wanted = new Set(ids);
    const runs: { after: CharRef; text: string; ids: CharId[] }[] = [];
    let before: CharRef = HEAD;
    let current: { after: CharRef; text: string; ids: CharId[] } | undefined;
    for (const n of this.#nodes) {
      if (n.deleted) continue;
      if (wanted.has(n.id)) {
        if (!current) runs.push((current = { after: before, text: '', ids: [] }));
        current.text += n.ch;
        current.ids.push(n.id);
      } else {
        current = undefined;
      }
      before = n.id;
    }
    return runs;
  }

  isVisible(id: CharId): boolean {
    const n = this.#byId.get(id);
    return n !== undefined && !n.deleted;
  }

  snapshot(): SnapshotChar[] {
    return this.#nodes.map((n) => [n.id, n.ch, n.ts.lamport, n.deleted ? 1 : 0] as const);
  }

  static fromSnapshot(chars: readonly SnapshotChar[]): RgaText {
    const text = new RgaText();
    for (const [id, ch, lamport, deleted] of chars) {
      const parsed = parseCharId(id);
      if (!parsed) throw new Error(`Malformed char id in snapshot: ${id}`);
      const node: CharNode = { id, ch, ts: { lamport, r: parsed.op.r }, deleted: deleted === 1 };
      text.#nodes.push(node);
      text.#byId.set(id, node);
      if (!node.deleted) text.#visible++;
    }
    return text;
  }
}
