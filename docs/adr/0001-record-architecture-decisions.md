# 0001 — Record architecture decisions

- Status: accepted
- Date: 2026-12-06

## Context

`trazo` is built task by task by a human and AI agents. Decisions that shape the code (data model, protocol, hosting) must survive between sessions and be reviewable.

## Decision

Architecture decisions are recorded as short Markdown ADRs in `docs/adr/NNNN-title.md` with the sections **Context, Decision, Consequences**, and a status (`proposed`, `accepted`, `superseded by NNNN`). ADRs are immutable once accepted; a change of mind is a new ADR that supersedes the old one.

## Consequences

- A PR that changes architecture includes its ADR.
- `docs/PLAN.md` describes _what_ we build; ADRs explain _why_ the non-obvious choices were made.
