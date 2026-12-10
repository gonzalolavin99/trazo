# Handoff for the next work session

Status as of TZ-24 (see the status line at the top of `docs/PLAN.md`).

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

TZ-01…24, TZ-29…31; TZ-32 partly done (Docker image, Render blueprint and Vercel web are in place; it waits on the steps above). Merge rules MR-01…14 are in `docs/MERGE_RULES.md`.

## Next, in order

- **TZ-25**: limits, rate limiting (per connection: messages/s, ops/s, bytes/s → `RATE_LIMIT`), view-only enforcement review, Origin check, security headers on the API.
- **TZ-26**: Playwright E2E in CI with two browser contexts: sync, offline + reload, undo isolation, text, arrows and frames, an axe scan. The ad-hoc scripts the previous session used are not in the repo; write proper specs under `apps/web/e2e/`.
- Then TZ-27 (benchmarks), TZ-33 (observability: `/metrics`, client error endpoint), TZ-34 (accessibility pass), TZ-35…38, then TZ-28 (README GIF and a final docs pass).

## Local setup and checks

- Node 22, pnpm 10. Postgres runs as a service in the container: `service postgresql start` (the server tests need it), then `pnpm db:migrate`.
- `pnpm check` runs lint, format check, typecheck and all tests (332 at TZ-24). `pnpm test:fuzz` is the long simulator run.
- `pnpm dev` starts the web app on :5173 and the server on :8787 (`apps/server/.env`). Chromium and Playwright are preinstalled for browser checks.
- CI is `.github/workflows/ci.yml` (plus CodeQL); check runs with `gh api repos/gonzalolavin99/trazo/actions/runs?head_sha=<sha>`.

## Gotchas learned

- React StrictMode: objects made in `useMemo` (BoardStore, Interaction, UndoManager) need an idempotent `attach()` paired with `dispose()`.
- Pointer capture retargets `dblclick` to the `<svg>`: hit-test with `document.elementFromPoint`.
- Keep the board bar a single fixed-height row, or the canvas moves under an ongoing gesture.
- Tests: no fake timers with fake-indexeddb; `afterEach(cleanup)` with testing-library; in Playwright, wait with `{ polling: 100 }`, because rAF does not run in background pages.
- The engine is the source of truth for semantics: add an `MR-xx` rule with tests before changing merge behaviour.
