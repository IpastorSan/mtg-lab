/**
 * How many model calls may be in the air at once.
 *
 * A benchmark's parallelism is not the same dial as its API concurrency. Games
 * run in parallel because a game is mostly waiting; the API is called from
 * inside those games, and the number of calls in flight is what the provider
 * rate-limits on and what the bill arrives for. One bridge per worker already
 * bounds games, so this exists to bound the calls themselves: `runMatch` makes
 * one of these per run and hands it to every LLM seat, and a seat waits for a
 * slot before it asks.
 *
 * The waiting is a promise queue rather than a busy loop, and the release is
 * returned as a function rather than being a `release()` method, so the one
 * thing a caller can do with it is give the slot back exactly once — in a
 * `finally`, where it belongs.
 */

/** A counter of slots, with a queue of whoever is waiting for one. */
export class Semaphore {
  readonly #limit: number;
  readonly #waiting: (() => void)[] = [];
  #free: number;
  #peak = 0;

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`a semaphore needs at least one slot, not ${String(limit)}`);
    }
    this.#limit = limit;
    this.#free = limit;
  }

  /** How many slots there are. */
  get limit(): number {
    return this.#limit;
  }

  /** How many are taken right now. */
  get inFlight(): number {
    return this.#limit - this.#free;
  }

  /** How many callers are queued for one. */
  get waiting(): number {
    return this.#waiting.length;
  }

  /** The most that were ever taken at once, which is what the limit is for. */
  get peak(): number {
    return this.#peak;
  }

  /** Take a slot, waiting for one if they are all taken. Release what it hands back. */
  async acquire(): Promise<() => void> {
    if (this.#free > 0) {
      this.#free -= 1;
    } else {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    const taken = this.#limit - this.#free;
    if (taken > this.#peak) this.#peak = taken;
    let released = false;
    return () => {
      // Releasing twice would hand out a slot that was never taken, which is
      // the one way this can quietly raise the limit.
      if (released) throw new Error('a semaphore slot was released twice');
      released = true;
      const next = this.#waiting.shift();
      // A waiter takes the slot directly rather than the counter going up and
      // straight back down, so two callers cannot both see the same free slot.
      if (next === undefined) this.#free += 1;
      else next();
    };
  }

  /** Run one task inside a slot. */
  async run<T>(task: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await task();
    } finally {
      release();
    }
  }
}

/** Something that can wait its turn. Enough of {@link Semaphore} for a wrapper. */
export interface Limiter {
  run<T>(task: () => Promise<T>): Promise<T>;
}
