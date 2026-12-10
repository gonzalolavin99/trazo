import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ErrorReport } from './errors';
import { installErrorReporting, postReport } from './errors';

describe('client error reporting', () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
  });

  const target = () => {
    const listeners = new Map<string, (e: Event) => void>();
    return {
      listeners,
      location: { origin: 'https://app.test', pathname: '/b/abc', hash: '#edit=SECRET' },
      navigator: { userAgent: 'test-agent' },
      addEventListener: (type: string, l: (e: Event) => void) => listeners.set(type, l),
      removeEventListener: (type: string) => listeners.delete(type),
    };
  };

  it('reports errors and rejections without the URL fragment, once each, up to a cap', () => {
    const sent: ErrorReport[] = [];
    const t = target();
    stop = installErrorReporting({
      send: (r) => sent.push(r),
      release: 'abc123',
      max: 2,
      target: t as never,
    });
    const boom = new TypeError('x is undefined');
    t.listeners.get('error')?.({ error: boom, message: 'ignored' } as unknown as Event);
    t.listeners.get('error')?.({ error: boom, message: 'ignored' } as unknown as Event); // same
    t.listeners.get('unhandledrejection')?.({ reason: 'nope' } as unknown as Event);
    t.listeners.get('error')?.({ error: new Error('third') } as unknown as Event); // over the cap
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({
      message: 'TypeError: x is undefined',
      url: 'https://app.test/b/abc',
      release: 'abc123',
      userAgent: 'test-agent',
    });
    expect(sent[0]?.stack).toContain('x is undefined');
    expect(sent[1]).toMatchObject({ message: 'nope' });
    expect(JSON.stringify(sent)).not.toContain('SECRET');
    stop();
    expect(t.listeners.size).toBe(0);
  });

  it('posts a report with keepalive and swallows network failures', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    postReport(
      'https://api.test',
      fetchImpl,
    )({
      message: 'm',
      url: 'u',
      release: 'r',
      userAgent: 'a',
    });
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.test/api/client-errors',
      expect.objectContaining({ method: 'POST', keepalive: true }),
    );
  });
});
