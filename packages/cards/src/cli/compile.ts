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

import {
  COMPILED_DIR,
  SUPPORT_PATH,
  compiledKeys,
  readSupport,
  writeSupport,
} from '../compile/cache.js';
import { DEFAULT_MODEL, MODEL_PRICES } from '../compile/compiler.js';
import { loadCorpus } from '../compile/corpus.js';
import { distinctCards, readDeck } from '../compile/decks.js';
import {
  runCompile,
  systemPromptTokens,
  totalsOf,
  type CardOutcome,
  type Target,
} from '../compile/run.js';
import { PoolCardSource, ScryfallCacheCardSource, type CardSource } from '../compile/source.js';
import { openPoolDb } from '../db/schema.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { preview, table } from './render.js';

/** The hand-written cards the corpus is seeded from. */
const EXAMPLE_DIR = 'engine/crates/carddsl/examples';

const OPTIONS = {
  ...DB_OPTION,
  deck: { type: 'string' },
  card: { type: 'string', multiple: true },
  'all-missing': { type: 'boolean', default: false },
  force: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  model: { type: 'string', default: DEFAULT_MODEL },
  source: { type: 'string', default: 'pool' },
  limit: { type: 'string' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];

/** The card source the flags ask for, and the database it may be holding open. */
interface OpenSource {
  readonly source: CardSource;
  /** A property rather than a method, so it can be destructured off safely. */
  readonly close: () => void;
}

function openSource(values: Values): OpenSource {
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
function targetsOf(values: Values, root: string, source: CardSource): Target[] {
  const chosen = [values.deck, values.card, values['all-missing'] ? '' : undefined].filter(
    (value) => value !== undefined,
  );
  if (chosen.length !== 1) {
    throw new Error('give exactly one of --deck <file>, --card <name> (repeatable), --all-missing');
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
  return allMissing(root, source, values.db, limitOf(values));
}

/**
 * Every card in the pool that has no compiled file yet.
 *
 * Only the pool can answer this — the Scryfall cache is a bag of files with no
 * notion of a pool — so `--all-missing --source scryfall-cache` is refused
 * rather than silently compiling the 270 cards that happen to be on disk.
 */
function allMissing(
  root: string,
  source: CardSource,
  dbPath: string,
  limit: number | undefined,
): Target[] {
  if (!(source instanceof PoolCardSource)) {
    throw new Error('--all-missing needs the pool database; drop --source scryfall-cache');
  }
  const done = compiledKeys(join(root, COMPILED_DIR));

  const db = openPoolDb(dbPath, { readOnly: true });
  try {
    const missing = db
      .prepare('SELECT oracle_id, name FROM cards WHERE legal_standard = 1 ORDER BY name')
      .all()
      .filter((row) => !done.has(String(row['oracle_id'])))
      .map((row) => ({ name: String(row['name']), copies: 1 }));
    return limit === undefined ? missing : missing.slice(0, limit);
  } finally {
    db.close();
  }
}

function render(outcomes: readonly CardOutcome[], dryRun: boolean, model: string): string {
  const totals = totalsOf(outcomes);
  const pct = (part: number, whole: number): string =>
    whole === 0 ? '—' : `${((100 * part) / whole).toFixed(1)}%`;

  const rows: [string, string][] = [
    ['cards', String(totals.cards)],
    ['copies in deck', String(totals.copies)],
    [
      'fast path',
      `${String(totals.fastPath)} (${pct(totals.fastPath, totals.cards)} of cards, ` +
        `${pct(totals.fastPathCopies, totals.copies)} of copies)`,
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
  const cacheWrite = (system * price.input * 1.25) / 1_000_000;
  const cacheReads = (system * Math.max(0, cards - 1) * price.input * 0.1) / 1_000_000;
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
    'oracle text → card DSL [--deck <file> | --card <name> | --all-missing] ' +
    '[--force] [--dry-run] [--model] [--source pool|scryfall-cache]',

  async run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const root = repoRoot();
    const dryRun = values['dry-run'];
    const { source, close } = openSource(values);

    // No client and no bridge on a dry run: it must work with no credentials
    // and no engine built, or it is not worth having.
    const client = dryRun ? null : new Anthropic();
    const engine = dryRun ? null : engineOrNull();
    if (!dryRun && engine === null) {
      console.log('No `mtg-engine` binary: skipping the bridge check (`ajv` still runs).');
    }

    try {
      const targets = targetsOf(values, root, source);
      const corpus = loadCorpus([join(root, COMPILED_DIR), join(root, EXAMPLE_DIR)], source);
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

      if (!dryRun) {
        const written = outcomes
          .map((outcome) => outcome.card)
          .filter((card): card is CardDef => card !== null);
        writeSupport(join(root, SUPPORT_PATH), written);
      }
      console.log(render(outcomes, dryRun, values.model));
    } finally {
      close();
      await engine?.stop();
    }
  },
};

/**
 * `cards coverage` — how much of a deck the engine can actually play.
 *
 * The minimal form: `support.json` joined to a deck list, counted by card and by
 * copy. It lives here rather than in its own module because it is the same two
 * files `compile` already reads, and it answers the question `compile` leaves
 * open — "so can we play this deck yet?". The per-ability breakdown and the gap
 * report are MTG-23's.
 */
export const coverageCommand: CliCommand = {
  name: 'coverage',
  describe: 'how much of a deck the engine can play [--deck <file>]',

  run(argv) {
    const { values } = parseArgs({
      args: [...argv],
      options: { deck: { type: 'string' } },
    });
    if (values.deck === undefined) throw new Error('give --deck <file>');

    const support = readSupport(join(repoRoot(), SUPPORT_PATH));
    const byName = new Map(Object.values(support).map((entry) => [entry.name, entry] as const));

    const cards = distinctCards(readDeck(values.deck));
    const rows: [string, string][] = [];
    let playableCards = 0;
    let playableCopies = 0;
    let copies = 0;
    const missing: string[] = [];

    for (const card of cards) {
      copies += card.copies;
      const entry = byName.get(card.name);
      // `partial` still loads and still plays; it is the abilities inside it
      // that are missing, which is what `cards gaps` will report.
      if (entry === undefined) missing.push(card.name);
      else {
        playableCards += 1;
        playableCopies += card.copies;
      }
    }

    const pct = (part: number, whole: number): string =>
      whole === 0 ? '—' : `${((100 * part) / whole).toFixed(1)}%`;
    rows.push(
      [
        'cards compiled',
        `${String(playableCards)}/${String(cards.length)} (${pct(playableCards, cards.length)})`,
      ],
      [
        'copies playable',
        `${String(playableCopies)}/${String(copies)} (${pct(playableCopies, copies)})`,
      ],
      [
        'of those, partial',
        String(cards.filter((card) => byName.get(card.name)?.status === 'partial').length),
      ],
    );

    const lines = [table(rows)];
    if (missing.length > 0) lines.push('', preview('Not compiled yet', missing));
    console.log(lines.join('\n'));
  },
};
