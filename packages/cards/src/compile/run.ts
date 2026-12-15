/**
 * One run of the compiler over a list of cards: the loop, and what it decides.
 *
 * The order of the four questions per card is the whole policy, and it is
 * cheapest-first on purpose:
 *
 * 1. **Is it already compiled under this key?** Then skip it, without touching
 *    the model *or* the bridge. A card the agent route (`ingest.ts`) wrote under
 *    the current prompt counts. This is what makes a second run free.
 * 2. **Does the fast path take it?** Then write it, still without an API call.
 * 3. **Is this a dry run?** Then say what it *would* have cost and stop.
 * 4. Otherwise ask the model, validate, and write.
 *
 * Each card that succeeds joins the corpus immediately, so a later card in the
 * same deck can take the fast path on a line an earlier one taught it. That is
 * why the loop is sequential rather than fanned out: the saving from a growing
 * corpus is larger than the latency it costs, and a deck is 25 cards.
 */

import { cardDefViolations, type CardDef } from '@mtg-lab/engine-client';

import { agentMetaOptions } from './agent-bundles.js';
import { approximateTokens, buildBundle, withFewShots } from './bundle.js';
import {
  cacheKey,
  cacheKeyOf,
  compiledPath,
  isFresh,
  readCompiled,
  writeCompiled,
} from './cache.js';
import {
  CompileError,
  DEFAULT_MODEL,
  compileWithModel,
  llmMetaOptions,
  unavailableReason,
  type CardValidator,
  type CompileOptions,
  type CompileUsage,
} from './compiler.js';
import type { CompiledCorpus } from './corpus.js';
import { compileFastPath } from './fastpath.js';
import { cardTurn, systemPrompt } from './prompt.js';
import type { CardSource } from './source.js';

/** Below this, the model is asking for a human to look; the run says so. */
const LOW_CONFIDENCE = 0.7;

/** How a card was dealt with. */
export type Route = 'cached' | 'fastpath' | 'llm' | 'would-fastpath' | 'would-ask' | 'unknown';

/** What happened to one card. */
export interface CardOutcome {
  /** The name it was asked for by. */
  readonly name: string;
  readonly route: Route;
  /** How many copies of it the deck plays; 1 outside a deck. */
  readonly copies: number;
  /** `null` when the sources have never heard of the card, or it failed. */
  readonly card: CardDef | null;
  /** The lines that kept it off the fast path. */
  readonly blockers: readonly string[];
  /** Roughly how many tokens its user turn comes to; 0 when it never built one. */
  readonly promptTokens: number;
  readonly usage: CompileUsage | null;
  /** Why it failed, when it did. */
  readonly error: string | null;
}

export interface RunOptions {
  readonly source: CardSource;
  /**
   * Seeded with the hand-written examples, and **mutated** as the run succeeds:
   * every card compiled joins it, so a later card in the same deck can take the
   * fast path on a line an earlier one taught it.
   */
  readonly corpus: CompiledCorpus;
  readonly compiledDir: string;
  readonly schemaVersion: number;
  /** Say what would happen, make no API call, write nothing. */
  readonly dryRun?: boolean;
  /** Recompile even when the card on disk matches the key. */
  readonly force?: boolean;
  readonly model?: string;
  /** Everything `compileWithModel` needs. Absent means fast path only. */
  readonly compile?: Omit<CompileOptions, 'model'> | null;
  /**
   * The bridge, for checking what the *fast path* writes as well.
   *
   * `ajv` is always run on a fast-path card — it is in-process and free — but
   * the engine's own cross-field rules need a round trip, so they are only
   * checked when a bridge is open. A fast-path card that fails either is a bug
   * in this package, not in a model, and is reported as one rather than written.
   */
  readonly validator?: CardValidator | null;
  readonly log?: (message: string) => void;
}

/** One card to compile, and how many copies of it the deck plays. */
export interface Target {
  readonly name: string;
  readonly copies: number;
}

/**
 * Compile a list of cards, in order.
 *
 * Never throws for one card: a card the sources do not know, or one the model
 * could not compile in two attempts, becomes an outcome with a reason on it, so
 * a deck of 25 reports 25 results rather than stopping at the first surprise.
 */
export async function runCompile(
  targets: readonly Target[],
  options: RunOptions,
): Promise<CardOutcome[]> {
  const model = options.model ?? DEFAULT_MODEL;
  const log = options.log ?? ((): void => undefined);
  const outcomes: CardOutcome[] = [];
  /**
   * Set once the API says the model is out for this run — no credentials, no
   * credit, no permission. Every card after that is reported as still needing
   * the model rather than asked for again: the answer will not have changed, and
   * twenty-five copies of one 401 is not a report anybody reads.
   */
  let unavailable: string | null = null;

  for (const target of targets) {
    const input = options.source.get(target.name);
    if (input === null) {
      outcomes.push(blank(target, 'unknown', `no card named ${JSON.stringify(target.name)}`));
      continue;
    }

    const { corpus } = options;
    // Bundled without the corpus: picking few-shot neighbours walks it, and only
    // the model path ever reads them. `withFewShots` fills them in on that one
    // branch, which is safe because `sourceHash` does not cover them.
    const bundle = buildBundle(input);
    const path = compiledPath(options.compiledDir, input.name, input.oracleId);

    const fast = compileFastPath(bundle, corpus, options.schemaVersion);
    // The key a card *would* be written under, asked of whichever route is about
    // to write it — each route owns its own `meta`, and this reads it back.
    // A card the agent route wrote under the current contract is as current as
    // one the API wrote: the two are transports for one compiler, and paying the
    // API to redo a card a subagent already translated would buy nothing.
    // Only worked out when there is a file to compare them with.
    const keys = (): string[] =>
      fast.card !== null
        ? [cacheKeyOf(fast.card)]
        : [
            cacheKey(llmMetaOptions(bundle.sourceHash, options.schemaVersion, model)),
            cacheKey(agentMetaOptions(bundle.sourceHash, options.schemaVersion)),
          ];

    const existing = options.force === true ? null : readCompiled(path);
    if (existing !== null && keys().some((key) => isFresh(existing, key))) {
      corpus.add(existing, input);
      outcomes.push({ ...blank(target, 'cached', null), card: existing });
      continue;
    }

    if (fast.card !== null) {
      const wrong = [
        ...cardDefViolations(fast.card),
        ...(options.dryRun === true
          ? []
          : ((await options.validator?.validateCard(fast.card))?.violations ?? [])),
      ];
      if (wrong.length > 0) {
        outcomes.push(
          blank(
            target,
            'unknown',
            `the fast path wrote an invalid card (a bug in @mtg-lab/cards): ${wrong
              .map((one) => `${one.path} ${one.message}`)
              .join('; ')}`,
          ),
        );
        continue;
      }
      if (options.dryRun !== true) writeCompiled(path, fast.card);
      corpus.add(fast.card, input);
      outcomes.push({
        ...blank(target, options.dryRun === true ? 'would-fastpath' : 'fastpath', null),
        card: fast.card,
      });
      continue;
    }

    // With the neighbours, because that is what the request would carry: a dry
    // run that quoted the turn without them would understate the bill by half.
    // Only cards that would actually be asked about pay for picking them.
    const asked = withFewShots(bundle, corpus);
    const promptTokens = approximateTokens(cardTurn(asked));
    if (options.dryRun === true) {
      outcomes.push({
        ...blank(target, 'would-ask', null),
        blockers: fast.blockers,
        promptTokens,
      });
      continue;
    }

    // No client, or the model has gone away: a fast-path-only run, which is what
    // a machine without a key gets. Not an error — the card is still to do.
    if (options.compile == null || unavailable !== null) {
      outcomes.push({ ...blank(target, 'would-ask', null), blockers: fast.blockers, promptTokens });
      continue;
    }

    try {
      const result = await compileWithModel(asked, { ...options.compile, model, log });
      writeCompiled(path, result.card);
      corpus.add(result.card, input);
      if (result.output.confidence < LOW_CONFIDENCE) {
        log(
          `  ${input.name}: confidence ${result.output.confidence.toFixed(2)} — ` +
            (result.output.notes === '' ? 'no notes' : result.output.notes),
        );
      }
      outcomes.push({
        ...blank(target, 'llm', null),
        card: result.card,
        blockers: fast.blockers,
        promptTokens,
        usage: result.usage,
      });
    } catch (error) {
      const reason =
        error instanceof CompileError
          ? `${error.message}: ${error.violations.map((one) => one.message).join('; ')}`
          : error instanceof Error
            ? error.message
            : String(error);
      const stopped = unavailableReason(error);
      if (stopped !== null) {
        unavailable = stopped;
        log(`  ${stopped}; compiling the fast path only for the rest of this run`);
        outcomes.push({
          ...blank(target, 'would-ask', null),
          blockers: fast.blockers,
          promptTokens,
        });
        continue;
      }
      outcomes.push({
        ...blank(target, 'unknown', reason),
        blockers: fast.blockers,
        promptTokens,
      });
    }
  }

  return outcomes;
}

function blank(target: Target, route: Route, error: string | null): CardOutcome {
  return {
    name: target.name,
    route,
    copies: target.copies,
    card: null,
    blockers: [],
    promptTokens: 0,
    usage: null,
    error,
  };
}

/** What a whole run came to. */
export interface RunTotals {
  readonly cards: number;
  readonly copies: number;
  readonly fastPath: number;
  readonly fastPathCopies: number;
  readonly cached: number;
  readonly llm: number;
  readonly wouldAsk: number;
  readonly unknown: number;
  readonly promptTokens: number;
  readonly costUsd: number;
}

export function totalsOf(outcomes: readonly CardOutcome[]): RunTotals {
  const count = (...routes: Route[]): number =>
    outcomes.filter((outcome) => routes.includes(outcome.route)).length;
  const copies = (...routes: Route[]): number =>
    outcomes
      .filter((outcome) => routes.includes(outcome.route))
      .reduce((sum, outcome) => sum + outcome.copies, 0);

  return {
    cards: outcomes.length,
    copies: outcomes.reduce((sum, outcome) => sum + outcome.copies, 0),
    fastPath: count('fastpath', 'would-fastpath'),
    fastPathCopies: copies('fastpath', 'would-fastpath'),
    cached: count('cached'),
    llm: count('llm'),
    wouldAsk: count('would-ask'),
    unknown: count('unknown'),
    promptTokens: outcomes.reduce((sum, outcome) => sum + outcome.promptTokens, 0),
    costUsd: outcomes.reduce((sum, outcome) => sum + (outcome.usage?.costUsd ?? 0), 0),
  };
}

/**
 * Roughly what the system block costs, once, at the start of a run.
 *
 * Reported apart from the per-card totals because it is charged once as a cache
 * write and then at a tenth of the price per card, and folding it into every
 * card's estimate would overstate a deck by an order of magnitude.
 */
export function systemPromptTokens(): number {
  return approximateTokens(systemPrompt());
}
