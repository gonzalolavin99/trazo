import { LIMITS, decodeClientMessage } from '@trazo/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEEPALIVE_MS, PEER_TTL_MS, PresenceSender, PresenceStore } from './presence';

const msg = (replicaId: string, fields: object = {}) =>
  ({
    type: 'presence',
    replicaId,
    name: replicaId.toUpperCase(),
    color: '#ff0000',
    ...fields,
  }) as const;

describe('PresenceStore', () => {
  it('merges partial updates, removes on leave, expires silent peers', () => {
    let now = 0;
    const store = new PresenceStore(() => now);
    const listener = vi.fn();
    store.subscribe(listener);
    store.handle(msg('a', { cursor: { x: 1, y: 2 }, selection: ['1@x'] }));
    store.handle(msg('a', { typing: '1@x' }));
    expect(store.getPeers().get('a')).toMatchObject({
      name: 'A',
      cursor: { x: 1, y: 2 },
      selection: ['1@x'],
      typing: '1@x',
    });
    store.handle(msg('a', { cursor: null }));
    expect(store.getPeers().get('a')?.cursor).toBeNull();
    store.handle(msg('b'));
    store.handle({ type: 'leave', replicaId: 'a' });
    expect([...store.getPeers().keys()]).toEqual(['b']);
    store.handle({ type: 'pong' });
    now = PEER_TTL_MS + 1;
    store.expire();
    expect(store.getPeers().size).toBe(0);
    expect(listener).toHaveBeenCalledTimes(6);
  });
});

describe('PresenceSender', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends at most 20 messages a second, with only what changed', () => {
    const send = vi.fn();
    const sender = new PresenceSender(send, () => Date.now());
    for (let i = 0; i < 100; i++) {
      sender.update({ cursor: { x: i, y: i } });
      vi.advanceTimersByTime(10); // a 100 Hz pointer
    }
    vi.advanceTimersByTime(100);
    expect(send.mock.calls.length).toBeGreaterThanOrEqual(19);
    expect(send.mock.calls.length).toBeLessThanOrEqual(21);
    expect(send).toHaveBeenNthCalledWith(1, {
      cursor: { x: 0, y: 0 },
      selection: [],
      typing: null,
    });
    expect(send).toHaveBeenLastCalledWith({ cursor: { x: 99, y: 99 } });
    send.mockClear();
    sender.update({ cursor: { x: 99, y: 99 } }); // nothing new
    vi.advanceTimersByTime(100);
    expect(send).not.toHaveBeenCalled();
  });

  it('shares at most LIMITS.maxSelection selected ids, which the server accepts', () => {
    const send = vi.fn();
    const sender = new PresenceSender(send, () => Date.now());
    const ids = Array.from({ length: LIMITS.maxSelection + 500 }, (_, i) => `${String(i + 1)}@a`);
    sender.update({ selection: ids });
    vi.advanceTimersByTime(100);
    const sent = send.mock.lastCall?.[0] as { selection: string[] };
    expect(sent.selection).toEqual(ids.slice(0, LIMITS.maxSelection));
    expect(decodeClientMessage(JSON.stringify({ type: 'presence', ...sent })).ok).toBe(true);
  });

  it('re-sends everything as a keepalive and after reconnecting', () => {
    const send = vi.fn();
    const sender = new PresenceSender(send, () => Date.now());
    sender.start();
    sender.update({ selection: ['1@a'] });
    vi.advanceTimersByTime(50);
    send.mockClear();
    vi.advanceTimersByTime(KEEPALIVE_MS);
    expect(send).toHaveBeenCalledWith({ cursor: null, selection: ['1@a'], typing: null });
    sender.resend();
    expect(send).toHaveBeenCalledTimes(2);
    sender.stop();
  });
});
