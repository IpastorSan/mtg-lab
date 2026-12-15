/**
 * `cards test` — run (and optionally rewrite) the generated tests of the cards
 * already compiled.
 *
 * The review loop belongs to the compile run, because a card is tested the
 * moment it is written. This command is the other door to the same loop, and it
 * earns its place twice over:
 *
 * - **A machine with no credentials compiles nothing**, so without it the thirty
 *   cards already in `data/cards/compiled/` could never be tested at all. The
 *   fast path's cards are exactly the ones whose behaviour nobody has checked.
 * - **A re-run is free.** A card's tests are a pure function of its compiled
 *   file, so re-testing is a reader over committed data — which is what makes it
 *   worth committing the tests in the first place.
 *
 * `--write` is what makes it a *run* rather than a report: the baseline
 * scenarios, the reports in `data/cards/review/` and the verdicts in
 * `support.json` are all written. Without it nothing on disk moves, which is
 * what a look before a change should be.
 */

import Anthropic from '@anthropic-ai/sdk';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import { COMPILED_DIR } from '../compile/cache.js';
import { loadCorpus } from '../compile/corpus.js';
import { distinctCards, readDeck } from '../compile/decks.js';
import { TestRun, type TestedCard } from '../compile/tests/session.js';
import { openSource } from './compile.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { listStandardStarters } from './starters.js';
import { percent, preview, table } from './render.js';

const OPTIONS = {
  ...DB_OPTION,
  deck: { type: 'string', multiple: true },
  card: { type: 'string', multiple: true },
  standard: { type: 'boolean', default: false },
  limit: { type: 'string' },
  write: { type: 'boolean', default: false },
  repair: { type: 'boolean', default: false },
  source: { type: 'string', default: 'pool' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];

export const testCommand: CliCommand = {
  name: 'test',
  describe:
    'run the generated tests of compiled cards, and with --write rewrite them [--deck <file> …] [--card <name> …] [--standard] [--write] [--repair]',

  async run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const root = repoRoot();
    const { source, close } = openSource({ ...values, db: values.db });
    const engine = values.repair ? new Anthropic() : null;

    const run = await TestRun.open({
      root,
      source,
      write: values.write,
      ...(engine === null ? {} : { compile: { client: engine, log: console.log } }),
      log: console.log,
    });

    try {
      if (run.engineBroken !== null) console.log(run.engineBroken);
      const cards = chooseCards(values, source, root);
      if (cards.length === 0) throw new Error('no compiled cards match; run `cards compile` first');
      console.log(`testing ${String(cards.length)} card(s)`);

      const results: TestedCard[] = [];
      for (const card of cards) results.push(await run.test(card));
      if (values.write) run.writeSupport(results);

      console.log(render(results, values.write, run.engineBroken !== null));
    } finally {
      await run.close();
      close();
    }
  },
};

/** The cards to test: a deck's, a few by name, or everything compiled. */
function chooseCards(
  values: Values,
  source: ReturnType<typeof openSource>['source'],
  root: string,
): CardDef[] {
  const dir = join(root, COMPILED_DIR);
  const byKey = new Map<string, CardDef>();
  const byName = new Map<string, CardDef>();
  for (const card of loadCorpus([dir]).cards) {
    byKey.set(card.key, card);
    byName.set(card.name.toLowerCase(), card);
  }

  const chosen: CardDef[] = [];
  const add = (card: CardDef | undefined): void => {
    if (card !== undefined && !chosen.includes(card)) chosen.push(card);
  };

  if (values.standard) {
    for (const path of listStandardStarters()) {
      for (const entry of distinctCards(readDeck(path))) {
        add(byName.get(entry.name.toLowerCase()));
      }
    }
  }
  for (const path of values.deck ?? []) {
    for (const entry of distinctCards(readDeck(path))) add(byName.get(entry.name.toLowerCase()));
  }
  for (const name of values.card ?? []) {
    const input = source.get(name);
    add(input === null ? undefined : byKey.get(input.oracleId));
  }

  if (values.standard || (values.deck ?? []).length > 0 || (values.card ?? []).length > 0) {
    return limit(chosen, values);
  }

  // Nothing was asked for: every compiled card, which is the whole corpus the
  // fast path has filled in and nobody has played.
  return limit(
    [...byKey.values()].sort((left, right) => left.name.localeCompare(right.name)),
    values,
  );
}

function limit(cards: readonly CardDef[], values: Values): CardDef[] {
  if (values.limit === undefined) return [...cards];
  const count = Number(values.limit);
  if (!Number.isInteger(count) || count < 1) throw new Error('--limit must be a whole number');
  return cards.slice(0, count);
}

/** The report a run prints: what held, what did not, and who has to look. */
export function render(
  results: readonly TestedCard[],
  wrote: boolean,
  engineBroken: boolean,
): string {
  const scenarios = results.flatMap((result) => result.review.scenarios);
  const passing = scenarios.filter((scenario) => scenario.passed).length;
  const count = (status: TestedCard['review']['status']): number =>
    results.filter((result) => result.review.status === status).length;
  const needsReview = results.filter((result) => result.review.status === 'needs-review');
  const repaired = results.filter((result) => result.compiles > 1);

  const lines = [
    table([
      ['cards tested', String(results.length)],
      [
        'scenarios',
        `${String(scenarios.length)} (${String(passing)} passed, ${percent(passing, scenarios.length)})`,
      ],
      ['cards supported', String(count('supported'))],
      ['cards partial (a vocabulary gap)', String(count('partial'))],
      ['cards needing review', String(needsReview.length)],
      ...(repaired.length === 0
        ? []
        : ([['repaired by the model', String(repaired.length)]] as [string, string][])),
      ['written', wrote ? 'tests, reports and support.json' : 'nothing (pass --write)'],
    ]),
  ];

  if (needsReview.length > 0) {
    lines.push(
      '',
      preview(
        'Needs review',
        needsReview.map((result) => {
          const kinds = [...new Set(result.review.failures.map((failure) => failure.kind))];
          return `${result.card.name} (${kinds.join(', ')})`;
        }),
      ),
    );
  }

  const testWrong = results
    .flatMap((result) => result.review.failures)
    .filter((failure) => failure.kind === 'test-wrong');
  if (testWrong.length > 0) {
    lines.push(
      '',
      preview(
        "Scenarios this package wrote wrong (not the card's fault)",
        testWrong.map((failure) => `${failure.test}: ${failure.failures[0]?.message ?? ''}`),
      ),
    );
  }
  if (engineBroken) lines.push('', 'No card was marked: the engine failed its own fixtures.');
  return lines.join('\n');
}
