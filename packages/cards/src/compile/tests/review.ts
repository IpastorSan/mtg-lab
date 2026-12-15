/**
 * The review loop: run a compiled card's tests, and do something about what they
 * say.
 *
 * A compile that validates is a compile whose *shape* is right. Whether the card
 * does what its text says is a different question, and the only thing that
 * answers it is playing the card — which is what a scenario does. So the loop is
 * short and the policy is in three parts:
 *
 * 1. **Run.** Every generated scenario goes over the bridge's `run_scenario`,
 *    which is a pure function of the request and the card index: no game is
 *    opened, nothing is booked, so a thousand scenarios cost a thousand lines on
 *    one `serve` process.
 * 2. **Classify.** A failure is not automatically the compiler's fault. Setting
 *    a board up wrong, pointing at a target the engine never offered, and a
 *    question no step accounts for are all *this package's* mistakes, and
 *    recompiling a card over one of those would burn a model call to make a
 *    generator bug worse. A card that already carries an `unsupported` ability
 *    is a vocabulary gap, not a bad translation. And if the engine cannot even
 *    play the fixture scenarios its own test suite pins, nothing in this run is
 *    the card's fault and no attempt is spent on it.
 * 3. **Repair.** A failure that is the card's — the translation does not hold —
 *    goes back to the model as `{ previousOutput, failingTests, engineErrors }`,
 *    twice more at most. The second attempt is `claude-opus-5` at effort
 *    `xhigh`: the expensive model is spent only on the cards the cheap one got
 *    wrong, which is the whole reason the cheap one goes first.
 *
 * A card that still fails after three compiles is `needs-review`, and the
 * report — `data/cards/review/<slug>.md` — is what a human reads: the oracle
 * text, the abilities that were written, and the scenario that says no. A card
 * that fails only on a line it already records as `unsupported` is `partial`:
 * it is waiting for the engine, not for a person.
 */

import type { CardDef } from '@mtg-lab/engine-client';

import type { Ability } from '../carddef.js';
import {
  CompileError,
  compileWithModel,
  unavailableReason,
  type CompileOptions,
  type CompileUsage,
} from '../compiler.js';
import type { CompileBundle } from '../bundle.js';
import { baselineScenarios, type BaselineBoard, type SkippedScenario } from './baseline.js';
import type { Scenario, ScenarioFailure, ScenarioResult, SourcedScenario } from './scenario.js';

/** How many times a card is compiled before a human is asked for. */
export const MAX_COMPILES = 3;

/** The model the second attempt escalates to. */
export const ESCALATED_MODEL = 'claude-opus-5';

/** The effort the escalated attempt runs at. */
export const ESCALATED_EFFORT = 'xhigh';

/** The slice of the bridge this module uses: one method. */
export interface ScenarioRunner {
  runScenario(scenario: Scenario): Promise<ScenarioResult>;
}

/** The bridge refused the scenario itself: it is not a scenario at all. */
export class ScenarioRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScenarioRefused';
  }
}

/** What running one generated scenario came to. */
export interface TestedScenario {
  readonly scenario: Scenario;
  readonly source: SourcedScenario['source'];
  readonly passed: boolean;
  readonly failures: readonly ScenarioFailure[];
  /** Set when the bridge could not read the scenario; `passed` is then false. */
  readonly refused: string | null;
}

/**
 * Why a card's tests failed, and whose fault it is.
 *
 * The four are deliberately about *who has to change* rather than about what the
 * engine printed: `card-compile-wrong` sends the card back to the model,
 * `test-wrong` goes back to this package's generator, `vocabulary-gap` belongs
 * in `data/cards/gaps/`, and `engine-bug` means the engine's own fixtures fail
 * and nothing here should be recompiled.
 */
export type FailureKind = 'card-compile-wrong' | 'test-wrong' | 'vocabulary-gap' | 'engine-bug';

/** One failing scenario, and what it is taken to mean. */
export interface ClassifiedFailure {
  readonly kind: FailureKind;
  readonly test: string;
  readonly failures: readonly ScenarioFailure[];
}

/** The three verdicts a tested card can come to. */
export type ReviewStatus = 'supported' | 'partial' | 'needs-review';

/** What one card's pass through the loop came to. */
export interface CardReview {
  readonly name: string;
  readonly key: string;
  readonly scenarios: readonly TestedScenario[];
  readonly skipped: readonly SkippedScenario[];
  readonly failures: readonly ClassifiedFailure[];
  /** The verdict `support.json` gets; `reviewStatus` says how it is reached. */
  readonly status: ReviewStatus;
  /** The markdown written to `data/cards/review/<slug>.md` when it is not clean. */
  readonly markdown: string;
}

/**
 * Run one card's generated tests.
 *
 * A bridge that refuses the scenario — because this package wrote something the
 * engine cannot parse — is reported as a refused test rather than thrown on: it
 * is a bug in the generator, and the review report is where a human wants to see
 * it.
 */
export async function runTests(
  runner: ScenarioRunner,
  scenarios: readonly SourcedScenario[],
  engineBroken: string | null,
): Promise<{ tested: TestedScenario[]; failures: ClassifiedFailure[] }> {
  const tested: TestedScenario[] = [];
  const failures: ClassifiedFailure[] = [];

  for (const sourced of scenarios) {
    let result: ScenarioResult;
    try {
      result = await runner.runScenario(sourced.scenario);
    } catch (error) {
      if (!(error instanceof ScenarioRefused)) throw error;
      tested.push({
        scenario: sourced.scenario,
        source: sourced.source,
        passed: false,
        failures: [{ at: 'bridge', message: error.message }],
        refused: error.message,
      });
      failures.push({
        kind: 'test-wrong',
        test: sourced.scenario.name,
        failures: [{ at: 'bridge', message: error.message }],
      });
      continue;
    }

    tested.push({
      scenario: sourced.scenario,
      source: sourced.source,
      passed: result.passed,
      failures: result.failures,
      refused: null,
    });
    if (result.passed) continue;

    failures.push({
      kind: classify(result, engineBroken),
      test: sourced.scenario.name,
      failures: result.failures,
    });
  }

  return { tested, failures };
}

/**
 * Whose fault a failure is.
 *
 * The order matters. A broken engine explains everything after it, so it is
 * asked first. Then the ways a scenario can be *this package's* mistake: a board
 * the index cannot build, a question no step answered, a `decide` step that met
 * a different question or one the runner cannot script, a target the engine
 * never offered — all of which say "the generator is wrong", never "the card is
 * wrong". Only then is the card itself on the hook.
 */
export function classify(result: ScenarioResult, engineBroken: string | null): FailureKind {
  if (engineBroken !== null) return 'engine-bug';
  const messages = result.failures.map((failure) => failure.message);
  if (result.failures.some((failure) => failure.at === 'setup')) return 'test-wrong';
  if (
    messages.some((message) =>
      /is not one of the choices on offer|has no answer for it|is not on offer|the scenario has no answer|not a legal target|the step answers `|the game is asking nothing|is not scriptable/i.test(
        message,
      ),
    )
  ) {
    return 'test-wrong';
  }
  return 'card-compile-wrong';
}

/**
 * The scenarios this package's generator wrote wrong — `test-wrong` failures —
 * by name. They say nothing about the card, and they are the generator's to-do
 * list.
 */
export function generatorWrong(review: CardReview): ReadonlySet<string> {
  return failedAs(review, ['test-wrong']);
}

/**
 * The scenarios never committed, by name: the generator's mistakes, and the
 * ones that fail on a line the card records as `unsupported` — that card is
 * `partial`, and its gap is in `support.json`, not in a test that cannot pass.
 */
export function uncommitted(review: CardReview): ReadonlySet<string> {
  return failedAs(review, ['test-wrong', 'vocabulary-gap']);
}

/**
 * Why a card has no committed scenario at all, or `null` when it has one.
 *
 * A card with nothing in `data/cards/tests/` was never played, so its verdict is
 * the compile's word alone; whoever reads `supported` next to it has to be told,
 * in the generator's own reasons for every scenario it skipped or dropped.
 */
export function uncommittedReason(review: CardReview): string | null {
  const dropped = uncommitted(review);
  if (review.scenarios.length > dropped.size) return null;
  const why = [
    ...review.skipped.map((it) => `${it.what}: ${it.why}`),
    ...[...dropped].map((name) => `"${name}" failed for a reason not the card's`),
  ];
  return why.length === 0 ? 'the generator wrote nothing' : why.join('; ');
}

function failedAs(review: CardReview, kinds: readonly FailureKind[]): ReadonlySet<string> {
  return new Set(
    review.failures.filter((failure) => kinds.includes(failure.kind)).map((it) => it.test),
  );
}

/**
 * Whether a card already records a vocabulary gap, which its failures are
 * attributed to rather than to a bad translation.
 *
 * A card with an `unsupported` line compiled as far as the DSL goes: the rest of
 * it may be perfect, and the failing behaviour is the line nobody could write.
 * Sending that to a model again would ask it to invent the verb a third time.
 */
export function vocabularyGap(card: CardDef): readonly Ability[] {
  return card.abilities.filter((ability) => ability.kind === 'unsupported');
}

/**
 * The fixture canary: scenarios that use only the engine's own fixture cards.
 *
 * `engine/crates/engine/tests` and the rules corpus already pin these; what this
 * copy is for is the *session*. A review run points thousands of scenarios at
 * one `serve` process, and when one of them fails there are two explanations —
 * the card, or the engine — and the only cheap way to tell them apart is to play
 * something whose outcome is not in question. If a fixture scenario fails, the
 * engine or the build is what changed, every failure in the run is the engine's,
 * and no recompile is attempted.
 *
 * They are written here rather than read off disk on purpose: a canary that
 * shares a source with the thing it is checking is not a canary.
 */
export function fixtureCanary(): Scenario[] {
  return [
    {
      name: 'canary: a 2/2 attacking an empty board takes two',
      setup: {
        players: [{ battlefield: [{ card: 'fixture:grizzly-bears', label: 'bear' }] }, {}],
      },
      steps: [
        { kind: 'attack', attackers: [{ attacker: 'bear', defender: 1 }] },
        { kind: 'passUntil', phase: 'postcombatMain' },
      ],
      expect: [
        { kind: 'life', player: 1, value: 18 },
        { kind: 'tapped', card: 'bear', tapped: true },
      ],
    },
    {
      name: 'canary: the second of two bolts at one bear fizzles',
      setup: {
        players: [
          {
            hand: [
              { card: 'fixture:lightning-strike', label: 'first' },
              { card: 'fixture:lightning-strike', label: 'second' },
            ],
            battlefield: [
              { card: 'fixture:mountain' },
              { card: 'fixture:mountain' },
              { card: 'fixture:mountain' },
              { card: 'fixture:mountain' },
            ],
          },
          { battlefield: [{ card: 'fixture:grizzly-bears', label: 'bear' }] },
        ],
      },
      steps: [
        { kind: 'cast', card: 'first', targets: ['bear'] },
        { kind: 'cast', card: 'second', targets: ['bear'] },
        { kind: 'resolveStack' },
      ],
      expect: [
        { kind: 'zone', card: 'bear', zone: 'graveyard' },
        { kind: 'life', player: 1, value: 20 },
        { kind: 'stackEmpty' },
      ],
    },
  ];
}

/**
 * Run the canary, and say what broke — `null` when the engine is fine.
 *
 * A canary the bridge *refuses* is a failure too: a scenario the engine cannot
 * read at all means the scenario DSL moved under this package's feet, which is
 * exactly the kind of thing worth stopping a run for.
 */
export async function runCanary(runner: ScenarioRunner): Promise<string | null> {
  const broken: string[] = [];
  for (const scenario of fixtureCanary()) {
    try {
      const result = await runner.runScenario(scenario);
      if (!result.passed) {
        broken.push(
          `${scenario.name}: ${result.failures.map((it) => `${it.at} ${it.message}`).join('; ')}`,
        );
      }
    } catch (error) {
      broken.push(`${scenario.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (broken.length === 0) return null;
  return `the engine failed its own fixture canary: ${broken.join(' | ')}`;
}

/** How one review run is driven. */
export interface ReviewOptions {
  readonly runner: ScenarioRunner;
  /** The canonical board the baseline generator builds against. */
  readonly board: BaselineBoard;
  /** Set when the fixture canary failed: no card is recompiled in that run. */
  readonly engineBroken: string | null;
  /**
   * The compiler, for a repair. `null` means test, classify and report only —
   * which is what a run with no credentials gets, and it is still worth doing:
   * a card whose tests fail is worth a report whether or not a model can be
   * asked again.
   */
  readonly compile?: Omit<CompileOptions, 'model'> | null;
  /** The models to escalate through, in order. Sonnet, then Opus. */
  readonly models?: readonly {
    readonly model: string;
    readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  }[];
  readonly log?: (message: string) => void;
}

/** What one card's tests are, and everything the loop decided about them. */
export interface ReviewOutcome {
  /** The card after any repair: what belongs on disk. */
  readonly card: CardDef;
  readonly review: CardReview;
  /** Every compiles that happened, counting the first; 1 means it held. */
  readonly compiles: number;
  readonly usage: readonly CompileUsage[];
  /** The baseline scenarios that were run, in order, for a caller writing them. */
  readonly scenarios: readonly Scenario[];
}

/**
 * Test a compiled card, and repair it if the tests say it is wrong.
 *
 * The loop is the issue's policy in one place: run the generated tests, classify
 * what failed, and send a failure that is the card's back to the model with the
 * previous answer and the engine's own words — up to three compiles, the second
 * of which is Opus at `xhigh`. A failure that is this package's, a vocabulary
 * gap, or an engine the canary already caught is never sent anywhere.
 *
 * A repair needs the card's bundle, because the repair is a compile: the model
 * is shown the card again, so it is shown exactly what it was shown the first
 * time.
 */
export async function reviewAndRepair(
  card: CardDef,
  bundle: CompileBundle | null,
  options: ReviewOptions,
): Promise<ReviewOutcome> {
  const log = options.log ?? ((): void => undefined);
  // Every repair is Opus at `xhigh`, because every repair is a card Sonnet
  // already got wrong once: the expensive model is spent on the cards the cheap
  // one failed, and on nothing else. Two repairs at most, so three compiles.
  const models = options.models ?? [{ model: ESCALATED_MODEL, effort: ESCALATED_EFFORT }];

  let current = card;
  let compiles = 1;
  const usage: CompileUsage[] = [];
  let tested: TestedScenario[] = [];
  let failures: ClassifiedFailure[] = [];
  let skipped: SkippedScenario[] = [];
  let scenarios: Scenario[] = [];

  for (let attempt = 0; attempt < MAX_COMPILES; attempt += 1) {
    const generated = baselineScenarios(current, options.board);
    skipped = [...generated.skipped];
    scenarios = [...generated.scenarios];
    const sourced: SourcedScenario[] = scenarios.map((scenario) => ({
      source: 'baseline',
      index: 1,
      scenario,
    }));
    const run = await runTests(options.runner, sourced, options.engineBroken);
    tested = run.tested;
    failures = run.failures.map((failure) =>
      // A card that already records a gap is not a card to ask about again: the
      // failing behaviour is the line nobody could write, and a model asked
      // twice already said so.
      vocabularyGap(current).length > 0 && failure.kind === 'card-compile-wrong'
        ? { ...failure, kind: 'vocabulary-gap' as const }
        : failure,
    );

    const repairable =
      options.compile != null &&
      options.compile !== null &&
      bundle !== null &&
      options.engineBroken === null &&
      failures.some((failure) => failure.kind === 'card-compile-wrong');
    if (!repairable || attempt === MAX_COMPILES - 1) break;

    const step = models[Math.min(attempt, models.length - 1)];
    if (step === undefined) break;
    log(
      `  ${current.name}: ${String(failures.length)} failing test(s) — recompiling on ${step.model}`,
    );
    try {
      const repaired = await compileWithModel(bundle, {
        ...options.compile,
        model: step.model,
        ...(step.effort === undefined ? {} : { effort: step.effort }),
        recompile: {
          previous: current.abilities,
          failingTests: failures.map((failure) => ({
            test: failure.test,
            failures: failure.failures,
          })),
          engineErrors: [],
        },
      });
      current = repaired.card;
      usage.push(repaired.usage);
      compiles += 1;
    } catch (error) {
      log(`  ${current.name}: ${describe(error)}`);
      break;
    }
  }

  const review: CardReview = {
    name: current.name,
    key: current.key,
    scenarios: tested,
    skipped,
    failures,
    status: reviewStatus(current, failures),
    markdown: '',
  };
  return {
    card: current,
    review: { ...review, markdown: report(review) },
    compiles,
    usage,
    scenarios,
  };
}

/**
 * The verdict a tested card comes to.
 *
 * A failure that is the translation's makes it `needs-review`. Otherwise the
 * card's own record stands: a card with an `unsupported` line is `partial`
 * whether its tests pass or fail only on that line (a `vocabulary-gap`), so the
 * test verdict never overwrites the record of a gap that `cards gaps` reads.
 */
export function reviewStatus(card: CardDef, failures: readonly ClassifiedFailure[]): ReviewStatus {
  if (failures.some((failure) => failure.kind === 'card-compile-wrong')) return 'needs-review';
  return card.abilities.some((ability) => ability.kind === 'unsupported') ? 'partial' : 'supported';
}

/**
 * The report a human reads for a card that did not come out clean.
 *
 * Written to be read *instead of* the card file: the oracle text, the abilities
 * in `text` order next to the scenarios that disagree with them, and the line
 * the failing scenario ended at.
 */
export function report(review: CardReview): string {
  const lines = [
    `# ${review.name}`,
    '',
    `- key: \`${review.key}\``,
    `- status: **${review.status}**`,
    `- scenarios: ${String(review.scenarios.length)} (${String(review.scenarios.filter((it) => it.passed).length)} passed)`,
    '',
  ];

  const failed = review.scenarios.filter((scenario) => !scenario.passed);
  if (failed.length > 0) {
    lines.push('## Failing scenarios', '');
    for (const scenario of failed) {
      const kind = review.failures.find((failure) => failure.test === scenario.scenario.name)?.kind;
      lines.push(
        `### ${scenario.scenario.name}`,
        '',
        `- classified as: \`${kind ?? 'unknown'}\``,
        '',
      );
      for (const failure of scenario.failures) {
        lines.push(`- \`${failure.at}\`: ${failure.message}`);
      }
      lines.push('', '```json', JSON.stringify(scenario.scenario, null, 2), '```', '');
    }
  }

  if (review.skipped.length > 0) {
    lines.push('## Scenarios that could not be written', '');
    for (const skip of review.skipped) lines.push(`- \`${skip.what}\`: ${skip.why}`);
    lines.push('');
  }

  if (review.failures.length === 0) {
    lines.push('## Nothing to report', '', 'Every scenario the generator could write passed.', '');
  }
  return lines.join('\n');
}

/** A failure of one attempt, in the words a log line can carry. */
function describe(error: unknown): string {
  if (error instanceof CompileError) {
    const stopped = unavailableReason(error);
    return stopped ?? `${error.message} (${String(error.violations.length)} violation(s))`;
  }
  return error instanceof Error ? error.message : String(error);
}
