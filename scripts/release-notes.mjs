#!/usr/bin/env node
/**
 * Release notes from conventional commits (TZ-38, PLAN §15.2).
 *
 *   node scripts/release-notes.mjs v0.1.0 > notes.md
 *
 * Takes the commits between the previous `v*` tag (or the first commit) and
 * the given tag (or HEAD), and groups them by type. Breaking changes (`!` or a
 * `BREAKING CHANGE:` footer) get their own section.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** Section titles, in order; types not listed here are left out of the notes. */
export const SECTIONS = [
  ['feat', 'Features'],
  ['fix', 'Fixes'],
  ['perf', 'Performance'],
  ['security', 'Security'],
  ['docs', 'Documentation'],
  ['test', 'Tests'],
  ['build', 'Build and CI'],
  ['ci', 'Build and CI'],
];

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<bang>!)?: (?<subject>.+)$/;

/** Parses `type(scope)!: subject` plus body; returns null for other commits. */
export function parseCommit({ hash, subject, body = '' }) {
  const m = HEADER.exec(subject);
  if (!m?.groups) return null;
  const { type, scope, bang, subject: text } = m.groups;
  return {
    hash,
    type,
    scope: scope ?? null,
    subject: text,
    breaking: bang === '!' || /^BREAKING[ -]CHANGE: /m.test(body),
  };
}

/** Markdown notes for `version`, from commits newest first. */
export function renderNotes(commits, { version, date, repoUrl }) {
  const parsed = commits.map(parseCommit).filter((c) => c !== null);
  const line = (c) =>
    `- ${c.scope ? `**${c.scope}:** ` : ''}${c.subject} ([${c.hash.slice(0, 7)}](${repoUrl}/commit/${c.hash}))`;
  const out = [`## ${version} — ${date}`, ''];
  const breaking = parsed.filter((c) => c.breaking);
  if (breaking.length > 0) out.push('### Breaking changes', '', ...breaking.map(line), '');
  const titles = [...new Set(SECTIONS.map(([, title]) => title))];
  let listed = breaking.length;
  for (const title of titles) {
    const types = SECTIONS.filter(([, t]) => t === title).map(([type]) => type);
    // Breaking changes are listed once, in their own section.
    const items = parsed.filter((c) => types.includes(c.type) && !c.breaking);
    if (items.length > 0) out.push(`### ${title}`, '', ...items.map(line), '');
    listed += items.length;
  }
  if (listed === 0) out.push('No notable changes.', '');
  return out.join('\n');
}

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function previousTag(ref) {
  try {
    return git('describe', '--tags', '--abbrev=0', '--match', 'v*', `${ref}^`);
  } catch {
    return null; // the first release
  }
}

function commitsBetween(from, to) {
  const range = from ? `${from}..${to}` : to;
  const raw = git('log', '--format=%H%x1f%s%x1f%b%x1e', range);
  return raw
    .split('\x1e')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [hash, subject, body] = r.split('\x1f');
      return { hash, subject, body };
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const tag = process.argv[2];
  const ref = tag ?? 'HEAD';
  const repoUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`
      : 'https://github.com/gonzalolavin99/trazo';
  const date = git('log', '-1', '--format=%cs', ref);
  process.stdout.write(
    renderNotes(commitsBetween(previousTag(ref), ref), {
      version: tag ?? 'Unreleased',
      date,
      repoUrl,
    }),
  );
}
