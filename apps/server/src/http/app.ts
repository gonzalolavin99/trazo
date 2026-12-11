/**
 * HTTP API (docs/PLAN.md §7.1, §7.4): board creation and token checks, health.
 * The WebSocket endpoint is attached to the same server in TZ-13.
 */
import { timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from 'fastify';
import Fastify from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { authorize, createBoard, deleteBoard, rotateTokens } from '../boards';
import type { Db } from '../db';
import type { Env } from '../env';
import type { Rate, TrustProxy } from '../limits';
import { KeyedLimiter } from '../limits';
import type { Metrics } from '../metrics';

export interface AppDeps {
  readonly db: Db;
  readonly env: Pick<Env, 'ALLOWED_ORIGINS' | 'PUBLIC_WEB_URL'>;
  readonly logger?: FastifyServerOptions['logger'];
  /** Trust X-Forwarded-* from the hosting proxy (client IPs for logs and limits). */
  readonly trustProxy?: TrustProxy;
  /** Board creations allowed per client IP (PLAN §10); `false` turns the limit off. */
  readonly boardCreation?: Rate | false;
  /** Send `Strict-Transport-Security` (only behind HTTPS, i.e. in production). */
  readonly hsts?: boolean;
  readonly metrics?: Metrics;
  /**
   * Who may read `GET /metrics`: everyone (`open`, development), holders of a
   * bearer token, or nobody (`off`: the route does not exist).
   */
  readonly metricsAccess?: 'open' | 'off' | { readonly token: string };
  /** Client error reports accepted per IP (PLAN §15.3); `false` turns the limit off. */
  readonly clientErrors?: Rate | false;
  /** Days without use after which a board is deleted (told to clients); null: never. */
  readonly retentionDays?: number | null;
  /** Called after a board's links changed or it was deleted (to disconnect its sockets). */
  readonly onBoardRevoked?: (boardId: string, reason: 'rotated' | 'deleted') => Promise<void>;
}

/** 20 reports per minute per IP. */
export const DEFAULT_CLIENT_ERRORS: Rate = { perSecond: 20 / 60, burst: 20 };

/** What a web client reports when it hits an uncaught error. */
const clientErrorBody = z.strictObject({
  message: z.string().max(1000),
  stack: z.string().max(8000).optional(),
  url: z.string().max(2000).optional(),
  release: z.string().max(64).optional(),
  userAgent: z.string().max(512).optional(),
});

/** Tokens travel in URL fragments (`#edit=…`); keep them out of the logs. */
export function scrubTokens(text: string): string {
  return text.replace(/#(edit|view)=[A-Za-z0-9_-]+/g, '#$1=…');
}

/** 30 boards per hour per IP, 10 at once. */
export const DEFAULT_BOARD_CREATION: Rate = { perSecond: 30 / 3600, burst: 10 };

const createBoardBody = z
  .strictObject({ title: z.string().trim().max(200).default('') })
  .default({ title: '' });
const boardIdParam = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) });

type ApiError =
  | 'READ_ONLY'
  | 'BAD_REQUEST'
  | 'BAD_TOKEN'
  | 'BOARD_NOT_FOUND'
  | 'NOT_FOUND'
  | 'RATE_LIMIT'
  | 'INTERNAL';
const errorBody = (code: ApiError, message: string) => ({ error: { code, message } });

/** Builds share links; tokens live in the URL fragment, never sent to servers (ADR 0005). */
export function shareLinks(webUrl: string, boardId: string, editToken: string, viewToken: string) {
  const base = new URL(`/b/${boardId}`, webUrl).toString();
  return { editUrl: `${base}#edit=${editToken}`, viewUrl: `${base}#view=${viewToken}` };
}

/** Constant-time comparison of a presented token with the expected one. */
function tokenEquals(presented: string | undefined, expected: string): boolean {
  if (presented === undefined) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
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
  metrics,
  metricsAccess = 'open',
  clientErrors = DEFAULT_CLIENT_ERRORS,
  retentionDays = null,
  onBoardRevoked,
}: AppDeps): Promise<FastifyInstance> {
  const errorReports = clientErrors ? new KeyedLimiter(clientErrors) : undefined;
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
    // A hop count as a trust function (Fastify's types omit numbers): trust the
    // first n hops from the socket, as clientIp() does for WebSockets.
    trustProxy:
      typeof trustProxy === 'number'
        ? (_addr: string, hop: number) => hop < trustProxy
        : trustProxy,
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, origin === undefined || env.ALLOWED_ORIGINS.includes(origin));
    },
    methods: ['GET', 'POST', 'DELETE'],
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

  if (metrics && metricsAccess !== 'off') {
    const token = typeof metricsAccess === 'object' ? metricsAccess.token : undefined;
    app.get('/metrics', async (req, reply) => {
      if (token !== undefined && !tokenEquals(bearer(req.headers.authorization), token)) {
        return reply.code(401).send(errorBody('BAD_TOKEN', 'Missing or invalid bearer token'));
      }
      return reply
        .header('Content-Type', metrics.registry.contentType)
        .send(await metrics.registry.metrics());
    });
  }

  app.post('/api/client-errors', async (req, reply) => {
    if (errorReports && !errorReports.take(req.ip, Date.now())) {
      metrics?.rateLimited.inc({ kind: 'client_errors' });
      return reply.code(429).send(errorBody('RATE_LIMIT', 'Too many error reports'));
    }
    const body = clientErrorBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send(errorBody('BAD_REQUEST', 'Invalid report'));
    const { message, stack, url, release, userAgent } = body.data;
    metrics?.clientErrors.inc();
    req.log.warn(
      {
        clientError: {
          message: scrubTokens(message),
          ...(stack === undefined ? {} : { stack: scrubTokens(stack) }),
          ...(url === undefined ? {} : { url: scrubTokens(url) }),
          ...(release === undefined ? {} : { release }),
          ...(userAgent === undefined ? {} : { userAgent }),
        },
      },
      'client error',
    );
    return reply.code(204).send();
  });

  app.post('/api/boards', async (req, reply) => {
    if (creations && !creations.take(req.ip, Date.now())) {
      metrics?.rateLimited.inc({ kind: 'board_create' });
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

  /** Resolves `:id` and the bearer token, or sends the error and returns undefined. */
  async function access(req: FastifyRequest, reply: FastifyReply, need: 'view' | 'edit') {
    const params = boardIdParam.safeParse(req.params);
    if (!params.success) {
      await reply.code(404).send(errorBody('BOARD_NOT_FOUND', 'Board not found'));
      return undefined;
    }
    const token = bearer(req.headers.authorization);
    if (token === undefined) {
      await reply.code(401).send(errorBody('BAD_TOKEN', 'Missing bearer token'));
      return undefined;
    }
    const auth = await authorize(db, params.data.id, token);
    if (auth.status === 'not_found') {
      await reply.code(404).send(errorBody('BOARD_NOT_FOUND', 'Board not found'));
      return undefined;
    }
    if (auth.status === 'bad_token') {
      await reply.code(401).send(errorBody('BAD_TOKEN', 'Invalid token'));
      return undefined;
    }
    if (need === 'edit' && auth.role !== 'edit') {
      await reply.code(403).send(errorBody('READ_ONLY', 'This needs the edit link'));
      return undefined;
    }
    return { id: params.data.id, ...auth };
  }

  app.get('/api/boards/:id', async (req, reply) => {
    const board = await access(req, reply, 'view');
    if (!board) return reply;
    return {
      id: board.id,
      title: board.title,
      role: board.role,
      createdAt: board.createdAt.toISOString(),
      retentionDays,
    };
  });

  // Rotating the links (PLAN §7.4): the old edit and view links stop working.
  app.post('/api/boards/:id/rotate', async (req, reply) => {
    const board = await access(req, reply, 'edit');
    if (!board) return reply;
    const tokens = await rotateTokens(db, board.id);
    if (!tokens) return reply.code(404).send(errorBody('BOARD_NOT_FOUND', 'Board not found'));
    await onBoardRevoked?.(board.id, 'rotated');
    req.log.info({ board: board.id }, 'board links rotated');
    return {
      id: board.id,
      editToken: tokens.editToken,
      viewToken: tokens.viewToken,
      ...shareLinks(env.PUBLIC_WEB_URL, board.id, tokens.editToken, tokens.viewToken),
    };
  });

  app.delete('/api/boards/:id', async (req, reply) => {
    const board = await access(req, reply, 'edit');
    if (!board) return reply;
    await deleteBoard(db, board.id);
    await onBoardRevoked?.(board.id, 'deleted');
    metrics?.boardsDeleted.inc({ reason: 'owner' });
    req.log.info({ board: board.id }, 'board deleted');
    return reply.code(204).send();
  });

  return app;
}
