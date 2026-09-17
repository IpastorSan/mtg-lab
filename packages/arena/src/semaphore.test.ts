/**
 * The semaphore, and the one thing it has to be true of.
 *
 * A wrapper that leaks a slot is worse than no wrapper: the limit would drift up
 * over a long run, which is exactly the failure it exists to prevent, and it
 * would do it silently. So the tests are about the *bound* — the peak never
 * exceeding the limit, however many callers queue — and about the two ways a
 * slot can go wrong: never given back, or given back twice.
 */
import { describe, expect, it } from 'vitest';

import { Semaphore } from './semaphore.js';

/** A sleep, so several callers can genuinely be inside at once. */
function tick(ms = 5): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('a semaphore', () => {
  it('never lets more tasks in at once than it has slots', async () => {
    const semaphore = new Semaphore(3);
    const tasks = Array.from({ length: 20 }, async () => {
      await semaphore.run(async () => {
        await tick();
        // Measured from inside: `inFlight` includes this task, so the peak is
        // what a caller could observe rather than what the counter believes.
        expect(semaphore.inFlight).toBeLessThanOrEqual(3);
      });
    });

    await Promise.all(tasks);
    expect(semaphore.peak).toBe(3);
    expect(semaphore.inFlight).toBe(0);
    expect(semaphore.waiting).toBe(0);
  });

  it('queues the ones that do not fit, and hands the slot on', async () => {
    const semaphore = new Semaphore(1);
    const order: string[] = [];
    const first = semaphore.run(async () => {
      order.push('first in');
      await tick(20);
      order.push('first out');
    });
    await tick(1);
    const second = semaphore.run(() => {
      order.push('second in');
      return Promise.resolve();
    });

    expect(semaphore.waiting).toBe(1);
    await Promise.all([first, second]);
    expect(order).toEqual(['first in', 'first out', 'second in']);
  });

  it('refuses a limit that is not a number of slots', () => {
    expect(() => new Semaphore(0)).toThrow(/at least one slot/u);
    expect(() => new Semaphore(1.5)).toThrow(/at least one slot/u);
  });

  it('refuses a slot given back twice', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire();
    release();
    expect(() => release()).toThrow(/released twice/u);
  });

  it('frees the slot even when the task throws', async () => {
    const semaphore = new Semaphore(1);
    await expect(
      semaphore.run(() => Promise.reject(new Error('the model said no'))),
    ).rejects.toThrow('the model said no');
    expect(semaphore.inFlight).toBe(0);
  });
});
