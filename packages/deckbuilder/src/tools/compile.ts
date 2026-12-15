/**
 * `compile_missing_cards`: what each card the engine cannot simulate yet
 * needs, and the agent bundles for the ones a translation would fix.
 *
 * There is no API key on this machine, so compiling here means the agent
 * route (`docs/compiler.md` § The agent route): `cards compile
 * --agent-bundles` writes one `bundle.md` per card the fast path cannot take
 * — compiling the ones it can on the way — a Claude Code session translates
 * them, and `cards ingest` checks and tests what it wrote. This tool runs the
 * first step for the deck's missing cards and hands the user the rest.
 *
 * Only a card that was never compiled, or whose translation failed its tests
 * (`needs-review`), is helped by a translation. A `partial` or `unsupported`
 * card was translated as far as the DSL goes; what it lacks is engine or
 * vocabulary work, and the tool says so with the compiler's reasons instead of
 * exporting a bundle that could only come back the same.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

import { writeJson } from '@mtg-lab/arena';
import { repoRoot } from '@mtg-lab/engine-client';

import { cardOf, type Deck, type DeckEntry } from '../deck.js';
import { toListJson } from '../formats.js';
import { simulatable, type ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';

/** Where bundles are exported under a root: gitignored, one directory per deck. */
export const BUNDLES_DIR = 'data/cards/review/bundles';

/** What a missing card needs: a translation, or engine and vocabulary work. */
export type MissingRoute = 'translate' | 'engine';

export interface MissingCard {
  readonly name: string;
  readonly count: number;
  /** `not compiled yet`, `needs-review`, `partial` or `unsupported`. */
  readonly status: string;
  /** The compiler's reasons for that status, when it gave any. */
  readonly reasons: readonly string[];
  readonly route: MissingRoute;
}

export interface CompileMissingDetails {
  readonly missing: readonly MissingCard[];
  /** Where the bundles went; `null` when nothing needed translating. */
  readonly dir: string | null;
  /** The bundle directories in `dir`, by name. */
  readonly bundles: readonly string[];
  /** Cards the fast path compiled during the export: they play already. */
  readonly compiled: readonly string[];
}

/** What running `cards compile --agent-bundles` came to. */
export interface ExportRun {
  readonly code: number;
  readonly output: string;
}

/** Exports the bundles for the cards in a list-form deck file into a directory. */
export type BundleExporter = (deckFile: string, dir: string) => Promise<ExportRun>;

/**
 * The cards CLI from this checkout's build — the same command the hand-off
 * tells the user to re-run — with `--force`, so a `needs-review` card, which is
 * compiled but wrong, gets a bundle too. Only the missing cards are in the
 * file, so nothing else is recompiled.
 *
 * Run by the `node` on the PATH unless this process is Node itself: inside pi,
 * `process.execPath` is pi's own binary, which would take the arguments as a
 * prompt.
 */
export function cardsCliExporter(dbPath: string, root: string = repoRoot()): BundleExporter {
  const cli = join(root, 'packages/cards/dist/cli/index.js');
  const node = basename(process.execPath).startsWith('node') ? process.execPath : 'node';
  return (deckFile, dir) =>
    new Promise((resolve) => {
      execFile(
        node,
        [cli, 'compile', '--db', dbPath, '--deck', deckFile, '--agent-bundles', dir, '--force'],
        { cwd: root, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
          resolve({ code, output: `${stdout}${stderr}`.trim() });
        },
      );
    });
}

export interface CompileMissingOptions {
  readonly exporter: BundleExporter;
  /** The root bundles go under: `<outRoot>/<deck slug>/`. */
  readonly outRoot: string;
}

/** The deck's main-deck cards the engine cannot simulate, what each needs, and its entry. */
function missingCards(ctx: ToolContext, deck: Deck): { card: MissingCard; entry: DeckEntry }[] {
  const { support } = ctx;
  // By oracle id, as deck_validate counts them: two printings are one card.
  const byCard = new Map<string, { card: MissingCard; entry: DeckEntry }>();
  for (const entry of deck.main) {
    const card = cardOf(entry, ctx.pool);
    if (card === undefined) continue;
    const seen = byCard.get(card.oracleId);
    if (seen !== undefined) {
      const count = seen.card.count + entry.count;
      byCard.set(card.oracleId, { card: { ...seen.card, count }, entry: { ...seen.entry, count } });
      continue;
    }
    const status = simulatable(support, card.oracleId);
    if (status === 'supported') continue;
    const route: MissingRoute =
      status === 'not compiled yet' || status === 'needs-review' ? 'translate' : 'engine';
    const reasons = support[card.oracleId]?.reasons ?? [];
    byCard.set(card.oracleId, {
      card: { name: card.name, count: entry.count, status, reasons, route },
      entry,
    });
  }
  return [...byCard.values()];
}

/** A reason on one line, cut to fit a list. */
function brief(reason: string, width = 160): string {
  const line = reason.replace(/\s+/g, ' ').trim();
  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}

function cardLine(card: MissingCard): string {
  const first = card.reasons[0];
  const why = first === undefined ? '' : `: ${brief(first)}`;
  const more = card.reasons.length > 1 ? ` (+${String(card.reasons.length - 1)} more)` : '';
  return `  ${String(card.count)} ${card.name} (${card.status})${why}${more}`;
}

export async function compileMissingCards(
  ctx: ToolContext,
  deck: Deck | null,
  options: CompileMissingOptions,
): Promise<ToolOutput<CompileMissingDetails>> {
  if (deck === null || deck.main.length === 0) {
    return failure('There is no deck yet. Add cards with deck_add.');
  }
  const missing = missingCards(ctx, deck);
  const cards = missing.map(({ card }) => card);
  if (missing.length === 0) {
    return ok('Every card in the deck can be simulated: there is nothing to compile.', {
      missing: [],
      dir: null,
      bundles: [],
      compiled: [],
    });
  }

  const translate = missing.filter(({ card }) => card.route === 'translate');
  const engine = cards.filter((card) => card.route === 'engine');
  const lines = [
    `${String(missing.length)} of the deck's cards cannot be simulated yet.`,
    ...(engine.length === 0
      ? []
      : [
          'Engine gaps — translated as far as the card language goes; a new translation cannot fix ' +
            'these, the engine or its vocabulary has to grow first (`pnpm cards gaps` lists the work):',
          ...engine.map(cardLine),
        ]),
  ];
  if (translate.length === 0) {
    lines.push('Nothing to translate: swap these for supported cards to simulate the whole deck.');
    return ok(lines.join('\n'), { missing: cards, dir: null, bundles: [], compiled: [] });
  }

  const dir = join(options.outRoot, deck.slug);
  const deckFile = join(options.outRoot, `${deck.slug}.missing.json`);
  mkdirSync(dir, { recursive: true });
  writeJson(deckFile, toListJson({ ...deck, main: translate.map(({ entry }) => entry) }, ctx.pool));
  const run = await options.exporter(deckFile, dir);
  if (run.code !== 0) {
    return failure(
      `cards compile --agent-bundles failed (exit ${String(run.code)}):\n` +
        run.output.split('\n').slice(-15).join('\n'),
    );
  }

  // The fast path compiles what it can on the way; support.json says which.
  const { support } = ctx;
  const compiled = translate
    .filter(
      ({ entry }) => entry.oracleId !== null && support[entry.oracleId]?.status === 'supported',
    )
    .map(({ card }) => card.name);
  const bundles = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'bundle.md')))
    .map((entry) => entry.name)
    .sort();

  lines.push(
    'To translate:',
    ...translate.map(({ card }) => cardLine(card)),
    ...(compiled.length === 0
      ? []
      : [
          `The fast path compiled ${compiled.join(', ')} just now: simulate_deck plays them already.`,
        ]),
  );
  if (bundles.length === 0) {
    lines.push('No bundle was needed: the export compiled or skipped every card.', run.output);
  } else {
    lines.push(
      `Exported ${String(bundles.length)} agent ${bundles.length === 1 ? 'bundle' : 'bundles'} ` +
        `to ${dir}. There is no API key here, so a Claude Code session does the translation:`,
      `  1. In Claude Code, in this repo: "Translate the agent bundles in ${dir}: read its ` +
        'README.md and follow docs/compiler.md § The agent route." A subagent writes a card.json ' +
        'beside each bundle.md.',
      `  2. mise exec -- pnpm cards ingest ${dir}   (exit 1 while a card is not accepted; fix ` +
        'what it appends to that bundle.md and run it again)',
      '  3. Back here, simulate_deck again: support.json is re-read, so the cards play once ' +
        'ingested.',
      `To export again: mise exec -- pnpm cards compile --agent-bundles ${dir} --deck ${deckFile} --force`,
    );
  }
  return ok(lines.join('\n'), { missing: cards, dir, bundles, compiled });
}
