# Contributing

Work is done task by task from the backlog in [`docs/PLAN.md` §13](docs/PLAN.md#13-backlog-ready-for-the-agent-factory). Humans and AI agents follow the same rules.

## Workflow

1. Take the next task whose dependencies are merged. One task = one branch = one PR.
2. Branch `tz-08-rga-text`, PR title `TZ-08: RGA text`.
3. Read the PLAN section the task references. If the plan is wrong or missing something, update it **in the same PR** and explain why.
4. PR description: what changed, how it was tested, which acceptance criteria are met, open questions.

## Definition of done

- [ ] Backlog acceptance criteria met.
- [ ] Tests for the happy path and the edge cases listed in the plan.
- [ ] `npm run lint`, `npm run typecheck`, `npm test` pass locally and in CI.
- [ ] `packages/crdt` stays pure: no IO, no dependencies, no `Date.now()`/`Math.random()` (inject clock and RNG).
- [ ] **Any change to merge behaviour** updates `docs/MERGE_RULES.md`, adds an intention test and keeps the convergence fuzz green.
- [ ] Protocol changes update `docs/PROTOCOL.md`.

## Rules

- No third-party CRDT library in the engine.
- A failing fuzz seed is a bug: commit the shrunk sequence as a regression test before fixing it.
- User text is always rendered as text (no `innerHTML`).
- No secrets in the repo; `.env` is git-ignored, `.env.example` is kept updated.
- Tests run offline after `npm ci` (local or CI Postgres).
- Conventional commits; PRs under ~400 changed lines excluding fixtures.

## Commands

```bash
npm ci
npm run lint
npm run typecheck
npm test
npm run test:fuzz      # more seeds (nightly)
npm run test:e2e
npm run bench
npm run db:migrate
npm run dev
```
