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
import type { Rate } from '../limits';
import { KeyedLimiter } from '../limits';

export interface AppDeps {
  readonly db: Db;
  readonly env: Pick<Env, 'ALLOWED_ORIGINS' | 'PUBLIC_WEB_URL'>;
  readonly logger?: FastifyServerOptions['logger'];
  /** Trust X-Forwarded-* from the hosting proxy (client IPs for logs and limits). */
  readonly trustProxy?: boolean;
  /** Board creations allowed per client IP (PLAN §10); `false` turns the limit off. */
  readonly boardCreation?: Rate | false;
  /** Send `Strict-Transport-Security` (only behind HTTPS, i.e. in production). */
  readonly hsts?: boolean;
}

/** 30 boards per hour per IP, 10 at once. */
export const DEFAULT_BOARD_CREATION: Rate = { perSecond: 30 / 3600, burst: 10 };

const createBoardBody = z
  .strictObject({ title: z.string().trim().max(200).default('') })
  .default({ title: '' });
const boardIdParam = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) });

type ApiError =
  'BAD_REQUEST' | 'BAD_TOKEN' | 'BOARD_NOT_FOUND' | 'NOT_FOUND' | 'RATE_LIMIT' | 'INTERNAL';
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
  boardCreation = DEFAULT_BOARD_CREATION,
  hsts = false,
}: AppDeps): Promise<FastifyInstance> {
  const creations = boardCreation ? new KeyedLimiter(boardCreation) : undefined;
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

  // The API only serves JSON: nothing may load, frame or run from it (PLAN §10).
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    reply.header('Cache-Control', 'no-store');
    if (hsts) reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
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
    if (creations && !creations.take(req.ip, Date.now())) {
      req.log.warn({ ip: req.ip }, 'board creation rate limit');
      return reply
        .code(429)
        .header('Retry-After', String(creations.retryAfterSeconds()))
        .send(errorBody('RATE_LIMIT', 'Too many boards created; try again later'));
    }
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
