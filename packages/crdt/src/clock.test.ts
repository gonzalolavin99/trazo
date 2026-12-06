import { describe, expect, it } from 'vitest';
import { LamportClock } from './clock';

describe('LamportClock', () => {
  it('ticks monotonically from the initial value', () => {
    const clock = new LamportClock();
    expect(clock.tick()).toBe(1);
    expect(clock.tick()).toBe(2);
    expect(clock.value).toBe(2);
    expect(new LamportClock(41).tick()).toBe(42);
  });

  it('jumps past observed values and ignores older ones', () => {
    const clock = new LamportClock(3);
    clock.observe(10);
    expect(clock.tick()).toBe(11);
    clock.observe(5);
    expect(clock.tick()).toBe(12);
  });

  it('rejects invalid values', () => {
    expect(() => new LamportClock(-1)).toThrow(RangeError);
    expect(() => new LamportClock(1.5)).toThrow(RangeError);
    const clock = new LamportClock();
    expect(() => {
      clock.observe(0);
    }).toThrow(RangeError);
    expect(() => {
      clock.observe(Number.MAX_SAFE_INTEGER + 1);
    }).toThrow(RangeError);
  });

  it('refuses to overflow', () => {
    const clock = new LamportClock(Number.MAX_SAFE_INTEGER);
    expect(() => clock.tick()).toThrow(RangeError);
  });
});
