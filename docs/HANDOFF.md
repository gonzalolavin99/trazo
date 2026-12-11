# Handoff for the next work session

Status: backlog done and deployed to production (see the status line at the top of `docs/PLAN.md`).

## Owner's standing rules

- Commit as `Gonzalo Lavín <gonzalolavin99@gmail.com>`, with **no** `Co-Authored-By` or other trailers:
  `git -c user.name="Gonzalo Lavín" -c user.email=gonzalolavin99@gmail.com commit -m "..."`
- Push every finished task to `main` (and to the working branch, if there is one). No pull requests.
- Work through the backlog autonomously (`docs/PLAN.md` §13), one task per commit, and report in Spanish.
- Never ask for secrets in chat: the owner types them into the Render/Vercel/Supabase dashboards.
- Every report to the owner ends by restating what is still pending on their side (below).

## Production (live since 2026-12-11)

- Web: https://trazo-rho-five.vercel.app (Vercel project `trazo`, root `apps/web`, `VITE_API_URL` / `VITE_SYNC_URL` set for Production and Preview).
- Sync server: https://trazo-sync.onrender.com (Render `trazo-sync`, `srv-dce3hrm7bikc73fln7g0`, region ohio, free plan: sleeps after ~15 min idle, ~50 s cold start).
- Database: Supabase project `trazo` (ref `ngjpdlmcdstdvubhqbld`, us-east-2), Session pooler, Data API off. The password is only in Render's `DATABASE_URL` (and the owner's password manager).
- Checked end to end by the owner: board creation, edit link in a second browser, shapes, text and notes in sync; no warnings in the Render logs.
- Branch previews cannot create boards: `ALLOWED_ORIGINS` lists only the production domains.

## Pending on the owner's side

1. Push the first release tag from their machine (this environment cannot push tags): `git tag -a v0.10.0 -m v0.10.0 && git push origin v0.10.0`.
2. Optional: rotate the database password (it went through the chat) in Supabase and update `DATABASE_URL` in Render.

`METRICS_TOKEN` is set in Render, so `/metrics` is on (scrape with `Authorization: Bearer <token>`; the value is in the Render dashboard).

## Done

TZ-01…38 (the whole §13 backlog, TZ-32 included: deployed). Merge rules MR-01…14 are in `docs/MERGE_RULES.md`.

## Next, in order

- The backlog is done, plus Spanish UI, Fugue text (protocol 2) and the fixes from a code review of the whole session. What remains: `TRUST_PROXY_HOPS` stays unset on purpose (RUNBOOK § Rate limits: Render does not document how it builds `X-Forwarded-For`, and a wrong count would put every user behind one IP); the first release tag (owner side); then the "Later ideas" of PLAN §13 (e.g. a compact wire format, horizontal scaling per ADR 0004).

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
