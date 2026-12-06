# Branch protection for `main`

Configure in **Settings → Branches → Add rule** (or a ruleset) for `main`:

- Require a pull request before merging (allow self-approval is fine for a solo project; require conversation resolution).
- Require status checks: `Lint, typecheck, test`, `CodeQL / analyze`.
- Require branches to be up to date before merging.
- Require linear history (squash merge only; the squash commit title is the PR title `TZ-xx: …`).
- Do not allow force pushes or deletions.

Repository settings:

- Merge button: only **Squash merging**, default commit message = PR title and description.
- Enable **Private vulnerability reporting**, **Dependabot alerts** and **secret scanning**.
