/**
 * Compares benchmark results (JSON maps of metric → value) and fails on a
 * regression of more than 20 % (PLAN §11):
 *
 *   tsx src/compare.ts --base base1.json base2.json --head head1.json head2.json
 *
 * Several files per side are rounds of the same code: each side keeps its best
 * value per metric, so one slow round on a shared machine does not fail the
 * build. Metrics ending in `fps` are better when higher; all others are times
 * in ms, better when lower. Differences under 5 ms are noise and never fail.
 */
import { existsSync, readFileSync } from 'node:fs';

const THRESHOLD = 0.2;
const NOISE_MS = 5;

export interface Row {
  readonly metric: string;
  readonly base: number | undefined;
  readonly head: number;
  /** Relative change, positive = worse. */
  readonly worse: number | undefined;
  readonly regression: boolean;
}

export function compare(
  base: Readonly<Record<string, number>>,
  head: Readonly<Record<string, number>>,
): Row[] {
  return Object.entries(head).map(([metric, value]) => {
    const before = base[metric];
    if (before === undefined)
      return { metric, base: undefined, head: value, worse: undefined, regression: false };
    const worse = higherIsBetter(metric) ? (before - value) / before : (value - before) / before;
    const noise = !higherIsBetter(metric) && Math.abs(value - before) < NOISE_MS;
    return { metric, base: before, head: value, worse, regression: worse > THRESHOLD && !noise };
  });
}

const higherIsBetter = (metric: string) => metric.endsWith('fps');

/** The best value of each metric over several rounds. */
export function best(rounds: readonly Readonly<Record<string, number>>[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const round of rounds) {
    for (const [metric, value] of Object.entries(round)) {
      const prev = out[metric];
      out[metric] =
        prev === undefined
          ? value
          : higherIsBetter(metric)
            ? Math.max(prev, value)
            : Math.min(prev, value);
    }
  }
  return out;
}

const read = (path: string): Record<string, number> =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>) : {};

if (process.argv[1]?.endsWith('compare.ts')) {
  const args = process.argv.slice(2);
  const h = args.indexOf('--head');
  if (args[0] !== '--base' || h < 2 || h === args.length - 1) {
    throw new Error('usage: compare --base a.json [b.json…] --head c.json [d.json…]');
  }
  const base = best(args.slice(1, h).map(read));
  const head = best(args.slice(h + 1).map(read));
  const rows = compare(base, head);
  for (const r of rows) {
    const change =
      r.worse === undefined
        ? 'new'
        : `${r.worse > 0 ? '+' : ''}${(r.worse * 100).toFixed(1)} % worse`;
    console.log(
      `${r.regression ? '✗' : '✓'} ${r.metric.padEnd(22)} ${String(r.base ?? '—').padStart(9)} → ${String(r.head).padStart(9)}   ${change}`,
    );
  }
  if (rows.some((r) => r.regression)) {
    console.error(`Regression over ${String(THRESHOLD * 100)} % against the base.`);
    process.exit(1);
  }
}
