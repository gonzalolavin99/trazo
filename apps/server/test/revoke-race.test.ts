/**
 * A hello that passed its token check just before the board's links changed
 * (or it was deleted) must not join afterwards with the old token.
 */
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as boards from '../src/boards';
import type { TrazoServer } from '../src/server';
import { createServer } from '../src/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

/** Runs between the token check and joining the room (see SyncServer.#hello). */
let midHello: (() => Promise<void>) | undefined;
vi.mock('../src/boards', async (importOriginal) => {
  const original = await importOriginal<typeof boards>();
  return {
    ...original,
    touchBoard: async (...args: Parameters<typeof original.touchBoard>) => {
      const hook = midHello;
      midHello = undefined;
      await hook?.();
      return original.touchBoard(...args);
    },
  };
});

const ORIGIN = 'http://localhost:5173';
let t: TestDb;
let server: TrazoServer;
let url: string;

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
  server = await createServer(
    { db: t.db, env: { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN } },
    { gc: false },
  );
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  url = `ws://127.0.0.1:${String((server.app.server.address() as AddressInfo).port)}/ws`;
});
afterAll(async () => {
  if (!hasTestDb) return;
  await server.app.close();
  await t.drop();
});

describe.skipIf(!hasTestDb)('revoking while a hello is in flight', () => {
  it.each([
    ['links changed', 'BAD_TOKEN', 4001],
    ['board deleted', 'BOARD_NOT_FOUND', 4004],
  ] as const)('%s: the late hello is refused', async (_name, code, close) => {
    const b = await boards.createBoard(t.db, 'race');
    // Someone is on the board, so its room is loaded.
    const first = await TestClient.connect(url, 'first');
    const welcome = first.next('welcome');
    first.hello(b.id, b.editToken);
    await welcome;
    first.next('error').catch(() => undefined);
    const loaded = server.sync.loadedRooms;

    midHello = () => server.sync.revoke(b.id, code);
    const late = await TestClient.connect(url, 'late');
    const error = late.next('error');
    late.hello(b.id, b.editToken);
    expect(await error).toMatchObject({ code });
    expect(await late.closed).toMatchObject({ code: close });
    expect(late.received.some((m) => m.type === 'welcome')).toBe(false);
    // A deleted board leaves memory and the late hello does not load it again.
    if (code === 'BOARD_NOT_FOUND') expect(server.sync.loadedRooms).toBe(loaded - 1);
    first.close();
  });
});
