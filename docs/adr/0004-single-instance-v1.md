# 0004 — Single server instance in v1

- Status: accepted
- Date: 2026-12-06

## Context

The server keeps one in-memory `Doc` per active board and relays ops between connections of that board. With several instances, two clients of the same board could be connected to different processes.

## Decision

v1 runs exactly one server process. Horizontal scaling is designed but not built: board-affinity routing (consistent hash on board id) plus Postgres `LISTEN/NOTIFY` for cross-instance fan-out.

## Consequences

- Simple and correct for the expected load (portfolio demo, small teams).
- Deploys cause a short reconnect for all clients; the client's backoff + outbox make that invisible apart from the status indicator.
- The single process is a SPOF; acceptable for v1, documented in the runbook.
