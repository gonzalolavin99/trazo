/** Server entry point. */
import { createDb, migrateToLatest } from './db';
import { loadEnv } from './env';
import { DEFAULT_CONNECTION_RATES } from './limits';
import { createServer } from './server';

const env = loadEnv();
const db = createDb(env.DATABASE_URL, { ssl: env.DATABASE_SSL, caCert: env.DATABASE_CA_CERT });
const DAY_MS = 24 * 60 * 60 * 1000;
const { app } = await createServer(
  {
    db,
    env,
    logger: { level: env.LOG_LEVEL },
    trustProxy: env.TRUST_PROXY ? (env.TRUST_PROXY_HOPS ?? true) : false,
    hsts: env.NODE_ENV === 'production',
    metricsAccess: env.METRICS_TOKEN
      ? { token: env.METRICS_TOKEN }
      : env.NODE_ENV === 'production'
        ? 'off'
        : 'open',
    boardCreation: env.RATE_LIMIT_ENABLED && {
      perSecond: env.BOARD_CREATES_PER_HOUR / 3600,
      burst: Math.max(1, Math.min(10, env.BOARD_CREATES_PER_HOUR)),
    },
  },
  {
    rates: env.RATE_LIMIT_ENABLED ? DEFAULT_CONNECTION_RATES : false,
    maxConnectionsPerIp: env.RATE_LIMIT_ENABLED ? env.WS_MAX_CONNECTIONS_PER_IP : Infinity,
    retention: env.BOARD_RETENTION_DAYS > 0 && {
      inactiveMs: env.BOARD_RETENTION_DAYS * DAY_MS,
      intervalMs: 6 * 60 * 60 * 1000,
    },
    gc: env.GC_ENABLED && {
      intervalMs: env.GC_INTERVAL_MINUTES * 60_000,
      replicaTtlMs: env.GC_REPLICA_TTL_DAYS * DAY_MS,
      tombstoneTtlMs: env.GC_TOMBSTONE_TTL_DAYS * DAY_MS,
    },
  },
);

if (env.MIGRATE_ON_BOOT) {
  const applied = await migrateToLatest(db);
  app.log.info({ applied }, 'migrations');
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: env.HOST, port: env.PORT });
