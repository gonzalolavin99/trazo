# 0002 — Hand-written CRDT instead of Yjs/Automerge

- Status: accepted
- Date: 2026-12-06

## Context

Mature CRDT libraries (Yjs, Automerge, Loro) would deliver a working whiteboard faster. The goal of the project, however, is to demonstrate the engineering of real-time sync: merge rules, causal delivery, garbage collection and their verification.

## Decision

`packages/crdt` is written from scratch in TypeScript with **zero runtime dependencies**. Its scope is limited to what a whiteboard needs: LWW registers per property, a visibility register, fractional indexing for z-order and an RGA sequence for text.

## Consequences

- Correctness is our responsibility: a network simulator and property/fuzz tests with shrinking are built _before_ any UI (TZ-07), and mutation testing proves those tests catch bugs (TZ-37).
- Performance will be lower than optimized libraries; benchmarks (TZ-27) define what is good enough.
- The engine's API (PLAN §5.8) is kept small so it could be swapped for a library later without touching the apps.
