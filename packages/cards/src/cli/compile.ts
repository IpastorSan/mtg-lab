/**
 * `cards compile` — oracle text into the card DSL, and `cards coverage`.
 *
 * Arguments in, a report out; the policy is `compile/run.ts`'s. Two things this
 * module does decide, because they are about the command line rather than about
 * compiling:
 *
 * - **Which source.** `--source pool` (the default) is the pool database with
 *   the Scryfall cache chained behind it, because a starter deck contains cards
 *   that are not Standard-legal and so are not in the pool at all — 73 of the
 *   269, which is a quarter of the benchmark. `--source scryfall-cache` is the
 *   cache alone, which is what a machine with no `data/cards.sqlite` has.
 * - **Whether there is a client at all.** A dry run builds no client and opens no
 *   bridge, so it works with no credentials and no engine built, which is the
 *   only reason it is worth having. A real run with no credentials does not fail
 *   either: it compiles everything the fast path can take, writes it, and reports
 *   the rest as still to do. Half a deck for free is worth having, and an error
 *   there would mean a machine without a key could produce nothing at all.
 */

import { join } from 'node:path';
import { parseArgs } from 'node:util';

import Anthropic from '@anthropic-ai/sdk';
import { EngineClient, repoRoot, schemaBundle, type CardDef } from '@mtg-lab/engine-client';

import { COMPILED_DIR, SUPPORT_PATH, writeSupport } from '../compile/cache.js';
import {
  CACHE_READ_MULTIPLIER,
  CACHE_WRITE_MULTIPLIER,
  DEFAULT_MODEL,
  MODEL_PRICES,
} from '../compile/compiler.js';
import { bundleDirName, writeAgentBundles } from '../compile/agent-bundles.js';
import { buildBundle, withFewShots } from '../compile/bundle.js';
import { loadCorpus, type CompiledCorpus } from '../compile/corpus.js';
import { distinctCards, readDeck } from '../compile/decks.js';
import {
  runCompile,
  systemPromptTokens,
  totalsOf,
  type CardOutcome,
  type Target,
} from '../compile/run.js';
import { EXAMPLE_DIR } from '../compile/prompt.js';
import { PoolCardSource, ScryfallCacheCardSource, type CardSource } from '../compile/source.js';
import { BridgeRunner, FIXTURE_DIR, TOKEN_DIR, jsonFilesIn } from '../compile/tests/bridge.js';
import { TestRun, type TestedCard } from '../compile/tests/session.js';
import { openPoolDb } from '../db/schema.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { percent, preview, table } from './render.js';

const OPTIONS = {
  ...DB_OPTION,
  deck: { type: 'string' },
  card: { type: 'string', multiple: true },
  'all-missing': { type: 'boolean', default: false },
  set: { type: 'string' },
  'agent-bundles': { type: 'string' },
  force: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  'no-tests': { type: 'boolean', default: false },
  model: { type: 'string', default: DEFAULT_MODEL },
  source: { type: 'string', default: 'pool' },
  limit: { type: 'string' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];

/** The card source the flags ask for, and the database it may be holding open. */
export interface OpenSource {
  readonly source: CardSource;
  /** A property rather than a method, so it can be destructured off safely. */
  readonly close: () => void;
}

/**
 * The card source a command's flags ask for.
 *
 * Exported because `cards test` and `cards eval` need the same one: a card's
 * facts come from the pool when there is a pool and off the Scryfall cache when
 * there is not, and that decision should not be taken twice.
 */
export function openSource(values: { readonly db: string; readonly source: string }): OpenSource {
  const cache = new ScryfallCacheCardSource();
  if (values.source === 'scryfall-cache') {
    return { source: cache, close: (): void => undefined };
  }
  if (values.source !== 'pool') {
    throw new Error(`--source must be 'pool' or 'scryfall-cache', not ${values.source}`);
  }
  const db = openPoolDb(values.db, { readOnly: true });
  return {
    source: new PoolCardSource(db, cache),
    close: (): void => {
      db.close();
    },
  };
}

/** `--limit`, for trying `--all-missing` on a handful before spending on 3,479. */
function limitOf(values: Values): number | undefined {
  if (values.limit === undefined) return undefined;
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit must be a whole number`);
  return limit;
}

/** The cards to compile, from whichever of the three selectors was given. */
function targetsOf(values: Values, source: CardSource, compiled: ReadonlySet<string>): Target[] {
  const chosen = [
    values.deck,
    values.card,
    values.set,
    values['all-missing'] ? '' : undefined,
  ].filter((value) => value !== undefined);
  if (chosen.length !== 1) {
    throw new Error(
      'give exactly one of --deck <file>, --card <name> (repeatable), --set <CODE>, --all-missing',
    );
  }

  if (values.deck !== undefined) {
    return distinctCards(readDeck(values.deck)).map((entry) => ({
      name: entry.name,
      copies: entry.copies,
    }));
  }
  if (values.card !== undefined) {
    return values.card.map((name) => ({ name, copies: 1 }));
  }
  if (values.set !== undefined) {
    if (source.setCards === undefined) {
      throw new Error(`--set needs a source that knows the pool; ${source.kind} does not`);
    }
    const cards = source.setCards(values.set);
    if (cards.length === 0) throw new Error(`no card of the pool is printed in ${values.set}`);
    return cards.map((card) => ({ name: card.name, copies: 1 }));
  }
  return allMissing(source, compiled, limitOf(values));
}

/**
 * Every Standard-legal card with no compiled file yet.
 *
 * Only a source that can enumerate a pool can answer this, which is a capability
 * on the interface rather than a class to test for: a directory of cached JSON
 * is a bag of files with no notion of a pool, and `--all-missing` over it would
 * silently mean "the 270 that happen to be on disk".
 */
function allMissing(
  source: CardSource,
  compiled: ReadonlySet<string>,
  limit: number | undefined,
): Target[] {
  if (source.standardCards === undefined) {
    throw new Error(`--all-missing needs a source that knows the pool; ${source.kind} does not`);
  }
  const missing = source
    .standardCards()
    .filter((card) => !compiled.has(card.oracleId))
    .map((card) => ({ name: card.name, copies: 1 }));
  return limit === undefined ? missing : missing.slice(0, limit);
}

function render(
  outcomes: readonly CardOutcome[],
  dryRun: boolean,
  model: string,
  source: CardSource,
): string {
  const totals = totalsOf(outcomes);
  const rows: [string, string][] = [
    ['source', source.kind],
    ['cards', String(totals.cards)],
    ['copies in deck', String(totals.copies)],
    [
      'fast path',
      `${String(totals.fastPath)} (${percent(totals.fastPath, totals.cards)} of cards, ` +
        `${percent(totals.fastPathCopies, totals.copies)} of copies)`,
    ],
    ['already cached', String(totals.cached)],
  ];
  if (totals.llm > 0 || !dryRun) rows.push(['compiled by the model', String(totals.llm)]);
  if (totals.wouldAsk > 0) rows.push(['still needs the model', String(totals.wouldAsk)]);
  if (totals.unknown > 0) rows.push(['not compiled', String(totals.unknown)]);

  const lines = [table(rows)];

  if (totals.wouldAsk > 0) {
    lines.push('', estimate(totals.wouldAsk, totals.promptTokens, model));
  }
  if (!dryRun && totals.llm > 0) {
    lines.push('', `  cost: $${totals.costUsd.toFixed(4)} on ${model}`);
  }

  if (dryRun) {
    // The point of a dry run is knowing *why* a card costs money, so it names
    // the line that kept each one off the fast path.
    const blocked = outcomes
      .filter((outcome) => outcome.blockers.length > 0)
      .map((outcome) => `${outcome.name}: ${outcome.blockers[0] ?? ''}`);
    if (blocked.length > 0) lines.push('', preview('Needs the model, because of', blocked));
  }

  const unsupported = outcomes
    .filter((outcome) => outcome.card?.support.status === 'partial')
    .map((outcome) => outcome.name);
  if (unsupported.length > 0)
    lines.push('', preview('Partial (has unsupported abilities)', unsupported));

  const failed = outcomes
    .filter((outcome) => outcome.error !== null)
    .map((outcome) => `${outcome.name}: ${outcome.error ?? ''}`);
  if (failed.length > 0) lines.push('', preview('Not compiled', failed));

  return lines.join('\n');
}

/**
 * What a dry run thinks the real run would cost.
 *
 * Tokens are approximated at four characters each rather than counted with
 * `messages.countTokens`, because that is an API call and a dry run makes none —
 * it is good to about 10%, which is the precision the number is read at. Output
 * is guessed at a quarter of the input, which is what a card-sized answer to a
 * card-sized question comes to.
 */
function estimate(cards: number, promptTokens: number, model: string): string {
  const price = MODEL_PRICES[model];
  const system = systemPromptTokens();
  const lines = [
    '  estimated, at ~4 characters per token (no API call was made):',
    `    system prompt: ${system.toLocaleString('en')} tokens, cached after the first card`,
    `    card turns:    ${promptTokens.toLocaleString('en')} tokens over ${String(cards)} cards`,
  ];
  if (price === undefined) {
    lines.push(`    cost:          unknown — no price on file for ${model}`);
    return lines.join('\n');
  }

  // The system block is written to the cache once and read once per card after
  // that; a cache write bills at ~1.25x an input token and a read at ~0.1x.
  const cacheWrite = (system * price.input * CACHE_WRITE_MULTIPLIER) / 1_000_000;
  const cacheReads =
    (system * Math.max(0, cards - 1) * price.input * CACHE_READ_MULTIPLIER) / 1_000_000;
  const turns = (promptTokens * price.input) / 1_000_000;
  const output = (promptTokens * 0.25 * price.output) / 1_000_000;
  lines.push(
    `    cost:          ~$${(cacheWrite + cacheReads + turns + output).toFixed(2)} on ${model}`,
  );
  return lines.join('\n');
}

/** The bridge, or `null` when the engine has not been built in this checkout. */
function engineOrNull(): EngineClient | null {
  try {
    return EngineClient.start();
  } catch {
    return null;
  }
}

export const compileCommand: CliCommand = {
  name: 'compile',
  describe:
    'oracle text → card DSL [--deck <file> | --card <name> | --set <CODE> | --all-missing] ' +
    '[--force] [--dry-run] [--model] [--source pool|scryfall-cache] [--agent-bundles <dir>]',

  async run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const root = repoRoot();
    const dryRun = values['dry-run'];
    const agentDir = values['agent-bundles'];
    const { source, close } = openSource(values);

    // No client and no bridge on a dry run: it must work with no credentials
    // and no engine built, or it is not worth having. The agent route asks no
    // model either: what the fast path cannot take becomes a bundle instead.
    const client = dryRun || agentDir !== undefined ? null : new Anthropic();
    const engine = dryRun ? null : engineOrNull();
    if (!dryRun && engine === null) {
      console.log('No `mtg-engine` binary: skipping the bridge check (`ajv` still runs).');
    }

    try {
      // The corpus first, so `--all-missing` can ask it what is already on disk
      // rather than reading and parsing the same directory a second time.
      const corpus = loadCorpus([join(root, COMPILED_DIR), join(root, EXAMPLE_DIR)], source);
      const compiled = new Set(corpus.cards.map((card) => card.key));
      const targets = targetsOf(values, source, compiled);
      const outcomes = await runCompile(targets, {
        source,
        corpus,
        compiledDir: join(root, COMPILED_DIR),
        schemaVersion: schemaBundle().schemaVersion,
        dryRun,
        force: values.force,
        model: values.model,
        validator: engine,
        compile:
          client === null ? null : { client, validator: engine, log: (line) => console.log(line) },
        log: (line) => console.log(line),
      });

      const written = outcomes
        .map((outcome) => outcome.card)
        .filter((card): card is CardDef => card !== null);

      if (agentDir !== undefined) {
        console.log(exportBundles(agentDir, outcomes, { source, corpus, dryRun }));
      }

      if (dryRun) {
        if (agentDir === undefined) console.log(render(outcomes, dryRun, values.model, source));
        return;
      }

      // The tests, and the verdicts they come to. A run with a bridge tests
      // every card it just wrote and rewrites `support.json` from what the
      // tests said; a run without one — no engine built — still writes what the
      // compiler produced, because a card that is `needs-review` only because
      // nobody could test it would be a lie.
      // The agent route's own table was printed above; the model's cost
      // estimate would only be noise next to it.
      const summary = agentDir === undefined ? render(outcomes, dryRun, values.model, source) : '';
      if (values['no-tests'] || engine === null || written.length === 0) {
        writeSupport(join(root, SUPPORT_PATH), written);
        if (summary !== '') console.log(summary);
        return;
      }

      await engine.loadCards({
        paths: [
          ...jsonFilesIn(COMPILED_DIR),
          ...jsonFilesIn(FIXTURE_DIR),
          ...jsonFilesIn(TOKEN_DIR),
        ],
      });
      const tests = await TestRun.open({
        root,
        source,
        write: true,
        runner: BridgeRunner.attach(engine),
        compile:
          client === null ? null : { client, validator: engine, log: (line) => console.log(line) },
        log: (line) => console.log(line),
      });
      const results: TestedCard[] = [];
      for (const card of written) results.push(await tests.test(card));
      tests.writeSupport(results);

      if (summary !== '') console.log(summary);
      console.log('', reviewSummary(results));
    } finally {
      close();
      await engine?.stop();
    }
  },
};

/**
 * Write one agent bundle per card the run left for the model, or with
 * `--dry-run` only list them. Run after `runCompile`, so the fast path has
 * written what it can, and so the neighbours come from a corpus that already
 * holds every card the run compiled.
 */
function exportBundles(
  dir: string,
  outcomes: readonly CardOutcome[],
  context: { source: CardSource; corpus: CompiledCorpus; dryRun: boolean },
): string {
  const items = outcomes
    .filter((outcome) => outcome.route === 'would-ask')
    .flatMap((outcome) => {
      const input = context.source.get(outcome.name);
      return input === null
        ? []
        : [
            {
              bundle: withFewShots(buildBundle(input), context.corpus),
              blockers: outcome.blockers,
            },
          ];
    });
  const names = items.map((item) =>
    bundleDirName(item.bundle.input.name, item.bundle.input.oracleId),
  );
  if (!context.dryRun) writeAgentBundles(dir, items, schemaBundle().schemaVersion);

  const lines = [
    table([
      ['cards', String(outcomes.length)],
      ['already compiled', String(outcomes.filter((it) => it.route === 'cached').length)],
      [
        'fast path',
        String(
          outcomes.filter((it) => it.route === 'fastpath' || it.route === 'would-fastpath').length,
        ),
      ],
      [context.dryRun ? 'bundles that would be written' : 'bundles written', String(names.length)],
    ]),
  ];
  if (names.length > 0) {
    lines.push(
      '',
      preview(context.dryRun ? `Would export to ${dir}` : `Exported to ${dir}`, names, Infinity),
    );
  }
  const unknown = outcomes.filter((outcome) => outcome.route === 'unknown');
  if (unknown.length > 0) {
    lines.push(
      '',
      preview(
        'Not exported',
        unknown.map((it) => `${it.name}: ${it.error ?? ''}`),
      ),
    );
  }
  if (!context.dryRun && names.length > 0) {
    lines.push(
      '',
      `Next: translate them (see ${dir}/README.md), then \`pnpm cards ingest ${dir}\`.`,
    );
  }
  return lines.join('\n');
}

/** What the review loop made of a compile run's cards. */
function reviewSummary(results: readonly TestedCard[]): string {
  const scenarios = results.flatMap((result) => result.review.scenarios);
  const passing = scenarios.filter((scenario) => scenario.passed).length;
  const needsReview = results.filter((result) => result.review.status === 'needs-review');
  const rows: [string, string][] = [
    ['tested', String(results.length)],
    [
      'scenarios',
      `${String(scenarios.length)} (${String(passing)} passed, ${percent(passing, scenarios.length)})`,
    ],
    ['needs review', String(needsReview.length)],
    ['recompiled by the loop', String(results.filter((result) => result.compiles > 1).length)],
  ];
  const lines = [table(rows)];
  if (needsReview.length > 0) {
    lines.push(
      '',
      preview(
        'Needs review, with a report in data/cards/review/',
        needsReview.map((result) => result.card.name),
      ),
    );
  }
  return lines.join('\n');
}
