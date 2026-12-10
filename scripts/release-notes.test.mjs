import { describe, expect, it } from 'vitest';
import { parseCommit, renderNotes } from './release-notes.mjs';

const c = (subject, body = '', hash = 'a'.repeat(40)) => ({ hash, subject, body });

describe('release notes', () => {
  it('parses conventional commit headers', () => {
    expect(parseCommit(c('feat(web): share panel (TZ-35)'))).toMatchObject({
      type: 'feat',
      scope: 'web',
      subject: 'share panel (TZ-35)',
      breaking: false,
    });
    expect(parseCommit(c('fix!: drop protocol 1'))).toMatchObject({ type: 'fix', breaking: true });
    expect(
      parseCommit(c('feat: x', 'Some text\n\nBREAKING CHANGE: new wire format'))?.breaking,
    ).toBe(true);
    expect(parseCommit(c('Merge branch main'))).toBeNull();
  });

  it('groups by type, breaking changes first, and leaves out chores', () => {
    const notes = renderNotes(
      [
        c('feat(server): metrics', '', '1'.repeat(40)),
        c('fix: limits', '', '2'.repeat(40)),
        c('chore: bump deps', '', '3'.repeat(40)),
        c('perf(crdt)!: new snapshot format', '', '4'.repeat(40)),
        c('ci: e2e job', '', '5'.repeat(40)),
      ],
      { version: 'v0.1.0', date: '2026-12-10', repoUrl: 'https://github.com/o/r' },
    );
    expect(notes).toBe(
      [
        '## v0.1.0 — 2026-12-10',
        '',
        '### Breaking changes',
        '',
        '- **crdt:** new snapshot format ([4444444](https://github.com/o/r/commit/4444444444444444444444444444444444444444))',
        '',
        '### Features',
        '',
        '- **server:** metrics ([1111111](https://github.com/o/r/commit/1111111111111111111111111111111111111111))',
        '',
        '### Fixes',
        '',
        '- limits ([2222222](https://github.com/o/r/commit/2222222222222222222222222222222222222222))',
        '',
        '### Performance',
        '',
        '- **crdt:** new snapshot format ([4444444](https://github.com/o/r/commit/4444444444444444444444444444444444444444))',
        '',
        '### Build and CI',
        '',
        '- e2e job ([5555555](https://github.com/o/r/commit/5555555555555555555555555555555555555555))',
        '',
      ].join('\n'),
    );
    expect(renderNotes([c('chore: x')], { version: 'v1', date: 'd', repoUrl: 'u' })).toContain(
      'No notable changes.',
    );
  });
});
