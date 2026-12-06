# 0006 — Hosting: static web + container server + managed Postgres

- Status: accepted
- Date: 2026-12-06

## Context

The web app is a static bundle. The server holds long-lived WebSocket connections and in-memory state (ADR 0004), so serverless functions are not a fit for it.

## Decision

- Web: static hosting with CDN and per-PR preview deploys.
- Server: one Docker container on a host that supports WebSockets and persistent processes, in a region close to the database.
- Database: managed PostgreSQL 16 with daily backups and point-in-time recovery.
- All configuration via environment variables; no vendor SDK in the code. The concrete vendors are chosen at TZ-32 and this ADR is updated to `accepted`.

## Vendors (TZ-32)

| Piece    | Vendor                                     | Notes                                                                                                                                   |
| -------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Web      | Vercel (`apps/web`, project `trazo`)       | Git-linked; previews per PR; `vercel.json` sets CSP and SPA fallback                                                                    |
| Server   | Render, Docker web service (`render.yaml`) | Image from `infra/server.Dockerfile`; health check `/readyz`; migrations at boot                                                        |
| Database | Supabase Postgres                          | Session pooler (IPv4, long-lived connections), TLS `require`; RLS enabled on every table so the auto-generated Data API exposes nothing |

The free tiers are good enough for the beta: Render free instances sleep after 15 minutes idle (first connection takes ~30–60 s; the client's backoff covers it), Supabase free projects pause after a week without activity. Moving to paid plans needs no code change.

## Consequences

Two deploy targets to keep in sync: the web bundle must be compatible with the running server's protocol version (the `UPGRADE_REQUIRED` handshake covers mismatches).
