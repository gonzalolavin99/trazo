# trazo — Build Plan

> Single source of truth for building `trazo`, a real-time collaborative whiteboard with its own CRDT engine. Every backlog task (§13) references a section of this file.
> Status: **planning**. Nothing is implemented yet.

---

## 1. Vision

`trazo` ("stroke") is a collaborative whiteboard: several people draw shapes, arrows, sticky notes, freehand strokes and text on the same board in real time, **keep working offline**, and everything **merges without conflicts** when they reconnect.

The core is a **hand-written CRDT engine** (no Yjs, no Automerge) — that is the point of the project. The engine is a pure TypeScript package with exhaustive property/fuzz tests; the server and the web app are thin layers on top of it.

### Why it matters

- Real-time sync and offline-first are what senior full-stack interviews probe and what most portfolios fake with a library.
- Convergence is **objectively verifiable**: random operations, random network chaos, every replica must end in the same state.

### Non-goals (v1)

- Not a Figma/Miro clone: no components, no plugins, no comments, no video.
- No end-to-end encryption (documented as a later idea).
- No AI features.
- No third-party CRDT library for the core.

---

## 2. Concepts

| Term | Meaning |
|---|---|
| **Replica** | One copy of a board's state: each browser tab and the server. Identified by a random `replicaId`. |
| **Operation (op)** | Immutable change produced by a replica: `{ id: {replica, counter}, lamport, kind, … }`. |
| **Lamport clock** | Integer incremented on each local op and set to `max(local, received) + 1` on receive; total order = `(lamport, replicaId)`. |
| **Version vector (VV)** | `{ replicaId: highest counter seen }` — what a replica already has. Used for sync. |
| **LWW register** | Last-writer-wins value: the write with the greatest `(lamport, replicaId)` wins. |
| **Tombstone** | Marker that an element was deleted (kept so late ops can be resolved). |
| **Causal readiness** | An op that depends on another (e.g. text insert after char X) is buffered until its dependency arrives. |
| **Snapshot** | Materialized state + VV at a point in time. |

---

## 3. Document model

```
Board
 ├─ meta: LWW map (title, background, grid)
 └─ shapes: Map<ShapeId, Shape>
Shape
 ├─ id: ShapeId (= creating op id, globally unique)
 ├─ type: 'rect' | 'ellipse' | 'line' | 'arrow' | 'path' | 'text' | 'sticky' | 'frame'
 ├─ props: per-property LWW registers
 │    x, y, w, h, rotation, stroke, fill, strokeWidth, opacity, fontSize, parentFrame, …
 ├─ z: LWW register holding a fractional index string (§5.3)
 ├─ text?: RGA sequence (§5.4)       // text, sticky, and labels of shapes/arrows
 ├─ points?: immutable after commit   // freehand path; created in one op (or append ops by the author only)
 ├─ binding?: { start?: ShapeId; end?: ShapeId }   // arrows attached to shapes (LWW)
 └─ deleted: tombstone state (§5.2)
```

Design rule: **every field has exactly one documented merge rule**. Rules live in `docs/MERGE_RULES.md`, which the tests reference.

---

## 4. Operations

```ts
type OpId = { r: ReplicaId; c: number };         // replica + per-replica counter (1, 2, 3…)
interface OpBase { id: OpId; lamport: number; board: BoardId }

type Op =
  | OpBase & { kind: 'create'; shape: ShapeId; type: ShapeType; props: Record<string, Json>; z: string; points?: Point[] }
  | OpBase & { kind: 'set'; shape: ShapeId; key: PropKey; value: Json }          // LWW
  | OpBase & { kind: 'setMany'; shape: ShapeId; values: Record<PropKey, Json> } // one op, many LWW keys (move/resize)
  | OpBase & { kind: 'delete'; shape: ShapeId }
  | OpBase & { kind: 'restore'; shape: ShapeId }                                // used by undo
  | OpBase & { kind: 'textInsert'; shape: ShapeId; after: OpId | 'HEAD'; chars: string }   // RGA
  | OpBase & { kind: 'textDelete'; shape: ShapeId; targets: OpId[] }                         // char ids
  | OpBase & { kind: 'metaSet'; key: string; value: Json };
```

Properties of `apply(op)`:
- **Idempotent**: applying the same op twice has no extra effect (dedupe by `OpId` via VV + set of seen ids above the VV).
- **Commutative** for concurrent ops (the whole point; verified by fuzz tests).
- Ops referencing an unknown shape or unknown text position are **buffered** (causal readiness), not dropped.

Wire format: JSON in v1, with a compact encoding (arrays instead of objects, varints) as a later optimization measured by benchmarks.

---

## 5. Merge rules (engine core — `packages/crdt`)

### 5.1 LWW properties

Each `(shape, key)` stores `{ value, ts: (lamport, replicaId) }`. Incoming write wins iff its `ts` is greater. `setMany` compares per key.

### 5.2 Create / delete / restore

- `create` before or after any `set` for that shape: sets buffered until the create arrives.
- `delete` is a tombstone with its `ts`. **Rule:** a shape is visible iff `latest(create|restore).ts > delete.ts` — i.e. delete and restore are themselves an LWW register on a `visible` flag, where `create` counts as `visible = true`.
- Property `set`s on a deleted shape are still merged (so that a later restore shows the latest values).
- Document the "edit vs concurrent delete" outcome: delete wins if its timestamp is greater; the UI shows a toast "X deleted a shape you were editing".

### 5.3 Z-order (fractional indexing)

- Each shape has `z: string` from a fractional indexing scheme (base-62 keys; `between(a, b)` generates a key strictly between). Add a random jitter suffix to avoid two replicas generating the same key concurrently.
- Bring forward/backward = `set z` (LWW). Rendering sorts by `(z, shapeId)` so equal keys still have a deterministic order.
- Tests: `between` is strictly between for random pairs; key length growth stays bounded in a "repeatedly insert at front" stress test (rebalance strategy documented if needed).

### 5.4 Text (RGA sequence CRDT)

- Each character has the id of the op that inserted it (`OpId` + offset within `chars`).
- Insert `after` a char id (or `HEAD`). Concurrent inserts after the same char are ordered by descending `(lamport, replicaId)` — standard RGA.
- Delete marks chars as tombstones.
- Known anomaly: RGA can interleave concurrent multi-character inserts at the same position. Accept for v1, **document it**, and add a test that demonstrates it. Stretch goal (later idea): switch to a Fugue-style algorithm that avoids interleaving.
- Local editing API converts `(index, text)` from the textarea into ops and back, with cursor position preserved across remote edits (map index → char id → index).

### 5.5 Arrows and bindings

- `binding.start/end` are LWW props pointing to shape ids. Rendering computes the arrow endpoints from the bound shapes' current geometry.
- If a bound shape is deleted, the arrow falls back to its last stored absolute endpoints (`x1,y1,x2,y2` are always kept updated by the author when binding changes).

### 5.6 Frames (grouping)

- `parentFrame` is an LWW prop. **Cycle prevention**: frames cannot be nested in v1 (a frame's `parentFrame` is ignored on render). Document it.

### 5.7 Materialization

`materialize(doc) → BoardState` (plain object, deterministic key order) used for rendering and for equality checks in tests. Must be fast enough to recompute incrementally: engine exposes `onChange(patch)` events with changed shape ids so the UI updates only those.

---

## 6. Sync protocol (`packages/protocol`)

WebSocket, one connection per board per tab, JSON messages:

| Message | Direction | Purpose |
|---|---|---|
| `hello { board, replicaId, vv, token, name, color }` | C→S | Join; server validates the board token |
| `welcome { vv, snapshot? }` | S→C | If the client is far behind or new: snapshot + VV; else just VV |
| `ops { ops[] }` | both | Ops the other side is missing (computed from VVs), then live ops |
| `ack { vv }` | C→S | Client confirms what it has (used for GC, §7.3) |
| `presence { cursor, selection, viewport, typing }` | both | Ephemeral; throttled to ~20 Hz; not persisted |
| `error { code, message }` | S→C | `BAD_TOKEN`, `BOARD_NOT_FOUND`, `TOO_FAR_BEHIND`, `RATE_LIMIT` |

Rules:
- On connect, both sides exchange VVs and send exactly the missing ops (no full replay).
- Live ops are broadcast by the server to other connections on the board after persisting them.
- Client reconnects with exponential backoff + jitter; on reconnect it sends its unsent local ops (from the offline queue) and receives what it missed.
- Server validates ops: shape types/props schema (Zod), size limits (e.g. path ≤ 10 000 points, text op ≤ 10 000 chars, message ≤ 1 MB), op id counter must be > what the server has for that replica (reject replays with a different payload).
- Ops are **never transformed** by the server — it is a replica + relay + store.

---

## 7. Server (`apps/server`)

### 7.1 Stack

Node + TypeScript, `ws` (or `uWebSockets.js` later if benchmarks say so), Fastify for HTTP (boards API, health), Kysely + PostgreSQL.

### 7.2 Storage

```
boards(id, title, edit_token_hash, view_token_hash, created_at)
ops(board_id, replica, counter, lamport, kind, payload jsonb, received_at,
    PRIMARY KEY (board_id, replica, counter))
snapshots(board_id, version, vv jsonb, state bytea, created_at)
replicas(board_id, replica, last_ack_vv jsonb, last_seen_at)
```

- In memory: one loaded `Doc` per active board (LRU-evicted after inactivity).
- Snapshot every N ops (default 1 000) or M minutes; load = latest snapshot + ops after its VV.

### 7.3 Compaction and tombstone GC

- Ops fully covered by the latest snapshot and older than X days can be deleted from `ops`.
- A tombstone (deleted shape, deleted chars) can be purged only when **every replica that has ever acked** has seen the delete (its `last_ack_vv` covers the op) **or** that replica is considered dead (not seen for `REPLICA_TTL`, default 30 days). Dead replicas that come back get `TOO_FAR_BEHIND` → full resync from snapshot, discarding their unsent ops only after showing the user a recovery export (download JSON of their local ops).
- GC is the hardest correctness area: dedicated tests (§11).

### 7.4 Access

- Boards are created via HTTP; the response includes an **edit link** and a **view link** (random 128-bit tokens, stored hashed).
- View-only connections can't send ops (server rejects).
- No accounts in v1; display name + colour stored client-side.

---

## 8. Web client (`apps/web`)

### 8.1 Stack

React + Vite + TypeScript. Rendering in **SVG** for v1 (simple hit-testing, accessibility, export), with viewport culling. A canvas renderer is a later optimization if the benchmark (§11) fails.

State: the CRDT `Doc` lives outside React; a small store subscribes to `onChange(patch)` and re-renders only changed shapes (`useSyncExternalStore`).

### 8.2 Offline-first

- IndexedDB (via `idb` or hand-written wrapper): per board, store the latest local snapshot + VV and the **outbox** of local ops not yet acked by the server.
- App loads from IndexedDB first (instant), then syncs.
- Connection indicator: `online` / `syncing (N pending)` / `offline`.
- Optional: Service Worker to load the app shell offline (later).

### 8.3 Tools and interactions

Select (click, shift-click, marquee), move, resize (8 handles, shift = keep ratio), rotate, rectangle, ellipse, line, arrow (snap/bind to shapes), freehand pen (point simplification with Ramer–Douglas–Peucker before commit), text, sticky note (text + colour), frame, pan (space/drag, two-finger), zoom (wheel/pinch, zoom-to-fit), duplicate, copy/paste (between boards via clipboard JSON), delete, bring forward/back, style panel (stroke, fill, width, opacity, font size), keyboard shortcuts, export **PNG/SVG** of the board or selection.

**Interaction ops policy:** while dragging, apply local ops optimistically but send at most every 50 ms (coalesce `setMany`); on pointer up send the final position. Never flood the network with one op per pointer move.

### 8.4 Presence

Remote cursors with names/colours, remote selections outlined, "X is typing" in a text shape. Presence is dropped after 30 s without updates.

### 8.5 Undo / redo (per user)

- Each local user action records **inverse ops** computed at the moment of the action (previous LWW values, `delete` ↔ `restore`, text inserts ↔ deletes of those char ids, text deletes ↔ re-insert as new chars at the same anchor).
- Undo emits new ops (new ids/timestamps) — history is never rewritten.
- Policy for conflicts: undo only touches **your own** changes; if a property you changed was later changed by someone else, undo skips that property (and shows a subtle notice). Documented in MERGE_RULES.md and tested.
- Redo stack cleared on new local action.

---

## 9. Packages layout

```
trazo/
├─ packages/
│  ├─ crdt/          # pure engine: clocks, VV, LWW, tombstones, fractional index, RGA, Doc, materialize
│  ├─ protocol/      # message schemas (Zod), limits, encoding
│  └─ sim/           # network simulator for tests: N replicas, delay, reorder, duplicate, partition
├─ apps/
│  ├─ server/
│  └─ web/
├─ bench/            # engine and server benchmarks
├─ e2e/              # Playwright multi-context tests
└─ docs/ PLAN.md, MERGE_RULES.md, PROTOCOL.md, adr/
```

---

## 10. Security and limits

- Tokens hashed; constant-time compare.
- Per-connection rate limit (ops/s and bytes/s) → `RATE_LIMIT` error and throttled connection.
- All text rendered as text nodes (never `innerHTML`); SVG export escapes content.
- Max shapes per board (setting, e.g. 20 000) with a clear error.

---

## 11. Testing and quality bar

| Area | Tests |
|---|---|
| Unit | Lamport/VV, LWW compare, fractional index `between`, RGA insert/delete, materialize determinism. |
| **Convergence fuzz** | `packages/sim`: 2–8 replicas, 1 000–10 000 random ops (all kinds, incl. text and undo), network with random delay, reordering, duplication and partitions that heal; at the end deliver everything → `materialize` deep-equals on all replicas. fast-check with shrinking so a failure gives a minimal op sequence. Runs ≥ 200 seeds in CI, more in a nightly job. |
| Intention tests | Concrete scenarios from MERGE_RULES.md (edit vs delete, concurrent move, concurrent text at same spot, undo after remote change) with expected outcomes. |
| Idempotency | Every op applied twice / in all permutations for small sets (exhaustive for ≤ 5 ops). |
| GC | Tombstones never purged while a live replica hasn't acked; returning dead replica gets `TOO_FAR_BEHIND`; post-GC convergence still holds. |
| Server | WebSocket integration tests with real Postgres: join/sync/broadcast/persistence/restart (state survives server restart), view-only rejection, validation and limits. |
| Client | Offline outbox persistence (fake IndexedDB), reconnection backoff with fake timers, undo stack. |
| **E2E** | Playwright with 2 browser contexts on one board: draw in A → appears in B; both go offline (`context.setOffline(true)`), both edit the same shape and add text, reconnect → identical DOM state on both; undo in A doesn't undo B's work; reload → state persisted. |
| Benchmarks | Apply 100 000 ops; materialize 10 000 shapes; sync of a 50 000-op board from scratch; render 2 000 shapes at ≥ 30 fps while panning (measured in Playwright with `performance` marks). Targets recorded in README; regressions > 20 % fail the bench job. |

Definition of done v1: all suites green in CI, MERGE_RULES.md and PROTOCOL.md complete, demo GIF in README.

---

## 12. Milestones

| # | Milestone |
|---|---|
| M0 | Scaffold, CI |
| M1 | Engine: clocks, LWW shapes, create/delete/restore, z-order, materialize, simulator + fuzz |
| M2 | Engine: RGA text, bindings, frames, undo inverses |
| M3 | Server: WS protocol, persistence, snapshots, broadcast |
| M4 | Web: canvas basics (shapes, select/move/resize, pan/zoom) wired to engine + server |
| M5 | Offline outbox, reconnection, presence |
| M6 | Text editing, sticky notes, arrows with bindings, frames, export |
| M7 | GC/compaction, limits, benchmarks, E2E, docs |

---

## 13. Backlog (ready for the agent factory)

One task = one PR titled `TZ-xx: …`, tests included, CI green, dependencies merged first.

| ID | Task | Depends | Acceptance criteria |
|---|---|---|---|
| TZ-01 | Monorepo scaffold (TS strict, lint, vitest, fast-check), CI with Postgres | — | Scripts pass |
| TZ-02 | `crdt`: OpId, Lamport clock, version vector (merge, covers, diff) | TZ-01 | Unit + property tests |
| TZ-03 | `crdt`: LWW registers + shape create/set/setMany + causal buffering | TZ-02 | Unit tests |
| TZ-04 | `crdt`: delete/restore visibility register + MERGE_RULES.md v1 | TZ-03 | Intention tests |
| TZ-05 | `crdt`: fractional indexing with jitter | TZ-01 | Property + stress tests |
| TZ-06 | `crdt`: Doc API (`applyLocal`, `applyRemote`, `opsSince(vv)`, `onChange`), materialize | TZ-04, TZ-05 | Determinism tests |
| TZ-07 | `sim`: network simulator + convergence fuzz harness (shapes only) | TZ-06 | ≥ 200 seeds green; shrinking works (demo with an injected bug) |
| TZ-08 | `crdt`: RGA text (insert/delete, index↔id mapping, cursor preservation) | TZ-06 | Unit + fuzz with text |
| TZ-09 | `crdt`: bindings + frames rules | TZ-06 | Intention tests |
| TZ-10 | `crdt`: undo/redo inverse computation + policy | TZ-08 | Intention + fuzz with undo |
| TZ-11 | `protocol`: messages, Zod schemas, limits, PROTOCOL.md | TZ-06 | Schema tests |
| TZ-12 | Server: boards HTTP API, tokens, schema + migrations | TZ-01 | Integration tests |
| TZ-13 | Server: WS join/sync/broadcast/persist, in-memory board cache | TZ-11, TZ-12 | WS integration tests incl. restart |
| TZ-14 | Server: snapshots + load from snapshot + ops | TZ-13 | Equivalence test (snapshot load = full replay) |
| TZ-15 | Web scaffold: board route, SVG renderer bound to engine via store | TZ-06 | Renders seeded doc |
| TZ-16 | Web: select/move/resize/rotate, rect/ellipse/line, pan/zoom, delete | TZ-15 | Component tests |
| TZ-17 | Web: WS client, sync on connect, live ops with coalescing | TZ-13, TZ-16 | Two-tab manual check + integration test |
| TZ-18 | Web: IndexedDB snapshot + outbox, reconnection with backoff, status indicator | TZ-17 | Offline unit tests |
| TZ-19 | Presence (cursors, selections, typing) | TZ-17 | — |
| TZ-20 | Text tool + sticky notes using RGA | TZ-08, TZ-17 | Concurrent typing test |
| TZ-21 | Arrows with bindings, freehand pen with RDP simplification, frames | TZ-09, TZ-16 | — |
| TZ-22 | Undo/redo UI + shortcuts | TZ-10, TZ-17 | — |
| TZ-23 | Style panel, z-order commands, duplicate, copy/paste, export PNG/SVG | TZ-16 | Export snapshot tests |
| TZ-24 | Tombstone GC + compaction + `TOO_FAR_BEHIND` recovery flow | TZ-14, TZ-18 | GC tests (§11) |
| TZ-25 | Limits + rate limiting + view-only enforcement | TZ-13 | Tests |
| TZ-26 | Playwright E2E (two contexts, offline, undo isolation, reload) | TZ-18, TZ-20, TZ-22 | Green in CI |
| TZ-27 | Benchmarks + targets in README + bench CI job | TZ-24 | Numbers recorded |
| TZ-28 | README demo GIF, docs final pass | TZ-26 | — |

### Later ideas

- Fugue-style text algorithm (no interleaving) behind the same API.
- Binary encoding for ops and snapshots.
- Canvas/WebGL renderer for huge boards.
- End-to-end encrypted boards (server stores opaque ops; requires client-side snapshots).
- Accounts and board permissions.

---

## 14. Risks

| Risk | Mitigation |
|---|---|
| Subtle convergence bugs | Simulator + fuzz with shrinking from day one (TZ-07) before any UI work. |
| GC deleting needed tombstones | Conservative rule (all acked or replica dead) + tests; GC can be disabled by config. |
| Op flood while dragging | Coalescing at 50 ms; server rate limits. |
| Unbounded growth of fractional keys | Stress test + documented rebalance. |
| Undo semantics confusing users | Clear policy (own changes only), notices, intention tests. |
