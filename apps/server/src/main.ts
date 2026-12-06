/** Server entry point. */
import { createDb } from './db';
import { loadEnv } from './env';
import { buildApp } from './http/app';

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const app = await buildApp({ db, env, logger: { level: env.LOG_LEVEL } });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: env.HOST, port: env.PORT });
