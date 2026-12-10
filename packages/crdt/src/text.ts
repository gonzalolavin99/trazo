/**
 * Collaborative text (docs/PLAN.md §5.4, docs/MERGE_RULES.md MR-10): an RGA
 * tree with Fugue's left children, so concurrent runs never interleave.
 *
 * Every character has a {@link CharId}: the id of the op that inserted it plus
 * its code-point offset in that op's run. Characters form a tree. An insert
 * becomes a right child of its `after` char (or of the HEAD root) or, when the
 * op names a `before` char, a left child of it. The text is the in-order walk
 * of the tree (left children, the char, right children); siblings are ordered
 * newest first by timestamp. With right children only this is exactly RGA.
 * Within a run, each char is the right child of the previous one.
 *
 * The author chooses the side (Fugue): to insert right after char `a`, the run
 * goes under `a` as a right child if `a` has none yet, otherwise as a left
 * child of `a`'s in-order successor. Someone typing forward builds a chain of
 * right children, someone typing backward a chain of left children, and two
 * concurrent chains under the same char stay whole.
 *
 * Deleted characters stay as tombstones so later ops can still refer to them.
 * Indices count Unicode code points, never UTF-16 units.
 *
 * The visible order is kept in a flat array next to the tree: O(n) per
 * operation, enough for shape labels and sticky notes.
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
  /** Parent char, or null for the HEAD root. */
  parent: CharNode | null;
  readonly side: Side;
  /** Children on each side, newest first. */
  readonly left: CharNode[];
  readonly right: CharNode[];
}

type Side = 'left' | 'right';

/**
 * Serialized char, in text order: id, code point, Lamport of its insert,
 * deleted flag, parent (a char id or HEAD) and side (0 right, 1 left).
 */
export type SnapshotChar = readonly [
  id: CharId,
  ch: string,
  lamport: number,
  deleted: 0 | 1,
  parent: CharRef,
  side: 0 | 1,
];

/** Where a new run goes: right after `after`, or as a left child of `before` (Fugue). */
export interface Placement {
  readonly after: CharRef;
  readonly before?: CharId;
}

/** Inserts `node` among `siblings`, keeping them newest first; returns its index. */
function addSibling(siblings: CharNode[], node: CharNode): number {
  let i = 0;
  while (i < siblings.length && compareTimestamps((siblings[i] as CharNode).ts, node.ts) > 0) i++;
  siblings.splice(i, 0, node);
  return i;
}

/** First char of a subtree in text order. */
function firstOf(node: CharNode): CharNode {
  let n = node;
  while (n.left.length > 0) n = n.left[0] as CharNode;
  return n;
}

/** Last char of a subtree in text order. */
function lastOf(node: CharNode): CharNode {
  let n = node;
  while (n.right.length > 0) n = n.right[n.right.length - 1] as CharNode;
  return n;
}

export class RgaText {
  /** Every char, in text order. */
  readonly #nodes: CharNode[] = [];
  readonly #byId = new Map<CharId, CharNode>();
  /** Right children of the HEAD root (no char comes before HEAD). */
  readonly #top: CharNode[] = [];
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
   * Where to insert so the new chars come right after `after` (MR-10): as its
   * right child when it has none, else as a left child of its successor.
   */
  placement(after: CharRef): Placement {
    const node = after === HEAD ? null : this.#byId.get(after);
    if (node === undefined) return { after }; // unknown: the op will be a no-op anyway
    const right = node === null ? this.#top : node.right;
    if (right.length === 0) return { after };
    // The successor in text order: the first char of the right subtree.
    const next = this.#nodes[node === null ? 0 : this.#nodes.indexOf(node) + 1] as CharNode;
    return { after, before: next.id };
  }

  /**
   * Integrates the run `chars` inserted by op `id` at `ts`: under `before` as
   * a left child when given, else under `after` as a right child. Returns
   * false (and changes nothing) when the op is invalid: an unknown reference,
   * or one that is not causally older than the op.
   */
  insert(
    after: CharRef,
    id: OpId,
    ts: Timestamp,
    chars: readonly string[],
    before?: CharId,
  ): boolean {
    if (chars.length === 0 || this.#byId.has(charId(id, 0))) return false;
    // Causality guarantees ts > ref.ts; enforcing it keeps every replica's
    // result identical even for a malformed op.
    const older = (ref: CharNode | undefined): ref is CharNode =>
      ref !== undefined && compareTimestamps(ts, ref.ts) > 0;
    const afterNode = after === HEAD ? null : this.#byId.get(after);
    if (afterNode !== null && !older(afterNode)) return false;
    const beforeNode = before === undefined ? undefined : this.#byId.get(before);
    if (before !== undefined && !older(beforeNode)) return false;

    const parent = beforeNode ?? afterNode;
    const side: Side = beforeNode ? 'left' : 'right';
    const first: CharNode = {
      id: charId(id, 0),
      ch: chars[0] as string,
      ts,
      deleted: false,
      parent,
      side,
      left: [],
      right: [],
    };
    const siblings = parent === null ? this.#top : parent[side];
    const k = addSibling(siblings, first);
    // Its place in text order: after the previous sibling's subtree, or at the
    // start of the parent's left or right region.
    let pos: number;
    if (k > 0) pos = this.#nodes.indexOf(lastOf(siblings[k - 1] as CharNode)) + 1;
    else if (side === 'right') pos = parent === null ? 0 : this.#nodes.indexOf(parent) + 1;
    else {
      const next = siblings[1];
      pos = this.#nodes.indexOf(next ? firstOf(next) : (parent as CharNode));
    }
    const run = [first];
    for (let offset = 1; offset < chars.length; offset++) {
      const prev = run[offset - 1] as CharNode;
      const node: CharNode = {
        id: charId(id, offset),
        ch: chars[offset] as string,
        ts,
        deleted: false,
        parent: prev,
        side: 'right',
        left: [],
        right: [],
      };
      prev.right.push(node);
      run.push(node);
    }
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
    return this.#nodes.map(
      (n) =>
        [
          n.id,
          n.ch,
          n.ts.lamport,
          n.deleted ? 1 : 0,
          n.parent === null ? HEAD : n.parent.id,
          n.side === 'left' ? 1 : 0,
        ] as const,
    );
  }

  static fromSnapshot(chars: readonly SnapshotChar[]): RgaText {
    const text = new RgaText();
    const parents: CharRef[] = [];
    for (const [id, ch, lamport, deleted, parent, side] of chars) {
      const parsed = parseCharId(id);
      if (!parsed) throw new Error(`Malformed char id in snapshot: ${id}`);
      const node: CharNode = {
        id,
        ch,
        ts: { lamport, r: parsed.op.r },
        deleted: deleted === 1,
        parent: null,
        side: side === 1 ? 'left' : 'right',
        left: [],
        right: [],
      };
      text.#nodes.push(node);
      text.#byId.set(id, node);
      parents.push(parent);
      if (!node.deleted) text.#visible++;
    }
    // Left children come before their parent in text order: link in a second pass.
    text.#nodes.forEach((node, i) => {
      const ref = parents[i] as CharRef;
      const parent = ref === HEAD ? null : text.#byId.get(ref);
      if (parent === undefined) throw new Error(`Unknown parent ${ref} in snapshot`);
      node.parent = parent;
      addSibling(parent === null ? text.#top : parent[node.side], node);
    });
    return text;
  }
}
