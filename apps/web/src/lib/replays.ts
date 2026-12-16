import 'server-only';

/**
 * The app's door to recorded games: which ones are on disk, reading one, and
 * naming the cards in it.
 *
 * Two places hold game files, and both are only read here:
 *
 * - `data/decks/simulations/<deck>/` — what the deck builder's `simulate_deck`
 *   wrote last, under `MTG_LAB_DECKS_ROOT` when that is set, as decks are;
 * - `data/benchmarks/**` — benchmark runs, in the repository, or wherever
 *   `MTG_LAB_BENCHMARKS_DIR` says (the e2e suite points it at its fixtures).
 *
 * A game is addressed by its path under one of those, so `/replays/benchmarks/
 * <run>/<opponent>/game-3` is the file `data/benchmarks/<run>/<opponent>/
 * game-3.json`. Every segment is checked before it touches the filesystem, and
 * the file has to be one the listing would have shown.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { joinAnnotations, type GameReview } from './replay/annotations';
import { parseGameFile, type GameFile, type GameSummary } from './replay/game-file';
import { fallbackName, type CardInfo, type CardLookup } from './replay/describe';
import { GAME_FILE, PATH_SEGMENT, gameSummaryOf } from './replay/read-summary';
import { repoRoot, simulationsDir } from './decks';
import { queryCard } from './pool';

const BENCHMARKS_DIR = 'data/benchmarks';

const SOURCES = {
  simulations: {
    label: 'Deck builder simulations',
    dir: simulationsDir,
  },
  benchmarks: {
    label: 'Benchmarks',
    dir: () => {
      const dir = process.env['MTG_LAB_BENCHMARKS_DIR'];
      return dir === undefined || dir === '' ? join(repoRoot(), BENCHMARKS_DIR) : dir;
    },
  },
} as const;

export type ReplaySource = keyof typeof SOURCES;

/** The directory a source's games are read from. */
export function sourceDir(source: ReplaySource): string {
  return SOURCES[source].dir();
}

/** Deep enough for `<run>/<opponent>/game-<i>.json`, with room for one more level. */
const MAX_DEPTH = 4;

export interface ReplayEntry {
  /** The URL path under `/replays/`. */
  readonly path: string;
  readonly game: number;
  readonly summary: GameSummary | null;
  /** Why it could not be read, when it could not. */
  readonly problem: string | null;
  /**
   * When `arena annotate` wrote its review (`game-<i>.annotations.json`'s
   * mtime, ms since the epoch), or `null` for a game never reviewed.
   */
  readonly reviewedAt: number | null;
}

/** The game's review file beside it: `game-3.json` → `game-3.annotations.json`. */
function reviewFile(gameFile: string): string {
  return gameFile.replace(/\.json$/, '.annotations.json');
}

/** A file's mtime in ms since the epoch, or `null` when it cannot be read. */
export function modifiedAt(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null;
  }
}

export interface ReplayGroup {
  readonly source: ReplaySource;
  readonly label: string;
  /** The directory, relative to the source's root. */
  readonly directory: string;
  readonly games: readonly ReplayEntry[];
}

function walk(source: ReplaySource, root: string, relative: string[], groups: ReplayGroup[]): void {
  let entries;
  try {
    entries = readdirSync(join(root, ...relative), { withFileTypes: true });
  } catch {
    return; // A source that does not exist yet has no games.
  }
  const games: ReplayEntry[] = [];
  // Only a review the listing shows is stat'ed: most games have none.
  const names = new Set(entries.map((entry) => entry.name));
  for (const entry of entries) {
    const match = GAME_FILE.exec(entry.name);
    if (entry.isFile() && match !== null) {
      const file = join(root, ...relative, entry.name);
      const summary = gameSummaryOf(file);
      games.push({
        path: [source, ...relative, entry.name.replace(/\.json$/, '')].join('/'),
        game: Number(match[1]),
        summary: typeof summary === 'string' ? null : summary,
        problem: typeof summary === 'string' ? summary : null,
        reviewedAt: names.has(reviewFile(entry.name)) ? modifiedAt(reviewFile(file)) : null,
      });
    } else if (
      entry.isDirectory() &&
      PATH_SEGMENT.test(entry.name) &&
      relative.length < MAX_DEPTH
    ) {
      walk(source, root, [...relative, entry.name], groups);
    }
  }
  if (games.length > 0) {
    groups.push({
      source,
      label: SOURCES[source].label,
      directory: relative.join('/'),
      games: games.sort((a, b) => a.game - b.game),
    });
  }
}

/** Every game file on disk, one group per directory, simulations first. */
export function listReplays(): ReplayGroup[] {
  const groups: ReplayGroup[] = [];
  for (const source of Object.keys(SOURCES) as ReplaySource[]) {
    const found: ReplayGroup[] = [];
    walk(source, SOURCES[source].dir(), [], found);
    groups.push(...found.sort((a, b) => a.directory.localeCompare(b.directory)));
  }
  return groups;
}

export interface LoadedReplay {
  readonly game: GameFile;
  readonly cards: CardLookup;
  readonly label: string;
  /** Where it was read from, relative to its source. */
  readonly file: string;
  /**
   * The review in `game-<i>.annotations.json` beside it (`arena annotate`),
   * joined onto its decisions, or `null` when the game was never reviewed or
   * nothing in the review matches it.
   */
  readonly review: GameReview | null;
}

/** The game under these URL segments, or `null` when there is none. */
export function readReplay(segments: readonly string[]): LoadedReplay | null {
  const [source, ...rest] = segments;
  if (source === undefined || !(source in SOURCES) || rest.length === 0) return null;
  if (rest.length > MAX_DEPTH + 1 || !rest.every((segment) => PATH_SEGMENT.test(segment)))
    return null;
  const name = `${rest.at(-1) ?? ''}.json`;
  if (!GAME_FILE.test(name)) return null;

  const known = SOURCES[source as ReplaySource];
  const file = join(known.dir(), ...rest.slice(0, -1), name);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const game = parseGameFile(JSON.parse(text));
  return {
    game,
    cards: lookUpCards(game.decks.flatMap((deck) => deck.cards)),
    label: known.label,
    file: [...rest.slice(0, -1), name].join('/'),
    review: reviewOf(game, reviewFile(file)),
  };
}

/**
 * A game's review, read fresh like the game itself: the join depends on both
 * files, so a cache keyed on the review alone could pair it with an old game.
 */
function reviewOf(game: GameFile, file: string): GameReview | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null; // Not reviewed, or a review that does not parse: the replay is the same.
  }
  const review = joinAnnotations(game, value);
  return review.byDecision.size === 0 ? null : review;
}

/**
 * What the pool says about each distinct card key. Game files name cards by
 * oracle id; a key the pool does not know — a fixture card, a card from a
 * newer pool — gets a readable name and nothing else rather than failing.
 */
export function lookUpCards(keys: readonly string[]): CardLookup {
  const cards: Record<string, CardInfo> = {};
  for (const key of new Set(keys)) {
    let card = null;
    try {
      card = queryCard(key);
    } catch {
      // No pool: every card gets its fallback name.
    }
    cards[key] =
      card === null
        ? {
            name: fallbackName(key),
            manaCost: '',
            typeLine: '',
            power: null,
            toughness: null,
            loyalty: null,
            colorIdentity: [],
            image: null,
          }
        : {
            name: card.name,
            manaCost: card.manaCost,
            typeLine: card.typeLine,
            power: card.power,
            toughness: card.toughness,
            loyalty: card.loyalty,
            colorIdentity: card.colorIdentity,
            image: card.imageNormal,
          };
  }
  return cards;
}
