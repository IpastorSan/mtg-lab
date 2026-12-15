/**
 * One review session: the bridge, the board, and what a run of tests writes.
 *
 * `review.ts` decides what a card's tests *mean*; this is where a run happens.
 * One `serve` process, one loaded index, one canonical board, and then every card
 * in the run through the same loop — which is the shape the loop is cheap in,
 * since a scenario costs one round trip and a round trip costs nothing.
 *
 * What it writes, and what it deliberately does not:
 *
 * - **`data/cards/tests/`** gets the baseline scenarios, one file each, named for
 *   the card and the source. A file whose name says `human` is never touched.
 * - **`data/cards/review/<slug>.md`** gets the report for a card that is still
 *   `needs-review` after the loop, and is *removed* when a card comes out clean,
 *   so the directory is the current list of cards waiting for a person.
 * - **`data/cards/compiled/`** gets a repaired card, because a repair is a
 *   compile: the file is the compiler's output either way.
 * - **`data/cards/support.json`** gets the verdict, which is the whole point of
 *   the loop — the deck builder filters on that file, and a card whose behaviour
 *   is wrong must not read as playable.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CardDef } from '@mtg-lab/engine-client';

import { buildBundle } from '../bundle.js';
import {
  COMPILED_DIR,
  SUPPORT_PATH,
  applySupport,
  compiledFileName,
  compiledPath,
  writeCompiled,
} from '../cache.js';
import type { CompileOptions } from '../compiler.js';
import { loadCorpus } from '../corpus.js';
import type { CardSource } from '../source.js';
import { baselineBoard, type BaselineBoard } from './baseline.js';
import { BridgeRunner, FIXTURE_DIR } from './bridge.js';
import {
  generatorWrong,
  reviewAndRepair,
  runCanary,
  type CardReview,
  type ReviewOutcome,
  type ScenarioRunner,
} from './review.js';
import {
  REVIEW_DIR,
  TESTS_DIR,
  generatedTestPaths,
  pruneTests,
  writeScenario,
} from './scenario.js';

/** What one card's test run came to. */
export interface TestedCard {
  readonly card: CardDef;
  readonly review: CardReview;
  /** How many compiles this card took; 1 means the first one held. */
  readonly compiles: number;
  /** How many generated scenarios were written; 0 when nothing was written. */
  readonly written: number;
  /** Where the report went, when there is one. */
  readonly report: string | null;
}

/**
 * The verdict a tested card goes into `support.json` with.
 *
 * A failure that is the translation's makes it `needs-review`; otherwise the
 * card's own status stands. That keeps a `partial` card partial when its tests
 * pass — or fail only on the line nobody could write, which the review loop
 * classifies as a `vocabulary-gap` — rather than letting the test verdict
 * overwrite the record of a gap that `cards gaps` reads.
 */
export function supportVerdict(
  card: CardDef,
  review: CardReview,
): 'supported' | 'partial' | 'needs-review' {
  if (review.failures.some((failure) => failure.kind === 'card-compile-wrong')) {
    return 'needs-review';
  }
  return card.support.status === 'partial' ? 'partial' : 'supported';
}

/** How a run is asked for. */
export interface TestRunOptions {
  /** The repository root, absolute. */
  readonly root: string;
  /** Where a card's facts come from, for a repair's bundle. */
  readonly source: CardSource;
  /** Write the tests, the reports and the verdicts. A dry run writes nothing. */
  readonly write?: boolean;
  /** The compiler, for a repair. Absent means test and report only. */
  readonly compile?: Omit<CompileOptions, 'model'> | null;
  /** Extra card directories for the bridge, beyond the compiled one. */
  readonly extraCards?: readonly string[];
  /**
   * A bridge somebody else already has open — `cards compile` does — and which
   * this run therefore must not close.
   */
  readonly runner?: ScenarioRunner;
  readonly log?: (message: string) => void;
}

/** A running session, and the methods a caller needs. */
export class TestRun {
  readonly #runner: ScenarioRunner;
  readonly #board: BaselineBoard;
  readonly #engineBroken: string | null;
  readonly #options: TestRunOptions;
  readonly #log: (message: string) => void;
  /** Whether this run started the bridge, and therefore whether it may stop it. */
  readonly #ownsRunner: boolean;

  private constructor(
    runner: ScenarioRunner,
    board: BaselineBoard,
    engineBroken: string | null,
    options: TestRunOptions,
    ownsRunner: boolean,
  ) {
    this.#runner = runner;
    this.#board = board;
    this.#engineBroken = engineBroken;
    this.#options = options;
    this.#log = options.log ?? ((): void => undefined);
    this.#ownsRunner = ownsRunner;
  }

  /**
   * Start the bridge, load the cards, and run the fixture canary.
   *
   * The canary decides whether anything in this run may be attributed to a card.
   * A session whose engine cannot play its own fixtures still tests every card —
   * the reports are worth having — but every failure is the engine's, so nothing
   * is recompiled and no card is marked on the strength of it.
   */
  static async open(options: TestRunOptions): Promise<TestRun> {
    const runner =
      options.runner ??
      (await BridgeRunner.start(
        [join(options.root, COMPILED_DIR)],
        [FIXTURE_DIR, ...(options.extraCards ?? [])],
      ));
    const corpus = loadCorpus([join(options.root, COMPILED_DIR)]);
    const board = baselineBoard(corpus.cards);
    const engineBroken = await runCanary(runner);
    return new TestRun(runner, board, engineBroken, options, options.runner === undefined);
  }

  /** The engine's own verdict on itself, or `null` when the canary passed. */
  get engineBroken(): string | null {
    return this.#engineBroken;
  }

  /** The board the baseline generator builds against. */
  get board(): BaselineBoard {
    return this.#board;
  }

  /** Test one card, repair it if it can be, and write what the run asked for. */
  async test(card: CardDef): Promise<TestedCard> {
    const { root, write, compile } = this.#options;
    const input = this.#options.source.get(card.key);
    const outcome = await reviewAndRepair(card, input === null ? null : buildBundle(input), {
      runner: this.#runner,
      board: this.#board,
      engineBroken: this.#engineBroken,
      compile: compile ?? null,
      log: this.#log,
    });

    // A repair is a compile, so the file is rewritten: the cache key inside it
    // is the repaired route's own, and a run that reads it back sees a card that
    // is current rather than one the compiler has never heard of.
    if (outcome.card !== card) {
      writeCompiled(
        compiledPath(join(root, COMPILED_DIR), outcome.card.name, outcome.card.key),
        outcome.card,
      );
      this.#log(`  ${outcome.card.name}: repaired after ${String(outcome.compiles)} compiles`);
    }

    const written = write === true ? this.#writeTests(outcome) : 0;
    const report = write === true ? this.#writeReport(outcome) : null;
    return {
      card: outcome.card,
      review: outcome.review,
      compiles: outcome.compiles,
      written,
      report,
    };
  }

  /** Fold a run's verdicts into `support.json`. */
  writeSupport(results: readonly TestedCard[]): void {
    applySupport(
      join(this.#options.root, SUPPORT_PATH),
      results.map((result) => ({
        card: result.card,
        status: supportVerdict(result.card, result.review),
        ...(result.card.support.reasons === undefined
          ? {}
          : { reasons: result.card.support.reasons }),
      })),
    );
  }

  /**
   * Write the baseline scenarios and drop the ones this compile no longer has.
   *
   * A scenario the generator wrote wrong (`test-wrong` — a question it left
   * unanswered, a board it could not build) is not written: every committed
   * test has to hold on today's engine, and one that fails for the generator's
   * reasons would fail that gate without saying anything about the card. The
   * review report still names it.
   */
  #writeTests(outcome: ReviewOutcome): number {
    const dir = join(this.#options.root, TESTS_DIR);
    const wrong = generatorWrong(outcome.review);
    const scenarios = outcome.scenarios.filter((scenario) => !wrong.has(scenario.name));
    const paths = generatedTestPaths(
      dir,
      outcome.card.name,
      outcome.card.key,
      'baseline',
      scenarios.length,
    );
    scenarios.forEach((scenario, index) => {
      const path = paths[index];
      if (path !== undefined) writeScenario(path, scenario);
    });
    pruneTests(dir, outcome.card.name, outcome.card.key, 'baseline', scenarios.length);
    return paths.length;
  }

  /**
   * The report for a card that is still waiting for a person — or whose
   * scenarios the generator got wrong, since those are not written anywhere
   * else — or its removal.
   */
  #writeReport(outcome: ReviewOutcome): string | null {
    const dir = join(this.#options.root, REVIEW_DIR);
    const path = join(
      dir,
      compiledFileName(outcome.card.name, outcome.card.key).replace(/\.json$/, '.md'),
    );
    mkdirSync(dir, { recursive: true });
    if (outcome.review.status === 'needs-review' || generatorWrong(outcome.review).size > 0) {
      writeFileSync(path, outcome.review.markdown);
      return path;
    }
    rmSync(path, { force: true });
    return null;
  }

  async close(): Promise<void> {
    if (this.#ownsRunner && this.#runner instanceof BridgeRunner) await this.#runner.stop();
  }
}
