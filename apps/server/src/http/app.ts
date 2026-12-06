/**
 * HTTP API (docs/PLAN.md §7.1, §7.4): board creation and token checks, health.
 * The WebSocket endpoint is attached to the same server in TZ-13.
 */
import cors from '@fastify/cors';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import Fastify from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { authorize, createBoard } from '../boards';
import type { Db } from '../db';
import type { Env } from '../env';

export interface AppDeps {
  readonly db: Db;
  readonly env: Pick<Env, 'ALLOWED_ORIGINS' | 'PUBLIC_WEB_URL'>;
  readonly logger?: FastifyServerOptions['logger'];
  /** Trust X-Forwarded-* from the hosting proxy (client IPs for logs and limits). */
  readonly trustProxy?: boolean;
}

const createBoardBody = z
  .strictObject({ title: z.string().trim().max(200).default('') })
  .default({ title: '' });
const boardIdParam = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) });

type ApiError = 'BAD_REQUEST' | 'BAD_TOKEN' | 'BOARD_NOT_FOUND' | 'NOT_FOUND' | 'INTERNAL';
const errorBody = (code: ApiError, message: string) => ({ error: { code, message } });

/** Builds share links; tokens live in the URL fragment, never sent to servers (ADR 0005). */
export function shareLinks(webUrl: string, boardId: string, editToken: string, viewToken: string) {
  const base = new URL(`/b/${boardId}`, webUrl).toString();
  return { editUrl: `${base}#edit=${editToken}`, viewUrl: `${base}#view=${viewToken}` };
}

function bearer(header: string | undefined): string | undefined {
  const match = header?.match(/^Bearer ([A-Za-z0-9_-]{1,128})$/);
  return match?.[1];
}

export async function buildApp({
  db,
  env,
  logger = false,
  trustProxy = false,
}: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      logger === false
        ? false
        : {
            ...(typeof logger === 'object' ? logger : {}),
            // Tokens must never reach the logs (PLAN §15.3).
            redact: ['req.headers.authorization', 'req.headers.cookie'],
          },
    bodyLimit: 16 * 1024,
    trustProxy,
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, origin === undefined || env.ALLOWED_ORIGINS.includes(origin));
    },
    methods: ['GET', 'POST'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send(errorBody('NOT_FOUND', 'Not found')),
  );
  app.setErrorHandler((error, req, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) {
      req.log.error(error);
      return reply.code(status).send(errorBody('INTERNAL', 'Internal error'));
    }
    const message = error instanceof Error ? error.message : 'Bad request';
    return reply.code(status).send(errorBody('BAD_REQUEST', message));
  });

  app.get('/healthz', () => ({ status: 'ok' }));

  app.get('/readyz', async (_req, reply) => {
    try {
      await sql`select 1`.execute(db);
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.post('/api/boards', async (req, reply) => {
    const body = createBoardBody.safeParse(req.body ?? undefined);
    if (!body.success) {
      return reply
        .code(400)
        .send(errorBody('BAD_REQUEST', body.error.issues[0]?.message ?? 'Invalid body'));
    }
    const board = await createBoard(db, body.data.title);
    return reply.code(201).send({
      id: board.id,
      title: board.title,
      createdAt: board.createdAt.toISOString(),
      editToken: board.editToken,
      viewToken: board.viewToken,
      ...shareLinks(env.PUBLIC_WEB_URL, board.id, board.editToken, board.viewToken),
    });
  });

  app.get('/api/boards/:id', async (req, reply) => {
    const params = boardIdParam.safeParse(req.params);
    if (!params.success)
      return reply.code(404).send(errorBody('BOARD_NOT_FOUND', 'Board not found'));
    const token = bearer(req.headers.authorization);
    if (token === undefined)
      return reply.code(401).send(errorBody('BAD_TOKEN', 'Missing bearer token'));
    const auth = await authorize(db, params.data.id, token);
    if (auth.status === 'not_found')
      return reply.code(404).send(errorBody('BOARD_NOT_FOUND', 'Board not found'));
    if (auth.status === 'bad_token')
      return reply.code(401).send(errorBody('BAD_TOKEN', 'Invalid token'));
    return {
      id: params.data.id,
      title: auth.title,
      role: auth.role,
      createdAt: auth.createdAt.toISOString(),
    };
  });

  return app;
}
