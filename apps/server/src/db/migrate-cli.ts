import { loadEnv } from '../env';
import { createDb, migrateToLatest } from './index';

const env = loadEnv();
const db = createDb(env.DATABASE_URL, { max: 1 });
try {
  const applied = await migrateToLatest(db);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
} finally {
  await db.destroy();
}
