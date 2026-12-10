import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from './serviceWorker';

describe('service worker registration', () => {
  it('registers /sw.js with the release, so each release gets its own cache', () => {
    const register = vi.fn().mockResolvedValue({});
    registerServiceWorker('abc 123', { serviceWorker: { register } });
    expect(register).toHaveBeenCalledWith('/sw.js?v=abc%20123', { scope: '/' });
  });

  it('does nothing without service workers and survives a failed registration', async () => {
    expect(() => {
      registerServiceWorker('x', {});
    }).not.toThrow();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    registerServiceWorker('x', {
      serviceWorker: { register: () => Promise.reject(new Error('no')) },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
