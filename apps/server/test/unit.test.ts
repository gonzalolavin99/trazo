import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/env';
import { shareLinks } from '../src/http/app';
import { generateBoardId, generateToken, hashToken, tokenMatches } from '../src/tokens';

describe('env', () => {
  it('applies defaults and parses lists', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgres://u:p@h/db',
      ALLOWED_ORIGINS: 'http://a.test, https://b.test',
    });
    expect(env).toMatchObject({ PORT: 8787, HOST: '0.0.0.0', LOG_LEVEL: 'info' });
    expect(env.ALLOWED_ORIGINS).toEqual(['http://a.test', 'https://b.test']);
  });

  it('parses rate limits and requires allowed origins in production', () => {
    const env = loadEnv({ DATABASE_URL: 'postgres://u:p@h/db', RATE_LIMIT_ENABLED: 'false' });
    expect(env).toMatchObject({
      RATE_LIMIT_ENABLED: false,
      WS_MAX_CONNECTIONS_PER_IP: 32,
      BOARD_CREATES_PER_HOUR: 30,
      BOARD_RETENTION_DAYS: 180,
    });
    expect(() => loadEnv({ DATABASE_URL: 'postgres://h/db', NODE_ENV: 'production' })).toThrow(
      /ALLOWED_ORIGINS/,
    );
    expect(
      loadEnv({
        DATABASE_URL: 'postgres://h/db',
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'https://app.test',
      }).ALLOWED_ORIGINS,
    ).toEqual(['https://app.test']);
  });

  it('parses the number of trusted proxies', () => {
    expect(loadEnv({ DATABASE_URL: 'postgres://h/db' }).TRUST_PROXY_HOPS).toBeUndefined();
    expect(
      loadEnv({ DATABASE_URL: 'postgres://h/db', TRUST_PROXY: 'true', TRUST_PROXY_HOPS: '2' })
        .TRUST_PROXY_HOPS,
    ).toBe(2);
    expect(() => loadEnv({ DATABASE_URL: 'postgres://h/db', TRUST_PROXY_HOPS: '0' })).toThrow(
      /TRUST_PROXY_HOPS/,
    );
  });

  it('validates the metrics token', () => {
    expect(loadEnv({ DATABASE_URL: 'postgres://h/db' }).METRICS_TOKEN).toBeUndefined();
    const token = 'a'.repeat(24);
    expect(loadEnv({ DATABASE_URL: 'postgres://h/db', METRICS_TOKEN: token }).METRICS_TOKEN).toBe(
      token,
    );
    expect(() => loadEnv({ DATABASE_URL: 'postgres://h/db', METRICS_TOKEN: 'short' })).toThrow(
      /METRICS_TOKEN/,
    );
  });

  it('parses TLS and boot flags', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgres://u:p@h/db',
      DATABASE_SSL: 'require',
      MIGRATE_ON_BOOT: 'true',
      TRUST_PROXY: 'true',
    });
    expect(env).toMatchObject({
      DATABASE_SSL: 'require',
      MIGRATE_ON_BOOT: true,
      TRUST_PROXY: true,
    });
    expect(() => loadEnv({ DATABASE_URL: 'postgres://h/db', DATABASE_SSL: 'verify' })).toThrow(
      /DATABASE_CA_CERT/,
    );
  });

  it('refuses to start with an invalid config, listing every problem', () => {
    expect(() => loadEnv({ DATABASE_URL: 'mysql://x', PORT: 'abc' })).toThrow(
      /DATABASE_URL[\s\S]*PORT/,
    );
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });
});

describe('tokens', () => {
  it('are 128-bit base64url values, unique, compared by hash', () => {
    const token = generateToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(generateToken()).not.toBe(token);
    expect(generateBoardId()).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const hash = hashToken(token);
    expect(hash).toHaveLength(32);
    expect(tokenMatches(token, hash)).toBe(true);
    expect(tokenMatches(`${token}x`, hash)).toBe(false);
    expect(tokenMatches(token, hash.subarray(0, 16))).toBe(false);
  });

  it('builds share links with the token in the fragment', () => {
    expect(shareLinks('https://trazo.app', 'b1234567', 'E', 'V')).toEqual({
      editUrl: 'https://trazo.app/b/b1234567#edit=E',
      viewUrl: 'https://trazo.app/b/b1234567#view=V',
    });
  });
});
