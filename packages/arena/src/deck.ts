/**
 * Turning a decklist into cards the engine can actually play — and saying what
 * had to come out of it.
 *
 * The same job the Rust arena's `deck` module does for `mtg-engine fuzz`, in
 * the same vocabulary, because the two write the same report shape and a reader
 * should not have to learn two words for "this card was not compiled yet".
 *
 * # Why it strips rather than refuses, and why that is not good enough
 *
 * `data/decks/starters/*.json` is the benchmark's corpus and only part of it is
 * compiled — the compiler is still filling `data/cards/compiled/`, so a starter
 * with sixty cards contributes whatever the engine has. That is exactly what
 * makes a *greedy* run possible today, and it is exactly what stops it being a
 * benchmark: a deck that lost twenty cards is a different deck, and a win rate
 * against it does not mean what it says. So resolving always strips and always
 * reports, and {@link requireRunnable} is the gate — the same gate the Rust
 * arena calls `match_is_runnable`, and the same reasoning: both decks have to be
 * whole before a number is allowed to be called a result. `--allow-partial` is
 * how a run says out loud that it is not one.
 *
 * # Where the cards come from
 *
 * Reading the compiled files here is deliberate: the client has to know the
 * *names* to resolve a decklist, and `load_cards` only answers with keys. So the
 * files are read twice — once here for their names, once by the bridge for the
 * rules — and the two agree because they are the same files. What the engine
 * will accept is not guessed at: `support.json`, the compiler's own index, is
 * the verdict, and only `supported` is playable (`SupportStatus::is_playable`
 * in `carddsl`, which is what the bridge checks a deck against). A card whose
 * tests fail is not playable even though the file it was compiled into still
 * says `supported`, because the review loop writes the index and not the file.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { COMPILED_DIR, SUPPORT_PATH, readSupport } from '@mtg-lab/cards/support';
import { distinctCards, readDeck } from '@mtg-lab/cards/decks';
import { isCardDef, repoRoot, type CardDef, type DeckSpec } from '@mtg-lab/engine-client';

/** Which of the four verdicts `carddsl` has for a card. */
type SupportStatus = CardDef['support']['status'];

/** How many cards a stripped deck needs before it is worth playing. */
export const MIN_DECK = 7;

/** Where a deck's cards come from. */
export interface DeckSource {
  /** The directory of compiled `*.json` cards, which is also what the bridge loads. */
  readonly cardsDir: string;
  /** The compiler's index, `data/cards/support.json`. */
  readonly supportPath: string;
}

/** Where the committed compiled cards and the support index are. */
export function deckSource(root: string = repoRoot()): DeckSource {
  return { cardsDir: join(root, COMPILED_DIR), supportPath: join(root, SUPPORT_PATH) };
}

/** Why a card did not make it into the deck. The Rust arena's `StripReason`. */
export type StripReason = 'notCompiled' | 'notPlayable' | 'unreadable';

/** One entry a deck lost, and why. The Rust arena's `Stripped`. */
export interface Stripped {
  /** How many copies were dropped. */
  readonly count: number;
  /** The card's name, as the decklist spelled it. */
  readonly name: string;
  /** Why it went. */
  readonly reason: StripReason;
  /** What `support.json` said about it, when it said anything. */
  readonly status?: SupportStatus;
  /** The compiler's reasons for that verdict, when it gave any. */
  readonly because?: readonly string[];
}

/** A deck the engine can be handed, and what had to come out of it first. */
export interface LoadedDeck {
  /** The file it came from. */
  readonly path: string;
  /** The deck, ready for `new_game`. */
  readonly deck: DeckSpec;
  /** What was taken out, so a report can say so out loud. */
  readonly stripped: readonly Stripped[];
}

/** How many copies a deck lost altogether. */
export function strippedCount(loaded: LoadedDeck): number {
  return loaded.stripped.reduce((total, entry) => total + entry.count, 0);
}

/** How many copies survived. */
export function keptCount(loaded: LoadedDeck): number {
  return loaded.deck.cards.length;
}

/**
 * Whether a match between these decks may be called a benchmark result.
 *
 * Both have to be whole: nothing stripped, and enough cards to be a deck at all.
 */
export function isRunnable(loaded: LoadedDeck): boolean {
  return loaded.stripped.length === 0 && loaded.deck.cards.length >= MIN_DECK;
}

/** Refused because a deck is not whole. */
export class PartialDeckError extends Error {
  /** The decks that are not whole. */
  readonly decks: readonly LoadedDeck[];

  constructor(decks: readonly LoadedDeck[]) {
    const lines = decks.map((loaded) => {
      const detail = loaded.stripped
        .map((entry) => `${entry.name} ×${String(entry.count)} (${entry.reason})`)
        .join(', ');
      return `  ${loaded.deck.name}: ${String(keptCount(loaded))} cards, lost ${detail}`;
    });
    super(
      `these decks are not whole, so a win rate against them would not mean what it says:\n` +
        `${lines.join('\n')}\n` +
        `compile the missing cards (\`pnpm cards compile --deck <file>\`), or pass ` +
        `--allow-partial to run anyway and have the report say so`,
    );
    this.name = 'PartialDeckError';
    this.decks = decks;
  }
}

/** Refuse a match whose decks are not whole. */
export function requireRunnable(loaded: readonly LoadedDeck[]): void {
  const incomplete = loaded.filter((deck) => !isRunnable(deck));
  if (incomplete.length > 0) throw new PartialDeckError(incomplete);
}

/** What one deck had to lose, for the report written beside the games. */
export interface DeckSupportReport {
  /** The deck's name. */
  readonly deck: string;
  /** The file it was read from. */
  readonly path: string;
  /** How many cards the engine will actually be handed. */
  readonly cards: number;
  /** Whether this deck is whole: nothing stripped, and enough cards to play. */
  readonly runnable: boolean;
  /** Every entry that did not make it, and why. */
  readonly stripped: readonly Stripped[];
}

/**
 * What a run had to drop to play, written as `support-report.json`.
 *
 * The point of the file is the sentence a summary cannot say: `runnable: false`
 * means the win rates in the same directory describe decks that are not the ones
 * on the decklists, so they are a smoke test and not a benchmark. It is written
 * even when both decks are whole, because "nothing was dropped" is a fact about
 * a run worth having on the record.
 */
export interface SupportReport {
  /** How many games were played. */
  readonly games: number;
  /** Whether the run was allowed to play with incomplete decks. */
  readonly allowPartial: boolean;
  /** Whether *both* decks are whole. */
  readonly runnable: boolean;
  /** One entry per deck, in seat order. */
  readonly decks: readonly DeckSupportReport[];
}

/** Build the support report for a match. */
export function supportReport(
  decks: readonly LoadedDeck[],
  options: { readonly games: number; readonly allowPartial: boolean },
): SupportReport {
  return {
    games: options.games,
    allowPartial: options.allowPartial,
    runnable: decks.every(isRunnable),
    decks: decks.map((loaded) => ({
      deck: loaded.deck.name,
      path: loaded.path,
      cards: loaded.deck.cards.length,
      runnable: isRunnable(loaded),
      stripped: loaded.stripped,
    })),
  };
}

/** One card the compiled set holds: enough of it to resolve a decklist by name. */
export interface CompiledCard {
  /** The key the engine plays it by. */
  readonly key: string;
  /** The name a decklist spells it with. */
  readonly name: string;
  /** What its own file says about it, before the index is consulted. */
  readonly status: SupportStatus;
}

/** The compiled cards, read once: the definitions, and the names to find them by. */
export interface CompiledSet {
  /** Every definition, as the DSL sees it — what a pilot's prompt is written from. */
  readonly cards: readonly CardDef[];
  /** Card keys by folded name. */
  readonly byName: ReadonlyMap<string, CompiledCard>;
}

/**
 * Read one decklist and restrict it to what the engine can play.
 *
 * @throws if the file is not a decklist, a line cannot be read, or the compiled
 * card directory is empty — a deck stripped to nothing by a path typo would
 * otherwise look exactly like a deck the compiler has not reached yet.
 */
export function loadDeck(
  path: string,
  source: DeckSource = deckSource(),
  compiled: CompiledSet = readCompiled(source),
): LoadedDeck {
  const list = readDeck(path);
  const support = readSupport(source.supportPath);

  const cards: string[] = [];
  const stripped: Stripped[] = [];
  for (const entry of distinctCards(list)) {
    const card = compiled.byName.get(fold(entry.name));
    if (card === undefined) {
      stripped.push({ count: entry.copies, name: entry.name, reason: 'notCompiled' });
      continue;
    }
    const verdict = support[card.key];
    const status = verdict?.status ?? card.status;
    if (status !== 'supported') {
      stripped.push({
        count: entry.copies,
        name: entry.name,
        reason: 'notPlayable',
        status,
        ...(verdict?.reasons === undefined ? {} : { because: verdict.reasons }),
      });
      continue;
    }
    for (let copy = 0; copy < entry.copies; copy += 1) cards.push(card.key);
  }

  return { path, deck: { name: list.name, cards }, stripped };
}

/**
 * Every compiled card in a directory, checked against the schema as it is read.
 *
 * Checked rather than parsed loosely because the definitions are read here for
 * *two* purposes — resolving a decklist by name, and writing a pilot's prompt —
 * and a card that is not a card the DSL can express would otherwise turn up as a
 * confusing line in a model's context instead of as a sentence about a file. The
 * bridge validates the same files again for the rules; this is the client's own
 * filter, and `engine-client`'s own docs say to read it as one.
 */
export function readCompiled(source: DeckSource = deckSource()): CompiledSet {
  let files: string[];
  try {
    files = readdirSync(source.cardsDir).filter((name) => name.endsWith('.json'));
  } catch (error) {
    throw new Error(
      `no compiled cards in ${source.cardsDir}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const cards: CardDef[] = [];
  const byName = new Map<string, CompiledCard>();
  // Sorted, so that two cards with one name resolve the same way on every run;
  // a decklist naming such a card is a data problem either way.
  for (const file of files.sort()) {
    const path = join(source.cardsDir, file);
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isCardDef(parsed)) throw new Error(`${path} is not a card the DSL can express`);
    cards.push(parsed);
    byName.set(fold(parsed.name), {
      key: parsed.key,
      name: parsed.name,
      status: parsed.support.status,
    });
  }
  if (cards.length === 0) {
    throw new Error(`${source.cardsDir} has no card files in it`);
  }
  return { cards, byName };
}

/**
 * Names are compared folded: Arena and Scryfall disagree about case and about
 * the apostrophe in `Healer's Hawk` often enough to be worth one line here.
 */
export function fold(name: string): string {
  return name.toLowerCase().replaceAll('\u2019', "'");
}
