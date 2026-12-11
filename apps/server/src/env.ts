/**
 * Configuration, validated at boot (docs/PLAN.md §7.1). The process refuses to
 * start with an invalid config instead of failing later at runtime.
 */
import { z } from 'zod';

const list = z
  .string()
  .transform((s) =>
    s
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url()));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(0).max(65535).default(8787),
    ALLOWED_ORIGINS: list.default([]),
    PUBLIC_WEB_URL: z.url().default('http://localhost:5173'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /**
     * TLS to Postgres: `off` (local), `require` (encrypted, e.g. Supabase pooler),
     * `verify` (encrypted + certificate checked against DATABASE_CA_CERT).
     */
    DATABASE_SSL: z.enum(['off', 'require', 'verify']).default('off'),
    /** PEM of the database CA (Supabase: Project Settings → Database → SSL). */
    DATABASE_CA_CERT: z.string().optional(),
    /** Run pending migrations at boot (single-instance deploys, ADR 0004). */
    MIGRATE_ON_BOOT: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /** Tombstone GC and compaction (PLAN §7.3); `false` disables it (RUNBOOK). */
    GC_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Days without contact after which a replica is dead and GC stops waiting for it. */
    GC_REPLICA_TTL_DAYS: z.coerce.number().positive().default(30),
    /** Days a delete (and a persisted op) is kept before it may be purged. */
    GC_TOMBSTONE_TTL_DAYS: z.coerce.number().positive().default(7),
    GC_INTERVAL_MINUTES: z.coerce.number().positive().default(60),
    /** Behind a reverse proxy (Render, Fly…): trust X-Forwarded-* headers. */
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * How many proxies sit in front of the server (with TRUST_PROXY): the
     * client IP is that many X-Forwarded-For entries from the right. Unset:
     * the left-most entry, which clients can forge (per-IP limits leak).
     */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(1).max(10).optional(),
    /** Per-connection and per-IP rate limits (PLAN §10); `false` disables them. */
    RATE_LIMIT_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Concurrent WebSocket connections allowed from one client IP. */
    WS_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().positive().default(32),
    /** Boards one client IP may create per hour. */
    BOARD_CREATES_PER_HOUR: z.coerce.number().positive().default(30),
    /** Boards nobody opened for this many days are deleted (PLAN §10); 0 keeps them. */
    BOARD_RETENTION_DAYS: z.coerce.number().int().min(0).default(180),
    /**
     * Bearer token for `GET /metrics`. Unset: open in development, off in
     * production. Letters, digits, `-` and `_`, at least 24 characters.
     */
    METRICS_TOKEN: z
      .string()
      .regex(/^[A-Za-z0-9_-]{24,128}$/, 'use 24–128 letters, digits, - or _')
      .optional(),
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.ALLOWED_ORIGINS.length > 0, {
    error: 'production needs ALLOWED_ORIGINS (the web app origins)',
    path: ['ALLOWED_ORIGINS'],
  })
  .refine((e) => e.DATABASE_SSL !== 'verify' || e.DATABASE_CA_CERT, {
    error: 'DATABASE_SSL=verify needs DATABASE_CA_CERT',
    path: ['DATABASE_CA_CERT'],
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  return result.data;
}
