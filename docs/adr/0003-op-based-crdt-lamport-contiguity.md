# 0003 — Op-based CRDT with Lamport timestamps and per-replica contiguity

- Status: accepted
- Date: 2026-12-06

## Context

Replicas exchange changes over WebSockets and may be offline for days. We need deterministic conflict resolution, cheap delta sync and duplicate-safe delivery (reconnects retransmit).

Alternatives considered:

- **State-based CRDT** (send whole state, merge): simple but sync cost grows with the board.
- **Hybrid logical clocks**: closer to wall time, but wall time is not needed for merging and adds clock-skew handling.
- **Dotted version vectors / seen-set above the VV**: allows out-of-order delivery per replica, at the cost of more state.

## Decision

- Each op has an id `(replicaId, counter)` with a per-replica counter starting at 1, and a Lamport timestamp. Total order for LWW is `(lamport, replicaId)`.
- **Per-replica contiguity**: op `(r, c)` is applied only when `vv[r] === c - 1`; earlier counters are duplicates, later ones are buffered. Senders always send a replica's ops in counter order.
- Sync = exchange version vectors, send `opsSince(vv)`.

## Consequences

- The version vector alone dedupes ops; no per-op seen-set is needed.
- Causality within a replica is guaranteed; cross-replica dependencies (text anchors, sets before create) use explicit causal buffering.
- A replica id must never be reused with a reset counter: replica ids are persisted together with their counter (PLAN §8.2).
- The server bounds Lamport values to prevent a client from "winning forever" (PLAN §4).
