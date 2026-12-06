import fc from 'fast-check';
import type { Action } from './simulation';

/**
 * Random simulation scripts. Edits dominate; network actions are frequent
 * enough to create long-lived concurrency, reordering and duplicates.
 * fast-check shrinks failing scripts by removing and simplifying actions.
 */
export function arbActions(options: {
  minLength?: number;
  maxLength: number;
}): fc.Arbitrary<Action[]> {
  const index = fc.nat({ max: 15 });
  const action: fc.Arbitrary<Action> = fc.oneof(
    {
      weight: 10,
      arbitrary: fc.record({
        kind: fc.constant('edit' as const),
        replica: index,
        seed: fc.integer(),
      }),
    },
    {
      weight: 5,
      arbitrary: fc.record({
        kind: fc.constant('send' as const),
        from: index,
        to: index,
        duplicate: fc.boolean(),
      }),
    },
    { weight: 5, arbitrary: fc.record({ kind: fc.constant('deliver' as const), pick: fc.nat() }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('drop' as const), pick: fc.nat() }) },
    {
      weight: 1,
      arbitrary: fc.record({ kind: fc.constant('partition' as const), a: index, b: index }),
    },
    { weight: 1, arbitrary: fc.constant({ kind: 'heal' as const }) },
  );
  // size 'max': lengths spread over the whole range (fast-check defaults to small arrays).
  return fc.array(action, {
    minLength: options.minLength ?? 0,
    maxLength: options.maxLength,
    size: 'max',
  });
}
