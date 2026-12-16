/**
 * `@mtg-lab/arena` — the benchmark: decks, pilots, games, and the numbers.
 *
 * The TS half of `docs/plan.md` § arena. Where the Rust arena is a match runner
 * for non-LLM pilots at thousands of games, this one exists for the pilots a
 * model flies: it spawns bridge workers, seats a pilot in each, plays a deck
 * against an opponent, and writes the same result JSON the Rust side writes so
 * that the viewer and the analysis only ever read one format.
 *
 * The pieces, in the order a run uses them:
 *
 * - {@link loadDeck} turns a decklist into cards the engine can play, and into a
 *   report of what it had to drop — {@link requireRunnable} is the gate that
 *   stops a benchmark being run over a deck that is not whole.
 * - {@link seat} builds the pilots, and {@link runMatch} plays the games: one
 *   bridge per worker, games dealt round-robin, each game written as it ends.
 * - {@link verifyReplay} plays a written game back and says whether it came out
 *   the same, which is what makes those files evidence rather than claims.
 * - {@link summariseRun} is the win rates and the bill.
 * - {@link runComparison} plays every pilot against every other over a set of
 *   decks, on the same seeds, and writes the comparison table.
 */
export * from './agents.js';
export * from './annotate.js';
export * from './compare.js';
export * from './deck.js';
export * from './paths.js';
export * from './play.js';
export * from './record.js';
export * from './replay.js';
export * from './run-match.js';
export * from './seed.js';
export * from './semaphore.js';
export * from './summary.js';
