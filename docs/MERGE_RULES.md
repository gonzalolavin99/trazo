# Merge rules

Every field of a board has exactly one merge rule. Each rule has an id (`MR-xx`); the intention tests in `packages/crdt/src/*.test.ts` start with that id, so `grep MR-05` finds the rule, the code and its tests.

Notation: `ts(op) = (op.lamport, op.id.r)`, compared lexicographically (Lamport first, replica id by code unit order as tie-break). This is a total order: two different ops never have the same timestamp, because one replica never issues two ops with the same Lamport value.

## MR-01 — Op identity, per-replica contiguity and duplicates

- An op id is `(replica, counter)`; counters start at 1 and increase by 1 per op.
- A replica's ops are applied **in counter order**: op `(r, c)` is applied only when op `(r, c-1)` has been applied.
  - `c ≤ vv[r]` → duplicate, ignored.
  - `c > vv[r] + 1` → buffered until the gap is filled.
- Consequence: the version vector alone identifies what a replica has; re-delivery is always safe.

## MR-02 — Lamport clock

- Local op: `lamport = clock + 1`.
- Applying a remote op: `clock = max(clock, op.lamport)`.
- So an op always has a greater timestamp than every op its author had applied when creating it (causality is respected by LWW).

## MR-03 — Last-writer-wins properties

- Each `(shape, key)` is a register `{ value, ts }`. A write replaces it iff `ts(op) > register.ts`.
- `setMany` is one op writing several registers; each key is compared independently (a `setMany` can win `x` and lose `y`).
- A shape's initial props are written by its `create` op with the create's timestamp.

## MR-04 — Create and causal dependencies

- The id of a shape is the key of the op that created it: `"<counter>@<replica>"`. Two creates can never collide.
- `set`, `setMany`, `delete` and `restore` depend on the shape's `create`. If it has not arrived, the op (and, by MR-01, every later op of the same replica) is buffered until it does.
- The buffer is bounded (default 10 000 ops). Only ops that actually wait count: a batch of any size whose ops are ready (e.g. a large offline outbox replayed at load) applies in one call. Overflow raises `BufferOverflowError` and the replica must resync from a snapshot.

## MR-05 — Delete and restore (visibility)

- Visibility is an LWW register: `create` writes `true`, `delete` writes `false`, `restore` writes `true`, each with its op's timestamp.
- Property writes on a deleted shape are still merged, so a later `restore` shows the latest values.
- **Edit vs. concurrent delete:** the delete hides the shape (if its timestamp is greater than the last create/restore); the concurrent edit is kept and becomes visible again on restore. The UI shows "X deleted a shape you were editing".
- **Delete vs. concurrent restore:** the one with the greater timestamp wins.

## MR-06 — Z-order

- `z` is an LWW property holding a fractional index key (base 62). New shapes go on top (`keyBetween(topmost, null)` + jitter).
- "Bring forward/backward" writes a new `z` between the neighbours' keys.
- Keys carry a 3-digit random suffix (injected RNG) so concurrent inserts at the same spot almost never get equal keys; equal keys still paint deterministically (MR-09).
- Keys grow logarithmically when inserting at the front or back, and by ~1 char every 6 inserts when always inserting between the same two neighbours. If that ever matters, a rebalance (rewriting `z` of a range of shapes with evenly spread keys via `keysBetween`) is an ordinary sequence of LWW writes; no special merge rule is needed.

## MR-07 — Board meta

- `meta` (title, background, grid…) is a map of LWW registers, same rule as MR-03.

## MR-08 — Unknown op kinds

- An op whose `kind` this version does not know is applied as a no-op: it advances the version vector (so sync keeps working) but changes nothing. The protocol version handshake (`UPGRADE_REQUIRED`, PLAN §6) keeps that window short.

## MR-09 — Materialization

- `materialize()` returns visible shapes sorted by `(z, shapeId)` (code unit order), each with props sorted by key, and `meta` sorted by key. The output depends only on the set of applied ops, never on their delivery order.
- Keys from the network (including `__proto__`) are stored as plain data.

## MR-10 — Text (RGA tree with Fugue left children)

- A shape's text is a sequence of Unicode **code points**. Each char's id is `<counter>@<replica>:<offset>`: the inserting op's id plus the char's offset in that op's run.
- Chars form a tree; the text is its in-order walk (left children, the char, right children), siblings newest first by timestamp `(lamport, replica)`. `textInsert { shape, after, chars }` makes the run a right child of `after` (a char id or the `HEAD` root); `textInsert { shape, after, before, chars }` makes it a left child of `before` instead. Each further char of a run is the right child of the previous one, so a run stays contiguous. With right children only this is exactly RGA: concurrent inserts at the same place end up newest first.
- The author picks the side (Fugue): to insert right after `a`, the run becomes `a`'s right child if `a` has none, otherwise a left child of `a`'s successor in text order (`RgaText.placement`). Typing forward builds a chain of right children, typing backward a chain of left children, and concurrent chains under the same char stay whole: **runs typed concurrently at the same place never interleave**, in either direction (property-tested). This replaced the v1 anomaly where backward typing interleaved (protocol 2).
- `textDelete { shape, targets }` tombstones chars. Tombstones stay, so later ops can still reference them; deleting twice changes nothing.
- An op waits in the causal buffer until the shape exists and every referenced char's insert op (`after`, `before`, `targets`) is applied. A reference that is malformed, points past the end of its run, belongs to another shape's text, or is not causally older than the op makes the op (or that target) a no-op, identically on every replica. The server rejects references to chars it has never seen, so it never buffers.
- Cursors are anchored to the char before them (`textAnchor` / `textIndex`), so they stay in place across remote edits, including deletion of the anchor char.
- Snapshots (format 2) store each char with its parent and side, so a replica restored from a snapshot integrates later inserts exactly like one that has the whole history.
- `materialize()` adds `text` to a shape once it has received a text op.

## MR-11 — Arrow bindings

- `bindStart` / `bindEnd` are plain LWW props holding a shape id (or null). They are values, not causal dependencies: an op that sets one is never buffered.
- `arrowEnds(arrow, lookup)` decides where an arrow is drawn. A bound end sits on the outline of its shape (rotated rectangle, or ellipse), on the line towards the other end's anchor (the other bound shape's center, or the other stored point).
- A binding is ignored, and the end falls back to the stored `x1,y1` / `x2,y2`, when the target is unknown, deleted, the arrow itself, an arrow or a line, or when both ends bind the same shape. The author keeps the stored points current whenever a binding changes, so the fallback is where the arrow last was.
- Restoring a deleted target makes its bindings effective again. Concurrent re-binds resolve by LWW like any prop.
- UI (TZ-21): an arrow end binds to the topmost shape under the pointer. Moving a bound shape re-stores the ends of the arrows bound to it in the same transaction; moving an arrow without the shape an end is bound to unbinds that end.

## MR-12 — Frames

- `parentFrame` is a plain LWW prop holding a frame id (or null).
- `parentFrameOf(shape, lookup)` is the effective parent: only a visible shape of type `frame`, other than the shape itself. A frame's own `parentFrame` is ignored: frames do not nest in v1, which also makes cycles impossible.
- Deleting a frame leaves its children alone (they render top-level); the UI deletes them in the same transaction when the user means it. Restoring the frame regroups them.
- `frameChildren(state)` lists each frame's children in paint order.
- UI (TZ-21): frames are painted behind every other shape. A new frame adopts the top-level shapes whose center it covers; a shape joins the frame its center lands in when drawn or moved, and leaves it when moved out. Moving, nudging or deleting a frame applies to its children in the same transaction.

## MR-13 — Undo / redo

- Undo is per replica (per tab), in memory, never persisted. One local change event (one transaction) is one step; a new local action clears the redo stack; at most 200 steps are kept.
- Each local op records what it overwrote at the moment it was applied (`ChangeEvent.before`): previous LWW values, previous visibility, previous meta value, the ids of inserted chars, the runs of deleted chars with the char before each run.
- Undoing a step writes **new ops** (history is never rewritten), newest first: previous values via `setMany`, `delete` ↔ `restore`, deletion of the inserted chars, and re-insertion of deleted text as new chars after the same anchor. A property that had no value before is set to `null`, which means "unset" (the protocol accepts `null` for every known prop except `z`).
- **Own changes only**: a property, visibility flag or meta key whose last writer is another replica is skipped, and the number of skipped parts is reported so the UI can show a notice. A step with nothing left to revert is dropped and the next one is tried. Shapes created by the step are just deleted (their props are not reverted one by one).
- Re-inserted chars get new ids; the undo manager remembers old → new so older steps still find them.
- Redo is the undo of the undo, with the same rules.

## MR-14 — Tombstone GC and purged ids

- A deleted shape may be **purged** (removed with its props and text) when the op that deleted it is covered by the _stable_ version vector — the pointwise minimum of what every live replica acknowledged, capped by what the server holds — and was received more than `GC_TOMBSTONE_TTL_DAYS` (default 7) ago. A replica is live if it was seen within `GC_REPLICA_TTL_DAYS` (default 30). `Doc.purgeCandidates(stable)` lists them; the visibility register stores the deleting op's counter for this.
- Purged ids are remembered (`Doc.isPurged`, snapshot `purged`). Every later op on a purged shape — create included — is applied as a **counted no-op**: it advances the version vector (per-replica contiguity) and has no effect, and ops buffered waiting for that shape's create are released.
- Every replica ends up with the same purged set: the server broadcasts `purge { shapes }`; a replica that may have missed it (unknown, or not seen since the last GC) gets a snapshot in `welcome`. A client applies the list as is, even if a late restore of its own made a shape visible again (that restore is lost everywhere alike). Undo skips purged shapes.
- References to a purged shape (bindings, `parentFrame`) behave as references to a deleted one (MR-11, MR-12).
- Char tombstones inside live texts are **not** purged in v1: they are nodes of the text tree that later inserts hang from (MR-10) and undo re-inserts after them, so removing them could make replicas diverge. Text size is bounded by the per-op and per-board limits instead.
- A replica unseen for longer than the replica TTL, coming back after a GC, gets `TOO_FAR_BEHIND` (final): the app offers its unsent ops as a JSON download, deletes its offline copy and reloads under a new replica id.
- Compaction: after GC, persisted ops covered by the latest snapshot and older than the tombstone TTL are deleted, as are all but the latest snapshot.
