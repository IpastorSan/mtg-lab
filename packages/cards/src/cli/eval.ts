/**
 * `cards eval` — what the compiler is worth, measured against hand-verified
 * cards.
 *
 * A compile that validates is not a compile that is *right*: the schema says the
 * shape is legal, `validate_card` says the engine would load it, and neither can
 * say whether the abilities mean what the oracle text means. The only thing that
 * can is a set of cards somebody read by hand — the engine's own examples in
 * `engine/crates/carddsl/examples/` are exactly that, hand-written, reviewed and
 * loaded by every test in `engine/crates/engine/tests` — so this compares the
 * compiler's output for those cards against the hand-written answer.
 *
 * Two numbers, because they fail differently:
 *
 * - **Exact match**: the abilities the compiler wrote are the ones a human wrote,
 *   field for field. A compile that is right but spelled differently (an
 *   equivalent selector, a different effect order) is a prompt worth improving
 *   rather than a bug, which is why it is reported apart from the second number.
 * - **Test pass rate**: how many of the card's generated scenarios hold. That is
 *   the number that matters for a *new* card, where there is no hand-written
 *   answer to compare with.
 *
 * Both are grouped by prompt version — the `compilerVersion` inside each
 * compiled card's `meta` — because the question a eval is asked is almost always
 * "is this prompt better than the last one".
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import { COMPILED_DIR } from '../compile/cache.js';
import { compiledFileName } from '../compile/cache.js';
import { loadCorpus } from '../compile/corpus.js';
import { EXAMPLE_DIR } from '../compile/prompt.js';
import { baselineBoard, baselineScenarios, type BaselineBoard } from '../compile/tests/baseline.js';
import { BridgeRunner, FIXTURE_DIR } from '../compile/tests/bridge.js';
import { runCanary, runTests } from '../compile/tests/review.js';
import type { SourcedScenario } from '../compile/tests/scenario.js';
import { type CliCommand } from './command.js';
import { percent, preview, table } from './render.js';

/** How many hand-verified cards the milestone asks for. */
export const EVAL_SET_TARGET = 30;

const OPTIONS = {
  dir: { type: 'string' },
  limit: { type: 'string' },
  'no-tests': { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
} as const;

/** What one card of the set came to. */
export interface EvalResult {
  readonly name: string;
  readonly key: string;
  /** `true` when there is a compiled card for it at all. */
  readonly compiled: boolean;
  /** The abilities agree with the hand-written ones, field for field. */
  readonly exact: boolean;
  /** Which ability indices differ; empty when `exact`. */
  readonly differing: readonly number[];
  readonly tests: number;
  readonly passing: number;
  /** The prompt version the compiled card carries, or `unknown`. */
  readonly version: string;
}

export const evalCommand: CliCommand = {
  name: 'eval',
  describe:
    'hand-verified cards: exact-match and test-pass rate [--dir <dir>] [--no-tests] [--json]',

  async run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const root = repoRoot();
    const dir = values.dir ?? join(root, EXAMPLE_DIR);
    const expected = readCardsIn(dir);
    const limit = values.limit === undefined ? expected.length : Number(values.limit);
    const compiled = new Map(
      loadCorpus([join(root, COMPILED_DIR)]).cards.map((it) => [it.key, it]),
    );
    const chosen = expected.slice(0, limit);
    // The board the generated scenarios are built against is the compiled
    // corpus's, not the set's: a card's tests need the basics and a creature to
    // point at, and those are whatever the engine actually has loaded.
    const board = baselineBoard([...compiled.values()]);

    const runner = values['no-tests']
      ? null
      : await BridgeRunner.start([COMPILED_DIR], [FIXTURE_DIR]);
    const engineBroken = runner === null ? null : await runCanary(runner);
    const results: EvalResult[] = [];

    try {
      for (const card of chosen) {
        const found = compiled.get(card.key) ?? null;
        const { tests, passing } =
          runner === null ? { tests: 0, passing: 0 } : await runBaseline(runner, found, board);
        results.push({
          name: card.name,
          key: card.key,
          compiled: found !== null,
          exact: found !== null && sameAbilities(found, card),
          differing: found === null ? [] : differingAbilities(found, card),
          tests,
          passing,
          version: found?.meta.compilerVersion ?? 'unknown',
        });
      }
    } finally {
      await runner?.stop();
    }

    if (values.json) {
      console.log(JSON.stringify({ set: dir, target: EVAL_SET_TARGET, results }, null, 2));
      return;
    }

    const exact = results.filter((result) => result.exact).length;
    const tested = results.reduce((sum, result) => sum + result.tests, 0);
    const passing = results.reduce((sum, result) => sum + result.passing, 0);
    const lines = [
      table([
        ['hand-verified cards in the set', String(expected.length)],
        [
          `of the ${String(EVAL_SET_TARGET)} the milestone asks for`,
          percent(expected.length, EVAL_SET_TARGET),
        ],
        ['evaluated', String(results.length)],
        [
          'compiled',
          `${String(results.filter((r) => r.compiled).length)}/${String(results.length)}`,
        ],
        [
          'exact match',
          `${String(exact)}/${String(results.length)} (${percent(exact, results.length)})`,
        ],
        ['scenarios passing', `${String(passing)}/${String(tested)} (${percent(passing, tested)})`],
      ]),
    ];

    lines.push('', '  exact  tests        version          card');
    for (const result of results) {
      lines.push(
        `  ${result.exact ? '  yes' : '   no'}  ${`${String(result.passing)}/${String(result.tests)}`.padStart(5)}  ` +
          `${result.version.padEnd(15)}  ${result.name}`,
      );
    }

    const wrong = results
      .filter((result) => !result.exact)
      .map((result) =>
        result.compiled
          ? `${result.name}: ability ${result.differing.join(', ') || '—'} differs from the hand-written card`
          : `${result.name}: not compiled at all, so there is nothing to compare`,
      );
    if (wrong.length > 0) lines.push('', preview('Not what a human wrote', wrong));
    if (expected.length < EVAL_SET_TARGET) {
      lines.push(
        '',
        `  ${String(EVAL_SET_TARGET - expected.length)} more hand-verified card(s) are needed: the set is the`,
        "  engine's own examples, and every one of them was written by a person. Copying the",
        '  compiled output into the set would make the number meaningless.',
      );
    }
    if (engineBroken !== null) lines.push('', engineBroken);
    console.log(lines.join('\n'));
  },
};

/** Run a card's generated baseline scenarios, without writing anything. */
async function runBaseline(
  runner: BridgeRunner,
  card: CardDef | null,
  board: BaselineBoard,
): Promise<{ tests: number; passing: number }> {
  if (card === null) return { tests: 0, passing: 0 };
  const scenarios: SourcedScenario[] = baselineScenarios(card, board).scenarios.map((scenario) => ({
    source: 'baseline',
    index: 1,
    scenario,
  }));
  const { tested } = await runTests(runner, scenarios, null);
  return { tests: tested.length, passing: tested.filter((it) => it.passed).length };
}

/** Every card file in a directory, as `CardDef`s. */
export function readCardsIn(dir: string): CardDef[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as CardDef);
}

/** Whether the two cards' abilities are the same, field for field. */
export function sameAbilities(compiled: CardDef, expected: CardDef): boolean {
  return JSON.stringify(compiled.abilities) === JSON.stringify(expected.abilities);
}

/** Which abilities differ, by index, for a report that names them. */
export function differingAbilities(compiled: CardDef, expected: CardDef): number[] {
  const differing: number[] = [];
  const length = Math.max(compiled.abilities.length, expected.abilities.length);
  for (let index = 0; index < length; index += 1) {
    const left = JSON.stringify(compiled.abilities[index] ?? null);
    const right = JSON.stringify(expected.abilities[index] ?? null);
    if (left !== right) differing.push(index);
  }
  return differing;
}

/** The file a card's compiled form is expected at, for a report that links it. */
export function evalSibling(card: CardDef): string {
  return compiledFileName(card.name, card.key);
}
