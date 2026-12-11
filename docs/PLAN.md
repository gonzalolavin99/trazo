# trazo — Build Plan

> Single source of truth for building `trazo`, a real-time collaborative whiteboard with its own CRDT engine. Every backlog task (§13) references a section of this file.
> Status: **done and deployed** — TZ-01…38 are done; production runs on Vercel (web), Render (sync server, ohio) and Supabase (Postgres, us-east-2) since 2026-12-11 (docs/RUNBOOK.md, docs/HANDOFF.md). The first release tag is the owner's call (CONTRIBUTING § Releases). Revision history in §0.

---

## 0. Revision history

| Rev | Date    | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2026-11 | Initial plan.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2   | 2026-12 | Review as a full software team (product, architecture, backend, frontend, UX, QA, DevOps/SRE, security, docs). Fixes to the engine model (per-replica contiguity, char ids, transactions, persistent replica ids, Lamport bounds, snapshot = CRDT state, GC vs. buffered ops), protocol versioning, links with the token in the URL fragment, delivery & operations (§15), team/roles (§16), engineering conventions (§17), a walking-skeleton milestone and new backlog tasks (TZ-29…TZ-38). |

Rev 2 changes are marked with **(r2)** where they change a rule from rev 1.

---

## 1. Vision

`trazo` ("stroke") is a collaborative whiteboard: several people draw shapes, arrows, sticky notes, freehand strokes and text on the same board in real time, **keep working offline**, and everything **merges without conflicts** when they reconnect.

The core is a **hand-written CRDT engine** (no Yjs, no Automerge) — that is the point of the project. The engine is a pure TypeScript package with exhaustive property/fuzz tests; the server and the web app are thin layers on top of it.

### Why it matters

- Real-time sync and offline-first are what senior full-stack interviews probe and what most portfolios fake with a library.
- Convergence is **objectively verifiable**: random operations, random network chaos, every replica must end in the same state.

### Users and success metrics (r2)

| Persona                              | Need                                    | v1 success signal                                                                                              |
| ------------------------------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Reviewer / interviewer** (primary) | Judge engineering depth in < 10 min     | README explains the engine in one screen; live demo link works; CI badge green; fuzz + E2E visible in CI logs. |
| **Small team** (2–8 people)          | Sketch together, sometimes on bad Wi-Fi | Ops visible to others in < 150 ms p95 on the same region; no lost work after offline edits.                    |
| **Solo user**                        | Quick diagram, export it                | Board ready < 1 s after first load (cached); PNG/SVG export.                                                   |

Measurable v1 targets (checked in §11 and §15): sync latency p95 < 150 ms (same region), web app initial JS < 200 kB gzip, 2 000 shapes panned at ≥ 30 fps, zero divergences in ≥ 200 fuzz seeds per CI run.

### Non-goals (v1)

- Not a Figma/Miro clone: no components, no plugins, no comments, no video.
- No end-to-end encryption (documented as a later idea).
- No AI features.
- No third-party CRDT library for the core.
- No accounts (links are the capability, §7.4).

---

## 2. Concepts

| Term                    | Meaning                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Replica**             | One copy of a board's state: each browser tab and the server. Identified by a `replicaId` (r2: persisted and reused, §8.2).           |
| **Operation (op)**      | Immutable change produced by a replica: `{ id: {r, c}, lamport, kind, … }`.                                                           |
| **Lamport clock**       | Integer incremented on each local op and set to `max(local, received) + 1` on receive; total order = `(lamport, replicaId)`.          |
| **Version vector (VV)** | `{ replicaId: highest counter seen }` — what a replica already has. Used for sync and dedupe.                                         |
| **LWW register**        | Last-writer-wins value: the write with the greatest `(lamport, replicaId)` wins.                                                      |
| **Tombstone**           | Marker that an element was deleted (kept so late ops can be resolved).                                                                |
| **Causal readiness**    | An op that depends on another (e.g. text insert after char X) is buffered until its dependency arrives.                               |
| **Transaction (r2)**    | Group of ops produced by one user action (e.g. moving 5 selected shapes). Shares a `tx` id; one undo step.                            |
| **Snapshot**            | Serialized **CRDT state** (registers with timestamps, tombstones, RGA nodes) + VV at a point in time. Not the materialized view (r2). |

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
 ├─ points?: immutable, set by `create` // freehand path (r2: no append ops, see below)
 ├─ binding?: { start?: ShapeId; end?: ShapeId }   // arrows attached to shapes (LWW)
 └─ visible: LWW register driven by create/delete/restore (§5.2)
```

Design rules:

- **Every field has exactly one documented merge rule.** Rules live in `docs/MERGE_RULES.md`, which the tests reference by rule id (`MR-xx`).
- **(r2) Freehand points** are stored normalized to the shape's box (`0..1`), so move/resize/rotate are plain LWW `setMany` on `x, y, w, h, rotation` and never touch the points. The stroke in progress is shared through **presence** (ephemeral) and committed as a single `create` op on pointer-up. This removes the "append ops by the author only" special case from rev 1.
- **(r2) Property schema** per shape type lives in `packages/protocol` (Zod) and is the same object used by the server validator and by the web style panel. Unknown keys are kept and merged (forward compatibility) but not rendered.

---

## 4. Operations

```ts
type ReplicaId = string; // 16 random bytes, base64url (22 chars)
type OpId = { r: ReplicaId; c: number }; // replica + per-replica counter (1, 2, 3…)
type CharId = { r: ReplicaId; c: number; o: number }; // (r2) op id + offset inside a textInsert's chars
interface OpBase {
  id: OpId;
  lamport: number;
  tx?: string;
}

type Op =
  | (OpBase & {
      kind: 'create'; // (r2) no `shape` field: the shape id is opIdKey(id)
      type: ShapeType;
      props: Record<string, Json>;
      z: string;
      points?: Point[];
    })
  | (OpBase & { kind: 'set'; shape: ShapeId; key: PropKey; value: Json }) // LWW
  | (OpBase & { kind: 'setMany'; shape: ShapeId; values: Record<PropKey, Json> }) // one op, many LWW keys (move/resize)
  | (OpBase & { kind: 'delete'; shape: ShapeId })
  | (OpBase & { kind: 'restore'; shape: ShapeId }) // used by undo
  | (OpBase & { kind: 'textInsert'; shape: ShapeId; after: CharId | 'HEAD'; chars: string }) // RGA
  | (OpBase & { kind: 'textDelete'; shape: ShapeId; targets: CharId[] }) // char ids
  | (OpBase & { kind: 'metaSet'; key: string; value: Json });
```

(r2) The board id is **not** part of each op: it is implied by the connection/storage key and stays out of every payload (saves bytes, prevents cross-board injection by construction).

Properties of `apply(op)`:

- **(r2) Per-replica contiguity.** A replica's ops are applied in counter order: op `(r, c)` is applied only when `vv[r] === c - 1`; if `c ≤ vv[r]` it is a duplicate and ignored; if `c > vv[r] + 1` it is buffered. This makes **the VV alone sufficient for dedupe** (no "set of seen ids above the VV") and gives causal order within a replica for free. Senders always send a replica's ops in counter order.
- **Idempotent**: applying the same op twice has no extra effect (by the rule above).
- **Commutative** for concurrent ops (the whole point; verified by fuzz tests).
- Ops referencing an unknown shape or unknown char id are **buffered** (causal readiness), not dropped. The buffer is bounded (§10); overflow raises `RESYNC_REQUIRED` locally.
- **(r2) Lamport bounds.** `lamport` must be a positive safe integer and, on the server, `≤ serverLamport + MAX_LAMPORT_SKEW` (default 10⁶). Prevents a malicious client from sending `2^53` and permanently winning every LWW register.
- **(r2) Unicode.** `chars` is split by **Unicode code point** (not UTF-16 unit), so a `CharId` never points inside a surrogate pair. Grapheme-cluster-aware cursor movement is a UI concern.

Wire format: JSON in v1, with a compact encoding (arrays instead of objects, varints) as a later optimization measured by benchmarks.

---

## 5. Merge rules (engine core — `packages/crdt`)

### 5.1 LWW properties

Each `(shape, key)` stores `{ value, ts: (lamport, replicaId) }`. Incoming write wins iff its `ts` is greater (replica ids compared as strings, code unit order). `setMany` compares per key.

### 5.2 Create / delete / restore

- `create` before or after any `set` for that shape: sets buffered until the create arrives.
- `delete` is a tombstone with its `ts`. **Rule:** a shape is visible iff `latest(create|restore).ts > delete.ts` — i.e. delete and restore are themselves an LWW register on a `visible` flag, where `create` counts as `visible = true`.
- Property `set`s on a deleted shape are still merged (so that a later restore shows the latest values).
- Document the "edit vs concurrent delete" outcome: delete wins if its timestamp is greater; the UI shows a toast "X deleted a shape you were editing".
- (r2) A `create` for an id that already exists is a duplicate only if it is the same op id (by construction ShapeId = op id, so two different creates can never collide).

### 5.3 Z-order (fractional indexing)

- Each shape has `z: string` from a fractional indexing scheme (base-62 keys; `between(a, b)` generates a key strictly between). Add a random jitter suffix to avoid two replicas generating the same key concurrently. (r2) The RNG is **injected** (seeded in tests), like every source of nondeterminism in the engine.
- Bring forward/backward = `set z` (LWW). Rendering sorts by `(z, shapeId)` so equal keys still have a deterministic order.
- Tests: `between` is strictly between for random pairs; key length growth stays bounded in a "repeatedly insert at front" stress test (rebalance strategy documented if needed).

### 5.4 Text (RGA sequence CRDT)

- Each character is identified by a `CharId` = the inserting op's id + code-point offset within `chars`.
- Insert `after` a char id (or `HEAD`). Concurrent inserts after the same char are ordered by descending `(lamport, replicaId)` — standard RGA. Characters of one `textInsert` are a contiguous run (they share the op's timestamp), which also keeps the RGA tree small.
- Delete marks chars as tombstones.
- Known anomaly: RGA can interleave concurrent multi-character inserts at the same position. ~~Accept for v1~~ Fixed before the first deploy: Fugue-style left children (MR-10), so concurrent runs never interleave.
- Local editing API converts `(index, text)` from the textarea into ops and back, with cursor position preserved across remote edits (map index → char id → index).
- (r2) Internal representation: a linked list of runs with an index (e.g. skip list / B-tree keyed by visible length) so index↔id lookups are `O(log n)`; start with the simple version and switch only if the benchmark in §11 demands it.

### 5.5 Arrows and bindings

- `binding.start/end` are LWW props pointing to shape ids. Rendering computes the arrow endpoints from the bound shapes' current geometry.
- If a bound shape is deleted, the arrow falls back to its last stored absolute endpoints (`x1,y1,x2,y2` are always kept updated by the author when binding changes).
- (r2) A binding to a shape id that never arrives is **not** buffered (binding is a plain value, not a causal dependency); the renderer treats unknown ids like deleted ones.

### 5.6 Frames (grouping)

- `parentFrame` is an LWW prop. **Cycle prevention**: frames cannot be nested in v1 (a frame's `parentFrame` is ignored on render). Document it.

### 5.7 Materialization

`materialize(doc) → BoardState` (plain object, deterministic key order) used for rendering and for equality checks in tests. Must be fast enough to recompute incrementally: engine exposes `onChange(patch)` events with changed shape ids so the UI updates only those.

### 5.8 Engine API (r2)

```ts
const doc = createDoc({ replicaId, clock?: LamportSeed, random: () => number });
doc.transact(() => { doc.create(...); doc.set(...) });   // groups ops (tx id, one undo step, one network batch)
doc.applyRemote(ops): ApplyResult                         // {applied, buffered, duplicates}
doc.opsSince(vv): Op[]                                    // in per-replica counter order
doc.vv(): VersionVector
doc.snapshot(): DocSnapshot; Doc.fromSnapshot(snapshot, opts)   // plain JSON object; encoding is the caller's job
doc.materialize(): BoardState; doc.onChange(cb): Unsubscribe
```

---

## 6. Sync protocol (`packages/protocol`)

WebSocket, one connection per board per tab, JSON messages. (r2) Every message carries the protocol version in the `hello`; the server answers `error UPGRADE_REQUIRED` when the client is older than the minimum supported version, so offline clients running an old bundle never corrupt a board.

| Message                                                         | Direction | Purpose                                                                                                                  |
| --------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------ |
| `hello { protocol, board, replicaId, vv, token, name, color }`  | C→S       | Join; server validates the board token and protocol version                                                              |
| `welcome { vv, snapshot?, role: 'edit' \| 'view', serverTime }` | S→C       | If the client is far behind or new: snapshot + VV; else just VV                                                          |
| `ops { ops[] }`                                                 | both      | Ops the other side is missing (computed from VVs), then live ops                                                         |
| `ack { vv }`                                                    | both      | (r2) S→C confirms what was **persisted** so the client can trim its outbox; C→S confirms what it has (used for GC, §7.3) |
| `presence { cursor, selection, viewport, typing, draft? }`      | both      | Ephemeral; throttled to ~20 Hz; not persisted. (r2) `draft` = in-progress freehand stroke / shape preview                |
| `ping` / `pong`                                                 | both      | (r2) Heartbeat every 25 s; dead connections closed after 2 missed pongs (proxies drop idle WS)                           |
| `error { code, message, retryable }`                            | S→C       | `BAD_TOKEN`, `BOARD_NOT_FOUND`, `TOO_FAR_BEHIND`, `RATE_LIMIT`, `INVALID_OP`, `UPGRADE_REQUIRED`, `READ_ONLY`            |

Rules:

- On connect, both sides exchange VVs and send exactly the missing ops (no full replay).
- Live ops are broadcast by the server to other connections on the board **after persisting them** (one transaction per incoming `ops` message), then the sender gets `ack`.
- Client reconnects with exponential backoff + full jitter (base 500 ms, cap 30 s); on reconnect it sends its unsent local ops (from the outbox) and receives what it missed.
- Server validates ops: shape types/props schema (Zod), size limits (e.g. path ≤ 10 000 points, text op ≤ 10 000 chars, message ≤ 1 MB), Lamport bounds (§4), **(r2) `op.id.r` must equal the connection's `replicaId`** (a client can only author its own ops), and per-replica contiguity: an op whose counter is already stored is accepted only if its payload is byte-identical (retransmit), otherwise rejected as `INVALID_OP`.
- Ops are **never transformed** by the server — it is a replica + relay + store.
- (r2) The token is sent in `hello`, never in the WS URL (keeps it out of proxy/access logs).

---

## 7. Server (`apps/server`)

### 7.1 Stack

Node 22 LTS + TypeScript, `ws` (or `uWebSockets.js` later if benchmarks say so), Fastify for HTTP (boards API, health), Kysely + PostgreSQL, `pino` logs. (r2) Config validated at boot with Zod (`env.ts`); the process refuses to start on invalid config.

### 7.2 Storage

```
boards(id, title, edit_token_hash, view_token_hash, created_at, last_activity_at)
ops(board_id, replica, counter, lamport, kind, payload jsonb, received_at,
    PRIMARY KEY (board_id, replica, counter))
snapshots(board_id, version, vv jsonb, state bytea, created_at)
replicas(board_id, replica, last_ack_vv jsonb, last_seen_at)
```

- In memory: one loaded `Doc` per active board (LRU-evicted after inactivity).
- Snapshot every N ops (default 1 000) or M minutes; load = latest snapshot + ops after its VV.
- (r2) Migrations are plain SQL files run by Kysely's migrator, forward-only, checked in CI against an empty DB **and** against the previous release's schema.
- (r2) Snapshots carry a `format` version; the loader supports the current and previous format.

### 7.3 Compaction and tombstone GC

- Ops fully covered by the latest snapshot and older than X days can be deleted from `ops`.
- A tombstone (deleted shape, deleted chars) can be purged only when **every replica that has ever acked** has seen the delete (its `last_ack_vv` covers the op) **or** that replica is considered dead (not seen for `REPLICA_TTL`, default 30 days). Dead replicas that come back get `TOO_FAR_BEHIND` → full resync from snapshot, discarding their unsent ops only after showing the user a recovery export (download JSON of their local ops).
- (r2) After a shape tombstone is purged, the doc keeps the shape id in a compact **purged-id set** (or a "purged below VV" watermark) so late ops for that shape are dropped instead of being buffered forever.
- GC is the hardest correctness area: dedicated tests (§11).

### 7.4 Access

- Boards are created via HTTP; the response includes an **edit link** and a **view link** (random 128-bit tokens, stored hashed with SHA-256; constant-time compare).
- (r2) Links put the token in the **URL fragment** (`/b/<boardId>#edit=<token>`), which browsers never send to servers or in `Referer`. The client reads it, stores it in IndexedDB and removes it from the address bar.
- View-only connections can't send ops (server rejects with `READ_ONLY`).
- No accounts in v1; display name + colour stored client-side.
- (r2) The edit token can **rotate** the view/edit links (invalidates old ones) and **delete** the board.

### 7.5 Scaling (r2)

v1 runs **one server instance** (all connections for a board must share the in-memory `Doc`). This is an explicit ADR (`docs/adr/0004-single-instance-v1.md`). Path to horizontal scaling, documented but not built: board-affinity routing (consistent hash on board id at the proxy) + Postgres `LISTEN/NOTIFY` for cross-instance fan-out.

---

## 8. Web client (`apps/web`)

### 8.1 Stack

React + Vite + TypeScript. Rendering in **SVG** for v1 (simple hit-testing, accessibility, export), with viewport culling. A canvas renderer is a later optimization if the benchmark (§11) fails.

State: the CRDT `Doc` lives outside React; a small store subscribes to `onChange(patch)` and re-renders only changed shapes (`useSyncExternalStore`).

(r2) Input uses **Pointer Events** only (mouse, pen and touch through one code path), with pinch-zoom and two-finger pan on touch devices.

### 8.2 Offline-first

- IndexedDB (via `idb`): per board, store the latest local snapshot + VV and the **outbox** of local ops not yet acked by the server.
- App loads from IndexedDB first (instant), then syncs.
- Connection indicator: `online` / `syncing (N pending)` / `offline`.
- (r2) **Replica identity per tab.** A tab acquires a replica id from a per-board pool stored in IndexedDB using the **Web Locks API** (`navigator.locks`, one lock per id); the id and its counter are reused across reloads, so the version vector does not grow with every page load. Two tabs of the same board get two ids. Fallback without Web Locks: fresh id per load.
- (r2) The outbox is written in the **same IndexedDB transaction** as the local snapshot update, so a crash can never persist one without the other.
- (r3, TZ-18) Implemented as a **write-ahead outbox**: every local op is appended at once; the snapshot is saved about a second after changes and when the page is hidden; the same transaction that saves a snapshot drops the outbox ops that are both in it and acknowledged by the server. So snapshot + outbox always cover every counter the replica used, and a reload never reuses one. Own outbox ops that depend on remote ops missing from the snapshot (a crash in that window) wait in the causal buffer, and editing stays disabled (`Doc.bufferedOwn`) until the server delivers them. A corrupt offline copy is set aside for a fresh replica id.
- Service Worker to load the app shell offline (TZ-36).

### 8.3 Tools and interactions

Select (click, shift-click, marquee), move, resize (8 handles, shift = keep ratio), rotate, rectangle, ellipse, line, arrow (snap/bind to shapes), freehand pen (point simplification with Ramer–Douglas–Peucker before commit), text, sticky note (text + colour), frame, pan (space/drag, two-finger), zoom (wheel/pinch, zoom-to-fit), duplicate, copy/paste (between boards via clipboard JSON — (r2) pasted shapes get **new ids** and new z keys), delete, bring forward/back, style panel (stroke, fill, width, opacity, font size), keyboard shortcuts, export **PNG/SVG** of the board or selection.

**Interaction ops policy:** while dragging, apply local ops optimistically but send at most every 50 ms (coalesce `setMany`); on pointer up send the final position. Never flood the network with one op per pointer move. (r2) Local intermediate ops of a drag are **folded** into one op before entering the outbox, so an offline drag does not store hundreds of ops.

### 8.4 Presence

Remote cursors with names/colours, remote selections outlined, "X is typing" in a text shape, (r2) in-progress strokes of others. Presence is dropped after 30 s without updates.

### 8.5 Undo / redo (per user)

- Each local user action (= one transaction) records **inverse ops** computed at the moment of the action (previous LWW values, `delete` ↔ `restore`, text inserts ↔ deletes of those char ids, text deletes ↔ re-insert as new chars at the same anchor).
- Undo emits new ops (new ids/timestamps) — history is never rewritten.
- Policy for conflicts: undo only touches **your own** changes; if a property you changed was later changed by someone else, undo skips that property (and shows a subtle notice). Documented in MERGE_RULES.md and tested.
- Redo stack cleared on new local action. Undo history is per tab and not persisted (r2: stated explicitly).

### 8.6 UX, accessibility and design (r2)

- Design tokens (colour, spacing, radius, typography) as CSS custom properties; light and dark theme; colour palette for shapes that passes WCAG AA on both themes.
- Keyboard: every tool reachable by shortcut; `Tab` cycles through shapes; arrow keys nudge (shift = 10 px); `?` opens the shortcut sheet.
- Screen readers: the SVG has `role="application"` with an accessible name; an off-screen live region announces selection changes and remote joins/leaves; shapes expose their text content.
- `prefers-reduced-motion` disables animated cursors and toasts.
- UI strings live in one module (`i18n/en.ts`) so a Spanish translation is a later task, not a refactor.
- Empty states and errors written for humans: "You're offline — changes are saved on this device and will sync when you're back."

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
├─ infra/            # (r2) Dockerfile(s), docker-compose for local Postgres, deploy config
└─ docs/ PLAN.md, MERGE_RULES.md, PROTOCOL.md, RUNBOOK.md, adr/
```

(r2) Dependency direction is enforced by lint: `crdt` imports nothing; `protocol` imports `crdt` types only; `sim` imports `crdt`; apps import packages, never each other.

---

## 10. Security and limits

- Tokens hashed; constant-time compare; tokens only in URL fragments and `hello` messages (§6, §7.4).
- Per-connection rate limit (ops/s and bytes/s) → `RATE_LIMIT` error and throttled connection. (r2) Per-IP limits on board creation (HTTP) and on concurrent connections.
- All text rendered as text nodes (never `innerHTML`); SVG export escapes content.
- Max shapes per board (setting, e.g. 20 000) with a clear error. (r2) Max buffered (causally not ready) ops per doc, e.g. 10 000.
- (r2) WebSocket `Origin` check against an allow-list; `maxPayload` set on the WS server.
- (r2) HTTP security headers: strict CSP (`default-src 'self'`, `connect-src` to the API/WS origin), `frame-ancestors 'none'`, HSTS, `Referrer-Policy: no-referrer`.
- (r2) Supply chain: lockfile committed, `npm ci` in CI, Dependabot weekly, CodeQL, `npm audit` gate on high/critical, secret scanning on. `SECURITY.md` explains how to report vulnerabilities.
- (r2) Privacy: no third-party trackers; logs never contain tokens or board content; boards inactive for 180 days are deleted (configurable, announced in the UI).

---

## 11. Testing and quality bar

| Area                     | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit                     | Lamport/VV, LWW compare, fractional index `between`, RGA insert/delete, materialize determinism.                                                                                                                                                                                                                                                                                                                                                              |
| **Convergence fuzz**     | `packages/sim`: 2–8 replicas, 1 000–10 000 random ops (all kinds, incl. text and undo), network with random delay, reordering, duplication and partitions that heal; at the end deliver everything → `materialize` deep-equals on all replicas. fast-check with shrinking so a failure gives a minimal op sequence. Runs ≥ 200 seeds in CI, more in a nightly job. (r2) The failing seed and path are printed so `FC_SEED=… npm run test:fuzz` reproduces it. |
| Intention tests          | Concrete scenarios from MERGE_RULES.md (edit vs delete, concurrent move, concurrent text at same spot, undo after remote change) with expected outcomes. Each test name starts with its rule id (`MR-04 …`).                                                                                                                                                                                                                                                  |
| Idempotency              | Every op applied twice / in all permutations for small sets (exhaustive for ≤ 5 ops).                                                                                                                                                                                                                                                                                                                                                                         |
| (r2) Snapshot round-trip | `fromSnapshot(snapshot(doc))` deep-equals `doc` and behaves identically for any subsequent op sequence (property test).                                                                                                                                                                                                                                                                                                                                       |
| GC                       | Tombstones never purged while a live replica hasn't acked; returning dead replica gets `TOO_FAR_BEHIND`; post-GC convergence still holds.                                                                                                                                                                                                                                                                                                                     |
| Server                   | WebSocket integration tests with real Postgres: join/sync/broadcast/persistence/restart (state survives server restart), view-only rejection, validation and limits.                                                                                                                                                                                                                                                                                          |
| Client                   | Offline outbox persistence (fake IndexedDB), reconnection backoff with fake timers, undo stack.                                                                                                                                                                                                                                                                                                                                                               |
| **E2E**                  | Playwright with 2 browser contexts on one board: draw in A → appears in B; both go offline (`context.setOffline(true)`), both edit the same shape and add text, reconnect → identical DOM state on both; undo in A doesn't undo B's work; reload → state persisted. (r2) Plus an axe-core accessibility scan of the board page.                                                                                                                               |
| Benchmarks               | Apply 100 000 ops; materialize 10 000 shapes; sync of a 50 000-op board from scratch; render 2 000 shapes at ≥ 30 fps while panning (measured in Playwright with `performance` marks). Targets recorded in README; regressions > 20 % fail the bench job.                                                                                                                                                                                                     |
| (r2) Coverage            | `packages/crdt` ≥ 95 % lines / 90 % branches (enforced); other packages report only.                                                                                                                                                                                                                                                                                                                                                                          |
| (r2) Mutation testing    | Stryker on `packages/crdt`, nightly, score tracked in README (target ≥ 80 %). Proves the fuzz/property tests actually catch bugs.                                                                                                                                                                                                                                                                                                                             |

Definition of done v1: all suites green in CI, MERGE_RULES.md and PROTOCOL.md complete, demo deployed (§15), demo GIF in README.

---

## 12. Milestones

(r2) A **walking skeleton** (M1.5) is added: a thin end-to-end path (one shape type, sync between two tabs, deployed) before the engine is complete, so integration and deploy risks surface in week 3 instead of week 10. Sizes are ideal-days for one developer with agent help.

| #    | Milestone                                                                                                  | Exit criteria                                                                | Size |
| ---- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---- |
| M0   | Scaffold, CI, repo hygiene                                                                                 | `npm run lint`, `typecheck`, `test` green in CI; branch protection on `main` | 2    |
| M1   | Engine: clocks, LWW shapes, create/delete/restore, z-order, materialize, simulator + fuzz                  | ≥ 200 seeds green                                                            | 8    |
| M1.5 | **Walking skeleton** (r2): rectangles only, WS server with persistence, two tabs in sync, deployed preview | Public preview URL shows two tabs syncing                                    | 5    |
| M2   | Engine: RGA text, bindings, frames, undo inverses                                                          | Fuzz incl. text + undo green                                                 | 8    |
| M3   | Server: full protocol, snapshots, validation, observability                                                | WS integration suite green; `/metrics` live                                  | 6    |
| M4   | Web: canvas basics (shapes, select/move/resize, pan/zoom)                                                  | Component tests green                                                        | 6    |
| M5   | Offline outbox, reconnection, presence                                                                     | Offline E2E green                                                            | 5    |
| M6   | Text editing, sticky notes, arrows with bindings, frames, export                                           | Feature E2E green                                                            | 7    |
| M7   | GC/compaction, limits, benchmarks, a11y, docs → **v1.0.0**                                                 | DoD v1 (§11)                                                                 | 7    |

Releases (r2): `v0.1.0` at M1.5 (skeleton), `v0.5.0` at M5 (usable offline), `v1.0.0` at M7. Tags trigger a GitHub Release with notes generated from conventional commits.

---

## 13. Backlog (ready for the agent factory)

One task = one PR titled `TZ-xx: …`, tests included, CI green, dependencies merged first. IDs are stable; (r2) tasks were added at the end and some acceptance criteria were sharpened.

| ID         | Task                                                                                                                                                                     | Depends             | Acceptance criteria                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------ |
| TZ-01      | Monorepo scaffold (pnpm workspaces, now npm workspaces, TS strict, ESLint + Prettier, vitest, fast-check), CI with Postgres                                              | —                   | `pnpm lint typecheck test` pass locally and in CI; purity lint rule for `crdt` |
| TZ-02      | `crdt`: OpId, Lamport clock, version vector (merge, covers, diff)                                                                                                        | TZ-01               | Unit + property tests (merge is commutative, associative, idempotent)          |
| TZ-03      | `crdt`: LWW registers + shape create/set/setMany + causal buffering + per-replica contiguity                                                                             | TZ-02               | Unit tests                                                                     |
| TZ-04      | `crdt`: delete/restore visibility register + MERGE_RULES.md v1                                                                                                           | TZ-03               | Intention tests                                                                |
| TZ-05      | `crdt`: fractional indexing with jitter (injected RNG)                                                                                                                   | TZ-01               | Property + stress tests                                                        |
| TZ-06      | `crdt`: Doc API (§5.8: `transact`, `applyRemote`, `opsSince(vv)`, `onChange`), materialize, snapshot round-trip                                                          | TZ-04, TZ-05        | Determinism + round-trip tests                                                 |
| TZ-07      | `sim`: network simulator + convergence fuzz harness (shapes only)                                                                                                        | TZ-06               | ≥ 200 seeds green; shrinking works (demo with an injected bug)                 |
| TZ-08      | `crdt`: RGA text (insert/delete, index↔id mapping, cursor preservation)                                                                                                  | TZ-06               | Unit + fuzz with text                                                          |
| TZ-09      | `crdt`: bindings + frames rules                                                                                                                                          | TZ-06               | Intention tests                                                                |
| TZ-10      | `crdt`: undo/redo inverse computation + policy                                                                                                                           | TZ-08               | Intention + fuzz with undo                                                     |
| TZ-11      | `protocol`: messages, Zod schemas, limits, protocol version, PROTOCOL.md                                                                                                 | TZ-06               | Schema tests                                                                   |
| TZ-12      | Server: boards HTTP API, tokens, schema + migrations, env validation                                                                                                     | TZ-01               | Integration tests                                                              |
| TZ-13      | Server: WS join/sync/broadcast/persist/ack, heartbeat, in-memory board cache                                                                                             | TZ-11, TZ-12        | WS integration tests incl. restart                                             |
| TZ-14      | Server: snapshots + load from snapshot + ops                                                                                                                             | TZ-13               | Equivalence test (snapshot load = full replay)                                 |
| TZ-15      | Web scaffold: board route, SVG renderer bound to engine via store, design tokens                                                                                         | TZ-06               | Renders seeded doc                                                             |
| TZ-16      | Web: select/move/resize/rotate, rect/ellipse/line, pan/zoom, delete                                                                                                      | TZ-15               | Component tests                                                                |
| TZ-17      | Web: WS client, sync on connect, live ops with coalescing                                                                                                                | TZ-13, TZ-16        | Two-tab manual check + integration test                                        |
| TZ-18      | Web: IndexedDB snapshot + outbox, replica-id pool with Web Locks, reconnection with backoff, status indicator                                                            | TZ-17               | Offline unit tests                                                             |
| TZ-19      | Presence (cursors, selections, typing, drafts)                                                                                                                           | TZ-17               | Throttle test                                                                  |
| TZ-20      | Text tool + sticky notes using RGA                                                                                                                                       | TZ-08, TZ-17        | Concurrent typing test                                                         |
| TZ-21      | Arrows with bindings, freehand pen with RDP simplification, frames                                                                                                       | TZ-09, TZ-16        | RDP unit tests; binding intention tests                                        |
| TZ-22      | Undo/redo UI + shortcuts                                                                                                                                                 | TZ-10, TZ-17        | Undo isolation test                                                            |
| TZ-23      | Style panel, z-order commands, duplicate, copy/paste, export PNG/SVG                                                                                                     | TZ-16               | Export snapshot tests                                                          |
| TZ-24      | Tombstone GC + compaction + purged-id set + `TOO_FAR_BEHIND` recovery flow                                                                                               | TZ-14, TZ-18        | GC tests (§11)                                                                 |
| TZ-25      | Limits + rate limiting + view-only enforcement + Origin check + security headers                                                                                         | TZ-13               | Tests                                                                          |
| TZ-26      | Playwright E2E (two contexts, offline, undo isolation, reload, axe scan)                                                                                                 | TZ-18, TZ-20, TZ-22 | Green in CI                                                                    |
| TZ-27      | Benchmarks + targets in README + bench CI job                                                                                                                            | TZ-24               | Numbers recorded                                                               |
| TZ-28      | README demo GIF, docs final pass                                                                                                                                         | TZ-26               | —                                                                              |
| TZ-29 (r2) | Repo hygiene: PR/issue templates, CODEOWNERS, SECURITY.md, Dependabot, CodeQL, branch protection documented                                                              | TZ-01               | Templates render on GitHub                                                     |
| TZ-30 (r2) | ADRs 0001–0006 (§17)                                                                                                                                                     | —                   | Merged                                                                         |
| TZ-31 (r2) | Walking skeleton: rect-only sync web↔server, deployed preview                                                                                                            | TZ-07, TZ-13, TZ-15 | Public URL, two tabs in sync                                                   |
| TZ-32 (r2) | Docker image for server, docker-compose for local dev, deploy pipeline (§15)                                                                                             | TZ-12               | `docker compose up` runs the stack; deploy on tag                              |
| TZ-33 (r2) | Observability: pino structured logs, `/healthz` + `/readyz`, Prometheus `/metrics` (connections, ops/s, apply latency, persist latency), client error reporting endpoint | TZ-13               | Metrics visible locally                                                        |
| TZ-34 (r2) | Accessibility pass (§8.6): keyboard nav, live region, contrast, reduced motion                                                                                           | TZ-16               | axe-core clean; keyboard-only script                                           |
| TZ-35 (r2) | Board management: rotate links, delete board, inactivity retention job                                                                                                   | TZ-12               | Integration tests                                                              |
| TZ-36 (r2) | Service Worker app shell (offline cold start)                                                                                                                            | TZ-18               | Offline reload E2E                                                             |
| TZ-37 (r2) | Mutation testing (Stryker) on `crdt`, nightly                                                                                                                            | TZ-07               | Score in README                                                                |
| TZ-38 (r2) | Release automation: tags → GitHub Release + changelog from conventional commits                                                                                          | TZ-01               | Release `v0.1.0` published                                                     |

### Later ideas

- ~~Fugue-style text algorithm (no interleaving) behind the same API.~~ Done (MR-10, protocol 2).
- Binary encoding for ops and snapshots.
- Canvas/WebGL renderer for huge boards.
- End-to-end encrypted boards (server stores opaque ops; requires client-side snapshots).
- Accounts and board permissions.
- Horizontal scaling (§7.5).
- ~~Spanish UI translation.~~ Done: `apps/web/src/i18n/es.ts`, picked from the browser language.

---

## 14. Risks

| Risk                                                                  | Mitigation                                                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Subtle convergence bugs                                               | Simulator + fuzz with shrinking from day one (TZ-07) before any UI work; mutation testing proves the tests bite (TZ-37). |
| GC deleting needed tombstones                                         | Conservative rule (all acked or replica dead) + tests; GC can be disabled by config.                                     |
| Op flood while dragging                                               | Coalescing at 50 ms + folding in the outbox; server rate limits.                                                         |
| Unbounded growth of fractional keys                                   | Stress test + documented rebalance.                                                                                      |
| Undo semantics confusing users                                        | Clear policy (own changes only), notices, intention tests.                                                               |
| (r2) Version vector growth (one entry per tab ever opened)            | Replica-id pool with Web Locks (§8.2); dead replicas pruned by GC.                                                       |
| (r2) Integration/deploy surprises late                                | Walking skeleton deployed at M1.5.                                                                                       |
| (r2) Old offline clients with an outdated bundle                      | Protocol version in `hello` + `UPGRADE_REQUIRED`; unknown props kept, not dropped.                                       |
| (r2) Malicious clients (huge Lamport, spoofed replica ids, op floods) | Server-side checks in §4, §6, §10.                                                                                       |
| (r2) Scope creep (solo project)                                       | Non-goals in §1; every new idea goes to "Later ideas" unless it unblocks the DoD.                                        |

---

## 15. Delivery and operations (r2)

### 15.1 Environments

| Env        | Trigger                | Web                   | Server + DB                                                                                                                        |
| ---------- | ---------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Local      | `npm run dev`          | Vite dev server       | `docker compose up db` + `tsx watch`                                                                                               |
| CI         | every push/PR          | build only            | Postgres service container                                                                                                         |
| Preview    | every PR (from M1.5)   | static preview deploy | shared staging server + DB                                                                                                         |
| Production | git tag `v*` on `main` | static hosting + CDN  | one container (Fly.io/Railway class host, WebSocket-capable, region close to users) + managed Postgres with daily backups and PITR |

The web app is a static build (any CDN); the server is a long-running container because WebSockets need persistent connections (serverless functions are not a fit for the relay). Hosting vendor is an ADR (0006), not hard-coded in code: everything is configured by env vars.

### 15.2 CI/CD pipeline

1. `install` (`npm ci`, npm cache) → 2. `lint` + `typecheck` + `format:check` → 3. `test` (unit, property, fuzz 200 seeds, server integration with Postgres) → 4. `build` → 5. (from TZ-26) `e2e` → 6. on tag: build image, run migrations, deploy, smoke test `/readyz`, publish GitHub Release.
   Nightly: fuzz with 5 000 seeds, Stryker, benchmarks against `main`.

### 15.3 Observability and runbook

- Logs: JSON (pino), request/connection ids, never tokens or content.
- Metrics: active boards, connections, ops/s in/out, apply and persist latency histograms, buffered-op count, GC purges, rate-limit hits.
- Alerts (prod): `/readyz` failing 2 min, persist p95 > 200 ms, error rate > 1 %.
- `docs/RUNBOOK.md`: restart, restore DB from backup, rotate a board's links, disable GC, raise limits.

### 15.4 Backups and data

Managed Postgres daily backups + PITR (7 days). Restore drill once before v1.0.0, documented in the runbook.

---

## 16. Team and roles (r2)

This is a one-person project built with AI agents, but every role of a full software company is covered explicitly so nothing falls through the cracks. Each role owns artefacts and a checkpoint.

| Role                  | Owns                                                        | Checkpoint                                     |
| --------------------- | ----------------------------------------------------------- | ---------------------------------------------- |
| Product manager       | §1 vision/non-goals, milestone scope, backlog order         | Start of each milestone: re-prioritise backlog |
| Tech lead / architect | §3–§7, ADRs, dependency rules                               | Every PR touching `crdt` or `protocol`         |
| Backend engineer      | `apps/server`, migrations, protocol implementation          | TZ-12…14, 24, 25, 33, 35                       |
| Frontend engineer     | `apps/web`, offline storage, renderer                       | TZ-15…23, 36                                   |
| UX/UI designer        | §8.3–8.6, design tokens, empty/error states, shortcut sheet | Before TZ-15 and TZ-23; a11y pass TZ-34        |
| QA engineer           | §11, simulator, intention tests, E2E                        | Fuzz seed count and flakiness reviewed weekly  |
| DevOps / SRE          | §15, CI, Docker, deploy, alerts, runbook                    | M0, M1.5, M7                                   |
| Security engineer     | §10, threat model in `docs/adr/0005`, dependency hygiene    | Before v0.5.0 and v1.0.0                       |
| Technical writer      | README, MERGE_RULES, PROTOCOL, CONTRIBUTING                 | Each milestone exit                            |
| Release manager       | Versioning, changelog, GitHub Releases                      | Each tag                                       |

---

## 17. Engineering conventions (r2)

| Decision          | Choice                                                                                                     | Why                                                                                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Package manager   | **npm** workspaces (pnpm until 2026-12)                                                                    | Comes with Node: `npm ci` works on a clean machine with nothing else installed. npm hoists, so undeclared (phantom) imports are not blocked by the package manager; `crdt` has no dependencies at all. |
| Node              | 22 LTS (`.nvmrc`)                                                                                          | Current LTS line used by CI and the Docker image.                                                                                                                                                      |
| Module system     | ESM everywhere, `"type": "module"`                                                                         | Native in Node, Vite and vitest.                                                                                                                                                                       |
| Internal packages | Consumed as TypeScript source (`exports` → `src/index.ts`) in dev/test; compiled only for the server image | No build step between packages, instant feedback.                                                                                                                                                      |
| Lint / format     | ESLint (flat config, typescript-eslint strict) + Prettier                                                  | `no-restricted-properties` enforces `Date.now`/`Math.random` bans in `crdt`.                                                                                                                           |
| Tests             | vitest + fast-check; Playwright for E2E                                                                    | One runner for unit/property/integration.                                                                                                                                                              |
| Commits           | Conventional Commits, enforced in PR title check                                                           | Changelog generation (TZ-38).                                                                                                                                                                          |
| Branches          | `main` protected (PR + green CI required, linear history); `tz-XX-short-name` per task                     | One task = one PR.                                                                                                                                                                                     |
| Versioning        | SemVer for the app as a whole (single version)                                                             | Packages are internal, not published.                                                                                                                                                                  |

### Initial ADRs (`docs/adr/`)

1. `0001` Record architecture decisions (template).
2. `0002` Hand-written CRDT instead of Yjs/Automerge.
3. `0003` Op-based CRDT with Lamport timestamps and per-replica contiguity.
4. `0004` Single server instance in v1.
5. `0005` Threat model and capability links.
6. `0006` Hosting: static web + container server + managed Postgres.
