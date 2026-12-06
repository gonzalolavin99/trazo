# trazo

Real-time **collaborative whiteboard** that keeps working **offline** and merges without conflicts — built on a **hand-written CRDT engine** (no Yjs, no Automerge).

> **Status: planning.** Full design and task backlog: [`docs/PLAN.md`](docs/PLAN.md).

## Planned features

- Shapes, arrows that stay attached to shapes, freehand pen, text, sticky notes, frames.
- Real-time sync over WebSockets with live cursors and selections.
- Offline-first: edits are stored locally (IndexedDB) and synced when the connection comes back.
- Per-user undo/redo that never undoes someone else's work.
- Shareable edit and view-only links; export to PNG/SVG.

## The engine

`packages/crdt` is a pure TypeScript CRDT:

- Lamport clocks and version vectors for delta sync.
- Last-writer-wins registers per shape property, tombstones with restore.
- Fractional indexing for z-order.
- RGA sequence CRDT for collaborative text.
- Snapshots, compaction and conservative tombstone garbage collection.

Correctness is checked by a **network simulator**: many replicas, thousands of random operations, messages delayed, reordered, duplicated and partitioned — every replica must end in the same state. Failures shrink to a minimal reproducing sequence.

## Stack

TypeScript monorepo · `packages/crdt` (zero deps) · `ws` + Fastify + PostgreSQL · React + Vite (SVG renderer) · vitest + fast-check + Playwright.

```
packages/crdt       merge rules, Doc, materialize
packages/protocol   wire messages and limits
packages/sim        network simulator for convergence tests
apps/server         WebSocket sync, persistence, snapshots
apps/web            whiteboard UI
```

## Development

Requires Node ≥ 20 and PostgreSQL ≥ 15.

```bash
npm ci
cp apps/server/.env.example apps/server/.env
npm run db:migrate
npm run dev
npm test               # includes convergence fuzzing
npm run test:e2e
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 Gonzalo Lavín
