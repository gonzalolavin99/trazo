/** HTTP API + WebSocket sync on one server. */
import type { FastifyInstance } from 'fastify';
import type { AppDeps } from './http/app';
import { buildApp } from './http/app';
import { Metrics } from './metrics';
import type { SyncOptions } from './sync/server';
import { SyncServer } from './sync/server';

export interface TrazoServer {
  readonly app: FastifyInstance;
  readonly sync: SyncServer;
}

export async function createServer(
  deps: AppDeps,
  syncOptions: Partial<
    Omit<SyncOptions, 'db' | 'log' | 'allowedOrigins' | 'trustProxy' | 'metrics'>
  > = {},
): Promise<TrazoServer> {
  const metrics = deps.metrics ?? new Metrics();
  // The sync server is made after the app; the callback only runs on requests.
  const ref: { sync?: SyncServer } = {};
  const retention = syncOptions.retention;
  const app = await buildApp({
    ...deps,
    metrics,
    retentionDays: retention ? Math.round(retention.inactiveMs / 86_400_000) : null,
    onBoardRevoked: async (boardId, reason) => {
      await ref.sync?.revoke(boardId, reason === 'deleted' ? 'BOARD_NOT_FOUND' : 'BAD_TOKEN');
    },
  });
  const sync = new SyncServer({
    ...syncOptions,
    metrics,
    db: deps.db,
    allowedOrigins: deps.env.ALLOWED_ORIGINS,
    trustProxy: deps.trustProxy ?? false,
    log: app.log,
  });
  ref.sync = sync;
  sync.attach(app.server);
  // Close WebSockets first, or the HTTP server would wait for them forever.
  app.addHook('preClose', async () => {
    await sync.close();
  });
  return { app, sync };
}
