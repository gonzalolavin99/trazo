# trazo

Real-time **collaborative whiteboard** that keeps working **offline** and merges without conflicts — built on a **hand-written CRDT engine** (no Yjs, no Automerge).

![Two people on one board: shapes, a sticky note typed live, an arrow that follows the note, and an edit made offline that syncs when the connection is back](docs/demo.gif)

> **Status:** feature-complete for v1 and live: **https://trazo-rho-five.vercel.app** (web on Vercel, sync server on Render, Postgres on Supabase; [RUNBOOK](docs/RUNBOOK.md)). The free server sleeps when idle, so the first request can take ~50 s.

## Features

- Rectangles, ellipses, lines, arrows that stay attached to shapes, freehand pen, text, sticky notes and frames; select, move, resize, rotate, z-order, copy/paste, PNG/SVG export.
- Real-time sync over WebSockets with live cursors, selections and "is typing".
- Offline-first: every edit is stored on the device (IndexedDB) and synced when the connection comes back; a service worker lets a board open with no network at all.
- Per-user undo/redo that never undoes someone else's work.
- Edit and view-only links (tokens in the URL fragment), which the board's editors can change; boards can be deleted, and unused ones are removed after 180 days.
- Usable with the keyboard alone, with a shortcut sheet (`?`) and screen-reader announcements.
- In English and Spanish, following the browser's language.

## The engine

`packages/crdt` is a pure TypeScript CRDT:

- Lamport clocks and version vectors for delta sync.
- Last-writer-wins registers per shape property, tombstones with restore.
- Fractional indexing for z-order.
- A sequence CRDT for collaborative text (RGA tree with Fugue left children: concurrent typing never interleaves).
- Snapshots, compaction and conservative tombstone garbage collection.

Correctness is checked by a **network simulator**: many replicas, thousands of random operations, messages delayed, reordered, duplicated and partitioned — every replica must end in the same state. Failures shrink to a minimal reproducing sequence.

## Performance

Measured with `npm run bench` (engine and sync path, best of 9 runs) and `npm run bench:render` (Playwright, headless Chromium) on a 4-vCPU Linux container with Node 22. CI runs both on every push: the engine benchmarks fail on a regression over 20 % against the previous commit (best of two interleaved rounds on the same runner), the render benchmark below 30 fps.

| Benchmark                                                             | Target   | Measured                 |
| --------------------------------------------------------------------- | -------- | ------------------------ |
| Apply 100 000 remote ops (4 people, ~15 000 shapes)                   | < 1 s    | ~340 ms                  |
| Materialize a board of 10 000 shapes                                  | < 50 ms  | ~9 ms                    |
| Join a 50 000-op board from scratch (opsSince, encode, decode, apply) | < 2 s    | ~420 ms                  |
| Join the same board from a snapshot                                   | < 500 ms | ~70 ms                   |
| Create 20 000 shapes locally                                          | < 500 ms | ~55 ms                   |
| Type 10 000 characters into one text                                  | < 500 ms | ~100 ms                  |
| Type 10 000 characters, each one at the start                         | < 500 ms | ~100 ms                  |
| Pan a board of 2 048 shapes                                           | ≥ 30 fps | 60 fps (p95 frame 17 ms) |

## Mutation testing

`npm run mutation -w @trazo/crdt` runs [Stryker](https://stryker-mutator.io) on the engine: it changes the code in small ways (flips a comparison, drops a statement…) and checks that some test fails each time. Mutation score: **82.6 %** (1 582 of 1 915 mutants killed or timed out; nightly run of 2026-12-10). It runs nightly and fails under 70 %; the HTML report is kept as an artifact.

## Stack

TypeScript monorepo (npm workspaces) · `packages/crdt` (zero deps) · `ws` + Fastify + PostgreSQL · React + Vite (SVG renderer) · vitest + fast-check + Playwright.

```
packages/crdt       merge rules, Doc, materialize
packages/protocol   wire messages and limits
packages/sim        network simulator for convergence tests
packages/bench      engine and sync benchmarks
apps/server         WebSocket sync, persistence, snapshots
apps/web            whiteboard UI
```

## Development

Requires Node 22 LTS (npm comes with it). `npm ci` and `npm test` need nothing else and no network after the install; PostgreSQL ≥ 15 (or Docker) is only needed to run the server, its database tests and the end-to-end tests.

```bash
npm ci
npm test               # unit, property and convergence tests; database tests skip without a DB
cp apps/server/.env.example apps/server/.env
npm run db:migrate
npm run dev
DATABASE_URL=postgres://trazo:trazo@localhost:5432/trazo npm test   # also the database tests
npm run test:e2e       # Playwright, two browsers per test (needs Postgres)
npm run bench
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Deploy

See [docs/RUNBOOK.md](docs/RUNBOOK.md) (Vercel + Render + Supabase, ADR 0006).

## Documentation

- [docs/PLAN.md](docs/PLAN.md) — the build plan and backlog.
- [docs/MERGE_RULES.md](docs/MERGE_RULES.md) — every merge rule of the engine (`MR-xx`), each with its tests.
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — the sync protocol, validation and limits.
- [docs/RUNBOOK.md](docs/RUNBOOK.md) — deploying, configuring and operating it.
- [docs/adr/](docs/adr/) — architecture decisions.
- [CONTRIBUTING.md](CONTRIBUTING.md) — commands, conventions and releases.

`npm run demo -w @trazo/web` records the GIF above.

## License

[MIT](LICENSE) © 2026 Gonzalo Lavín
