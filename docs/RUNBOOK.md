# Runbook

## Topology

```
browser ──https──> Vercel (static web, apps/web)
   └──wss/https──> Render "trazo-sync" (apps/server, Docker) ──TLS──> Supabase Postgres
```

## First-time setup

1. **Supabase**: create a project (region close to Render's `oregon`, e.g. _West US_). In _Connect → Session pooler_ copy the URI (`postgres://postgres.<ref>:<password>@aws-…pooler.supabase.com:5432/postgres`).
2. **Render**: _New → Blueprint_ → repository `trazo` → it reads `render.yaml`. Paste the URI into `DATABASE_URL` → _Apply_. Migrations run on boot. Check `https://<service>.onrender.com/readyz`.
3. **Vercel**: project `trazo` (root `apps/web`) is linked to GitHub. Set `VITE_API_URL=https://<service>.onrender.com` and `VITE_SYNC_URL=wss://<service>.onrender.com/ws` for Production and Preview, then redeploy.
4. **Render env**: `ALLOWED_ORIGINS` must list the Vercel production domain (comma-separated); `PUBLIC_WEB_URL` is the domain used in share links.

## Environment variables (server)

| Name              | Production value      | Purpose                                                                 |
| ----------------- | --------------------- | ----------------------------------------------------------------------- |
| `DATABASE_URL`    | secret, set in Render | Postgres connection                                                     |
| `DATABASE_SSL`    | `require`             | TLS to the pooler (`verify` + `DATABASE_CA_CERT` for full verification) |
| `MIGRATE_ON_BOOT` | `true`                | Apply pending migrations before listening                               |
| `TRUST_PROXY`     | `true`                | Real client IPs behind Render's proxy                                   |
| `ALLOWED_ORIGINS` | web origins           | WebSocket/CORS allow-list                                               |
| `PUBLIC_WEB_URL`  | web origin            | Base of the share links                                                 |

## Operations

- **Deploy**: push to `main`. Vercel and Render both auto-deploy.
- **Rollback**: Vercel → _Deployments → Promote_ a previous one; Render → _Events → Rollback_. Migrations are forward-only and additive, so the previous server version keeps working.
- **Health**: `/healthz` (process up), `/readyz` (database reachable).
- **Backups**: Supabase daily backups (paid plans add PITR). Manual dump: `pg_dump "$DATABASE_URL" -Fc > trazo.dump`.
- **Rotating the DB password**: reset it in Supabase, update `DATABASE_URL` in Render; the service restarts.
