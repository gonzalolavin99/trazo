# Handoff for the next work session

Status as of TZ-28 (the whole backlog) (see the status line at the top of `docs/PLAN.md`).

## Owner's standing rules

- Commit as `Gonzalo Lavín <gonzalolavin99@gmail.com>`, with **no** `Co-Authored-By` or other trailers:
  `git -c user.name="Gonzalo Lavín" -c user.email=gonzalolavin99@gmail.com commit -m "..."`
- Push every finished task to `main` (and to the working branch, if there is one). No pull requests.
- Work through the backlog autonomously (`docs/PLAN.md` §13), one task per commit, and report in Spanish.
- Never ask for secrets in chat: the owner types them into the Render/Vercel/Supabase dashboards.
- Every report to the owner ends by restating what is still pending on their side (below).

## Pending on the owner's side

The web app is live at https://trazo-rho-five.vercel.app, but it has no sync server yet:

1. Supabase: copy the **Connect → Session pooler** connection string.
2. Render: **New → Blueprint** → repo `trazo` → paste it into `DATABASE_URL` → **Apply** (`render.yaml` sets the rest).
3. Send the resulting `https://<service>.onrender.com` URL.

Once the URL arrives: set `VITE_API_URL=https://<service>.onrender.com` and `VITE_SYNC_URL=wss://<service>.onrender.com/ws` in the Vercel project `trazo` (Production and Preview), redeploy, and test two browsers end to end (`docs/RUNBOOK.md`).

## Done

TZ-01…31, TZ-33…38 (the whole §13 backlog); TZ-32 partly done (Docker image, Render blueprint and Vercel web are in place; it waits on the steps above). Merge rules MR-01…14 are in `docs/MERGE_RULES.md`.

## Next, in order

- The backlog is done, plus Spanish UI, Fugue text (protocol 2) and the fixes from a code review of the whole session. What remains: the sync server's first deploy (owner's steps above) and an end-to-end check in production, including choosing `TRUST_PROXY_HOPS` from the logs (RUNBOOK); the first release tag (owner chooses the version, CONTRIBUTING § Releases); then the "Later ideas" of PLAN §13 (e.g. Fugue-style text, a compact wire format, horizontal scaling per ADR 0004).

## Local setup and checks

- Node 22 and npm workspaces (`npm ci`). Postgres runs as a service in the container: `service postgresql start`, then `npm run db:migrate`. The server's database tests run only with `TEST_DATABASE_URL` or `DATABASE_URL` set (e.g. `DATABASE_URL=postgres://trazo:trazo@localhost:5432/trazo npm test`); without it they are skipped.
- `npm run check` runs lint, format check, typecheck and all tests (392 after the review fixes). `npm run test:fuzz` is the long simulator run.
- `npm run dev` starts the web app on :5173 and the server on :8787 (`apps/server/.env`). Chromium and Playwright are preinstalled for browser checks.
- `npm run test:e2e` runs the Playwright specs in `apps/web/e2e/` (two contexts per test; the server on :8788 and the built web app on :5174, against `DATABASE_URL`). In a fresh container the local DB needs the role first: `sudo -u postgres psql -c "CREATE ROLE trazo LOGIN SUPERUSER PASSWORD 'trazo'" -c "CREATE DATABASE trazo OWNER trazo"`.
- `npm run bench` (engine, `packages/bench`) and `npm run bench:render` (Playwright project `bench` in `apps/web/bench/`). CI's `bench` job compares against the base commit with `packages/bench/src/compare.ts`; results on this container swing by ±25 % run to run, hence best-of-N and two interleaved rounds per side.
- `npm run mutation -w @trazo/crdt` (Stryker, ~6 min here; config in `packages/crdt/stryker.config.json`). `.github/workflows/nightly.yml` runs it and the 5 000-seed fuzz every night.
- CI is `.github/workflows/ci.yml` (plus CodeQL); check runs with `gh api repos/gonzalolavin99/trazo/actions/runs?head_sha=<sha>`.

## Gotchas learned

- React StrictMode: objects made in `useMemo` (BoardStore, Interaction, UndoManager) need an idempotent `attach()` paired with `dispose()`.
- Pointer capture retargets `dblclick` to the `<svg>`: hit-test with `document.elementFromPoint`.
- Keep the board bar a single fixed-height row, or the canvas moves under an ongoing gesture.
- Tests: no fake timers with fake-indexeddb; `afterEach(cleanup)` with testing-library; in Playwright, wait with `{ polling: 100 }`, because rAF does not run in background pages.
- Offline data is per replica (tab). A fresh replica (e.g. a second tab opened offline) is seeded from the most complete copy another replica of the device keeps (`seedDoc`); it never sends those ops, their owner does.
- The service worker (`apps/web/public/sw.js`) is only registered in production builds; E2E runs on the built app, so it is active there. Cached assets are matched with `ignoreVary` (vite preview sends `Vary: Origin`).
- E2E: to cut the sync connection while pages still load, use `context.routeWebSocket` (see `e2e/offline.spec.ts`), not `setOffline` (it leaves the socket open). Before reloading right after a change, wait for the IndexedDB outbox write.
- The engine is the source of truth for semantics: add an `MR-xx` rule with tests before changing merge behaviour.
