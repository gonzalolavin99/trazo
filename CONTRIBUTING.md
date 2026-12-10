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
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test` pass locally and in CI.
- [ ] `packages/crdt` stays pure: no IO, no dependencies, no `Date.now()`/`Math.random()` (inject clock and RNG).
- [ ] **Any change to merge behaviour** updates `docs/MERGE_RULES.md`, adds an intention test and keeps the convergence fuzz green.
- [ ] Protocol changes update `docs/PROTOCOL.md` and bump the protocol version if not backwards compatible.
- [ ] Architecture-level decisions get an ADR in `docs/adr/`.

## Rules

- No third-party CRDT library in the engine.
- A failing fuzz seed is a bug: commit the shrunk sequence as a regression test before fixing it.
- User text is always rendered as text (no `innerHTML`).
- No secrets in the repo; `.env` is git-ignored, `.env.example` is kept updated.
- Tests run offline after `pnpm install` (local or CI Postgres).
- Conventional commits; PRs under ~400 changed lines excluding fixtures.

## Commands

```bash
corepack enable        # once, provides the pinned pnpm
pnpm install
pnpm lint
pnpm typecheck
pnpm format:check
pnpm test
pnpm test:fuzz         # more seeds (nightly)
pnpm test:e2e          # Playwright, starts its own server + web (needs Postgres)
pnpm bench             # engine + sync benchmarks (README § Performance)
pnpm bench:render      # Playwright: pan 2 048 shapes, ≥ 30 fps
pnpm db:migrate
pnpm dev
```

## Releases

Versions follow [SemVer](https://semver.org) and commit messages follow
[Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `perf:`…, `!` for
breaking changes), which is what the release notes are made from.

```bash
pnpm release:notes            # preview the notes of everything since the last tag
git tag -a v0.5.0 -m v0.5.0   # on main, once CI is green
git push origin v0.5.0
```

Pushing the tag runs `.github/workflows/release.yml`: it checks the tagged commit again and
publishes a GitHub Release with the notes (versions before 1.0.0 and `-rc` ones are marked as
pre-releases). Deploys do not depend on tags: Vercel and Render deploy `main`.
