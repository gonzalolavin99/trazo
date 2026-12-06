import { beforeEach, describe, expect, it } from 'vitest';
import { loadLinks, parseFragment, rememberLinks, resolveAccess } from './access';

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

  it('never downgrades a stored edit token to view', () => {
    history.replaceState(null, '', '/b/board_123#edit=E');
    resolveAccess('board_123', location, localStorage);
    history.replaceState(null, '', '/b/board_123#view=V');
    expect(resolveAccess('board_123', location, localStorage)).toEqual({
      role: 'edit',
      token: 'E',
    });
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
