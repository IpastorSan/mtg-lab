/**
 * The bridge, as the review loop wants it: one scenario in, one result out.
 *
 * `EngineClient` speaks the whole protocol; this is the single method the test
 * runner needs, behind a type a test can stand in for. That matters more than it
 * looks: the review loop's own tests script a runner that answers with a canned
 * result, so the classification and the repair are exercised without an engine
 * built and without a key.
 *
 * A scenario the engine **refuses** is not a failed scenario. `run_scenario`
 * takes a value, not a file, so a shape serde will not accept comes back as
 * `invalid_params` — which is this package having written something that is not
 * a scenario at all, and is reported as a bug in the generator rather than as
 * the card being wrong.
 */

import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { BridgeError, EngineClient, repoRoot } from '@mtg-lab/engine-client';

import { COMPILED_DIR } from '../cache.js';
import { ScenarioRefused, type ScenarioRunner } from './review.js';
import type { Scenario, ScenarioResult } from './scenario.js';

/** Where the engine's own fixtures live, relative to a repository root. */
export const FIXTURE_DIR = 'engine/crates/engine/tests/fixtures';

/** Where the hand-written token catalogue lives. */
export const TOKEN_DIR = 'data/tokens';

/** What a runner made of one scenario: the result, or the refusal. */
export type RunOutcome =
  | { readonly ok: true; readonly result: ScenarioResult }
  | { readonly ok: false; readonly refused: string };

/** A running `mtg-engine serve`, with the cards a review run needs loaded. */
export class BridgeRunner implements ScenarioRunner {
  readonly #engine: EngineClient;

  private constructor(engine: EngineClient) {
    this.#engine = engine;
  }

  /**
   * Start an engine and load the cards.
   *
   * The token catalogue and the engine's fixtures are loaded alongside the
   * directories asked for, and not out of convenience: a scenario for a card
   * that makes a Food has to be able to look `token:food` up, and the fixture
   * canary is meaningless unless the fixtures are there to play with.
   */
  static async start(
    dirs: readonly string[],
    extra: readonly string[] = [],
  ): Promise<BridgeRunner> {
    const engine = EngineClient.start();
    const runner = new BridgeRunner(engine);
    const paths = [...dirs, ...extra, TOKEN_DIR].flatMap((dir) => jsonFilesIn(dir));
    await engine.loadCards({ paths });
    return runner;
  }

  /**
   * A runner over a client somebody else owns.
   *
   * `cards compile` already has a bridge open — it uses `validate_card` on every
   * card it writes — and a review run should knock on that door rather than
   * start a second engine: one process, one card index, one answer about what
   * the engine just did.
   */
  static attach(engine: EngineClient): BridgeRunner {
    return new BridgeRunner(engine);
  }

  /**
   * The same, after loading what every review run plays with — the compiled
   * cards, the engine's fixtures and the token catalogue — so `compile` and
   * `ingest` test against one card set.
   */
  static async attachLoaded(
    engine: EngineClient,
    root: string = repoRoot(),
  ): Promise<BridgeRunner> {
    await engine.loadCards({
      paths: [COMPILED_DIR, FIXTURE_DIR, TOKEN_DIR].flatMap((dir) => jsonFilesIn(join(root, dir))),
    });
    return new BridgeRunner(engine);
  }

  /** One scenario, or the reason the engine would not read it. */
  async runScenario(scenario: Scenario): Promise<ScenarioResult> {
    const outcome = await this.run(scenario);
    if (!outcome.ok) throw new ScenarioRefused(outcome.refused);
    return outcome.result;
  }

  /** The same, without throwing, for a caller that wants the refusal as data. */
  async run(scenario: Scenario): Promise<RunOutcome> {
    try {
      const result = await this.#engine.request<ScenarioResult>('run_scenario', { scenario });
      return { ok: true, result };
    } catch (error) {
      if (error instanceof BridgeError && error.is('invalid_params')) {
        return { ok: false, refused: error.message };
      }
      throw error;
    }
  }

  /** How many replies answered no request. Zero, unless something is wrong. */
  get unmatchedReplies(): number {
    return this.#engine.unmatchedReplies;
  }

  async stop(): Promise<void> {
    await this.#engine.stop();
  }
}

/** Every `*.json` in a directory, as paths the bridge can read. */
export function jsonFilesIn(dir: string): string[] {
  const base = dir.startsWith('/') ? dir : join(repoRoot(), dir);
  try {
    return readdirSync(base)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => join(base, name));
  } catch {
    return [];
  }
}
