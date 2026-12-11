# Runbook

## Topology

```
browser ──https──> Vercel (static web, apps/web)
   └──wss/https──> Render "trazo-sync" (apps/server, Docker) ──TLS──> Supabase Postgres
```

## First-time setup

1. **Supabase**: create a project in the region next to Render's (`render.yaml` uses `ohio`, next to Supabase _us-east-2_), and turn off its Data API (trazo does not use it; with it on, new tables are exposed to the public key). In _Connect → Session pooler_ copy the URI (`postgres://postgres.<ref>:<password>@aws-…pooler.supabase.com:5432/postgres`).
2. **Render**: _New → Blueprint_ → repository `trazo` → it reads `render.yaml`. Paste the URI into `DATABASE_URL` → _Apply_. Migrations run on boot. Check `https://<service>.onrender.com/readyz`.
3. **Vercel**: project `trazo` (root `apps/web`) is linked to GitHub. Set `VITE_API_URL=https://<service>.onrender.com` and `VITE_SYNC_URL=wss://<service>.onrender.com/ws` for Production and Preview, then redeploy.
4. **Render env**: `ALLOWED_ORIGINS` must list the Vercel production domain (comma-separated); `PUBLIC_WEB_URL` is the domain used in share links.

## Environment variables (server)

| Name                                                                    | Production value       | Purpose                                                                                                                                               |
| ----------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                          | secret, set in Render  | Postgres connection                                                                                                                                   |
| `DATABASE_SSL`                                                          | `require`              | TLS to the pooler (`verify` + `DATABASE_CA_CERT` for full verification)                                                                               |
| `MIGRATE_ON_BOOT`                                                       | `true`                 | Apply pending migrations before listening                                                                                                             |
| `TRUST_PROXY`                                                           | `true`                 | Real client IPs behind Render's proxy                                                                                                                 |
| `TRUST_PROXY_HOPS`                                                      | unset (see below)      | Proxies in front of the server: the client IP is that many `X-Forwarded-For` entries from the right. Unset = left-most entry, which clients can forge |
| `ALLOWED_ORIGINS`                                                       | web origins            | WebSocket/CORS allow-list                                                                                                                             |
| `PUBLIC_WEB_URL`                                                        | web origin             | Base of the share links                                                                                                                               |
| `GC_ENABLED`                                                            | `true` (default)       | Tombstone GC + compaction (MR-14); `false` turns it off                                                                                               |
| `GC_REPLICA_TTL_DAYS` / `GC_TOMBSTONE_TTL_DAYS` / `GC_INTERVAL_MINUTES` | 30 / 7 / 60 (defaults) | When a replica counts as dead; how old a delete must be; how often loaded boards are collected                                                        |
| `RATE_LIMIT_ENABLED`                                                    | `true` (default)       | Per-connection and per-IP limits (docs/PROTOCOL.md § Limits)                                                                                          |
| `WS_MAX_CONNECTIONS_PER_IP` / `BOARD_CREATES_PER_HOUR`                  | 32 / 30 (defaults)     | Concurrent sockets and board creations allowed per client IP                                                                                          |
| `BOARD_RETENTION_DAYS`                                                  | 180 (default)          | Boards nobody opens for this long are deleted (every 6 h); `0` keeps them forever                                                                     |
| `METRICS_TOKEN`                                                         | optional secret        | Bearer token for `GET /metrics`; unset in production means `/metrics` is off                                                                          |

## Operations

- **Deploy**: push to `main`. Vercel and Render both auto-deploy.
- **Rollback**: Vercel → _Deployments → Promote_ a previous one; Render → _Events → Rollback_. Migrations are forward-only and additive, so the previous server version keeps working.
- **Health**: `/healthz` (process up), `/readyz` (database reachable).
- **Backups**: Supabase daily backups (paid plans add PITR). Manual dump: `pg_dump "$DATABASE_URL" -Fc > trazo.dump`.
- **GC**: logged as `gc` with `purged` / `compacted` counts. If a GC bug is suspected, set `GC_ENABLED=false` and restart: nothing else depends on it, and purged shapes stay purged (they were already deleted).
- **Rate limits**: hits are logged as `connection over its rate limit` (WebSocket), `too many websocket connections from one address` and `board creation rate limit` (HTTP). Behind a proxy the client IP comes from `X-Forwarded-For` (`TRUST_PROXY=true`). Without `TRUST_PROXY_HOPS` it is the left-most entry, which a client can forge, so per-IP limits can be dodged. Render does not document how many proxies it puts in front of a service (community reports mention Cloudflare plus its own load balancer, and disagree), and a count that is too high or too low makes every client share one IP, which the per-IP cap would then block. So production leaves it unset: the per-connection token buckets still apply, only the per-IP caps can be dodged. To set it, send a request with a forged `X-Forwarded-For: 1.2.3.4`, set `TRUST_PROXY_HOPS=1` and check the `ip` in the logs: your real address means keep it; a proxy address means raise it by one; `1.2.3.4` means the count is too high.
- **Metrics** (`GET /metrics`, Prometheus text): `trazo_ws_connections`, `trazo_boards_loaded`, `trazo_ops_received_total` / `trazo_ops_sent_total` (ops/s with `rate()`), `trazo_persist_seconds` and `trazo_apply_seconds` (histograms), `trazo_gc_purged_shapes_total`, `trazo_rate_limited_total{kind}`, `trazo_sync_errors_total{code}`, `trazo_client_errors_total`, plus Node process metrics (`trazo_process_*`, `trazo_nodejs_*`). In production set `METRICS_TOKEN` (24+ chars of `A-Z a-z 0-9 - _`) in Render to turn it on, and scrape with `Authorization: Bearer <token>`.
  - Alerts (PLAN §15.3): `/readyz` failing for 2 min (Render's health check restarts the service); persist p95 over 200 ms: `histogram_quantile(0.95, rate(trazo_persist_seconds_bucket[5m])) > 0.2`; error rate over 1 %: `rate(trazo_sync_errors_total[5m]) / rate(trazo_ops_received_total[5m]) > 0.01`.
- **Client errors**: uncaught errors in the web app are posted to `POST /api/client-errors` and logged as `client error` with message, stack, page URL (without the `#` fragment, so no token), release (commit) and user agent; at most 5 per page load and 20 per minute per IP.
- **Board links and deletion**: an editor can change a board's links (Share → Change links…; `POST /api/boards/:id/rotate`) or delete it (`DELETE /api/boards/:id`), both with the edit token as bearer. Everyone connected is disconnected (`BAD_TOKEN` / `BOARD_NOT_FOUND`). If someone leaks a link and the owner lost the edit link, rotate by hand: there is no admin endpoint; generate tokens in a script with `rotateTokens(db, id)` (`apps/server/src/boards.ts`).
- **Rotating the DB password**: reset it in Supabase, update `DATABASE_URL` in Render; the service restarts.
