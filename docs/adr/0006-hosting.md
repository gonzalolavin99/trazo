# 0006 — Hosting: static web + container server + managed Postgres

- Status: proposed
- Date: 2026-12-06

## Context

The web app is a static bundle. The server holds long-lived WebSocket connections and in-memory state (ADR 0004), so serverless functions are not a fit for it.

## Decision

- Web: static hosting with CDN and per-PR preview deploys.
- Server: one Docker container on a host that supports WebSockets and persistent processes, in a region close to the database.
- Database: managed PostgreSQL 16 with daily backups and point-in-time recovery.
- All configuration via environment variables; no vendor SDK in the code. The concrete vendors are chosen at TZ-32 and this ADR is updated to `accepted`.

## Consequences

Two deploy targets to keep in sync: the web bundle must be compatible with the running server's protocol version (the `UPGRADE_REQUIRED` handshake covers mismatches).
