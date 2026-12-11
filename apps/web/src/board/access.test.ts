import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetAccess,
  linkFor,
  loadLinks,
  parseFragment,
  rememberLinks,
  resolveAccess,
  storeAccess,
} from './access';

describe('access tokens', () => {
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '/b/board_123');
  });

  it('parses edit and view fragments and rejects junk', () => {
    expect(parseFragment('#edit=abc_-1')).toEqual({ role: 'edit', token: 'abc_-1' });
    expect(parseFragment('#view=xyz')).toEqual({ role: 'view', token: 'xyz' });
    expect(parseFragment('#edit=<script>')).toBeUndefined();
    expect(parseFragment('')).toBeUndefined();
  });

  it('stores the token and removes it from the address bar', () => {
    history.replaceState(null, '', '/b/board_123#edit=tok');
    expect(resolveAccess('board_123', location, localStorage)).toEqual({
      role: 'edit',
      token: 'tok',
    });
    expect(location.hash).toBe('');
    expect(resolveAccess('board_123', location, localStorage)).toEqual({
      role: 'edit',
      token: 'tok',
    });
    expect(resolveAccess('other_board', location, localStorage)).toBeUndefined();
  });

  it('takes a new edit link over the stored one (after the links were changed)', () => {
    history.replaceState(null, '', '/b/board_123#edit=OLD');
    resolveAccess('board_123', location, localStorage);
    history.replaceState(null, '', '/b/board_123#edit=NEW');
    expect(resolveAccess('board_123', location, localStorage)).toEqual({
      role: 'edit',
      token: 'NEW',
    });
    expect(resolveAccess('board_123', location, localStorage)?.token).toBe('NEW');
  });

  it('stores, forgets and builds links from a token', () => {
    storeAccess('board_123', { role: 'edit', token: 'T' }, localStorage);
    rememberLinks('board_123', { editUrl: 'e', viewUrl: 'v' }, localStorage);
    expect(resolveAccess('board_123', location, localStorage)).toEqual({
      role: 'edit',
      token: 'T',
    });
    expect(linkFor('https://app.test', 'board_123', { role: 'view', token: 'V' })).toBe(
      'https://app.test/b/board_123#view=V',
    );
    forgetAccess('board_123', localStorage);
    expect(resolveAccess('board_123', location, localStorage)).toBeUndefined();
    expect(loadLinks('board_123', localStorage)).toBeUndefined();
  });

  it('never downgrades a stored edit token to view', () => {
    history.replaceState(null, '', '/b/board_123#edit=E');
    resolveAccess('board_123', location, localStorage);
    history.replaceState(null, '', '/b/board_123#view=V');
    // …but keeps the view token, in case the edit link was changed since.
    const expected = { role: 'edit', token: 'E', fallback: { role: 'view', token: 'V' } };
    expect(resolveAccess('board_123', location, localStorage)).toEqual(expected);
    expect(resolveAccess('board_123', location, localStorage)).toEqual(expected); // stored
  });

  it('ignores corrupted storage', () => {
    localStorage.setItem('trazo:access:board_123', '{bad');
    expect(resolveAccess('board_123', location, localStorage)).toBeUndefined();
    localStorage.setItem('trazo:access:board_123', JSON.stringify({ role: 'admin', token: 'x' }));
    expect(resolveAccess('board_123', location, localStorage)).toBeUndefined();
  });

  it('remembers share links of boards created here', () => {
    rememberLinks('b1', { editUrl: 'e', viewUrl: 'v' }, localStorage);
    expect(loadLinks('b1', localStorage)).toEqual({ editUrl: 'e', viewUrl: 'v' });
    expect(loadLinks('b2', localStorage)).toBeUndefined();
    localStorage.setItem('trazo:links:b3', '{');
    expect(loadLinks('b3', localStorage)).toBeUndefined();
  });
});
