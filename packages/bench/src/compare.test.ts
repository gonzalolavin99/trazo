import { describe, expect, it } from 'vitest';
import { best, compare } from './compare';

describe('benchmark comparison', () => {
  it('fails on more than 20 % worse, in the right direction per metric', () => {
    const rows = compare(
      { 'apply-100k': 400, 'render-2k-fps': 60, 'sync-50k-ops': 400 },
      { 'apply-100k': 500, 'render-2k-fps': 45, 'sync-50k-ops': 300, 'new-case': 10 },
    );
    const byName = Object.fromEntries(rows.map((r) => [r.metric, r.regression]));
    expect(byName).toEqual({
      'apply-100k': true, // +25 % time
      'render-2k-fps': true, // −25 % fps
      'sync-50k-ops': false, // faster
      'new-case': false, // nothing to compare with
    });
  });

  it('ignores differences under 5 ms on small timings', () => {
    expect(compare({ tiny: 10 }, { tiny: 14 })[0]?.regression).toBe(false);
    expect(compare({ tiny: 10 }, { tiny: 16 })[0]?.regression).toBe(true);
  });

  it('keeps the best value of each side over several rounds', () => {
    expect(
      best([
        { t: 10, 'x-fps': 50 },
        { t: 8, 'x-fps': 40 },
      ]),
    ).toEqual({ t: 8, 'x-fps': 50 });
  });
});
