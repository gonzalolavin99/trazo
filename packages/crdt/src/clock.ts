/**
 * Lamport clock (docs/PLAN.md §2).
 * `tick()` for every local op; `observe(n)` for every received op.
 */
export class LamportClock {
  #value: number;

  constructor(initial = 0) {
    if (!Number.isSafeInteger(initial) || initial < 0) {
      throw new RangeError(`Invalid Lamport value: ${initial}`);
    }
    this.#value = initial;
  }

  /** Highest Lamport value issued or observed so far. */
  get value(): number {
    return this.#value;
  }

  /** Advances the clock for a new local op and returns its Lamport timestamp. */
  tick(): number {
    if (this.#value >= Number.MAX_SAFE_INTEGER) throw new RangeError('Lamport clock exhausted');
    this.#value += 1;
    return this.#value;
  }

  /** Merges a received Lamport value: the next `tick()` will be greater than it. */
  observe(received: number): void {
    if (!Number.isSafeInteger(received) || received < 1)
      throw new RangeError(`Invalid Lamport value: ${received}`);
    if (received > this.#value) this.#value = received;
  }
}
