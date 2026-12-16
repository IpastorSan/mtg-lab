import 'server-only';

/**
 * The app's door to recorded games: which ones are on disk, reading one, and
 * naming the cards in it.
 *
 * Two places hold game files, and both are only read here:
 *
 * - `data/decks/simulations/<deck>/` — what the deck builder's `simulate_deck`
 *   wrote last, under `MTG_LAB_DECKS_ROOT` when that is set, as decks are;
 * - `data/benchmarks/**` — benchmark runs, in the repository.
 *
 * A game is addressed by its path under one of those, so `/replays/benchmarks/
 * <run>/<opponent>/game-3` is the file `data/benchmarks/<run>/<opponent>/
 * game-3.json`. Every segment is checked before it touches the filesystem, and
 * the file has to be one the listing would have shown.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { parseGameFile, summarize, type GameFile, type GameSummary } from './replay/game-file';
import { fallbackName, type CardInfo, type CardLookup } from './replay/describe';
import { repoRoot, storeOptions } from './decks';
import { queryCard } from './pool';

/** Where `simulate_deck` writes, under a root (`SIMULATIONS_DIR` in the deck builder's tools). */
const SIMULATIONS_DIR = 'data/decks/simulations';
const BENCHMARKS_DIR = 'data/benchmarks';

const SOURCES = {
  simulations: {
    label: 'Deck builder simulations',
    dir: () => join(storeOptions().root ?? repoRoot(), SIMULATIONS_DIR),
  },
  benchmarks: {
    label: 'Benchmarks',
    dir: () => join(repoRoot(), BENCHMARKS_DIR),
  },
} as const;

export type ReplaySource = keyof typeof SOURCES;

const GAME_FILE = /^game-(\d+)\.json$/;
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** Deep enough for `<run>/<opponent>/game-<i>.json`, with room for one more level. */
const MAX_DEPTH = 4;

export interface ReplayEntry {
  /** The URL path under `/replays/`. */
  readonly path: string;
  readonly game: number;
  readonly summary: GameSummary | null;
  /** Why it could not be read, when it could not. */
  readonly problem: string | null;
}

export interface ReplayGroup {
  readonly source: ReplaySource;
  readonly label: string;
  /** The directory, relative to the source's root. */
  readonly directory: string;
  readonly games: readonly ReplayEntry[];
}

type CachedSummary = { stamp: string; summary: GameSummary | string };

const handle = globalThis as typeof globalThis & {
  __mtgLabReplaySummaries?: Map<string, CachedSummary>;
};

/**
 * One game's summary, kept until its file changes: a benchmark is a thousand
 * files nobody rewrites, and the list should not parse them all on every visit.
 */
function summaryOf(file: string): GameSummary | string {
  const cache = (handle.__mtgLabReplaySummaries ??= new Map<string, CachedSummary>());
  const stats = statSync(file);
  const stamp = `${String(stats.mtimeMs)}:${String(stats.size)}`;
  const cached = cache.get(file);
  if (cached?.stamp === stamp) return cached.summary;
  let summary: GameSummary | string;
  try {
    summary = summarize(parseGameFile(JSON.parse(readFileSync(file, 'utf8'))));
  } catch (error) {
    summary = error instanceof Error ? error.message : String(error);
  }
  cache.set(file, { stamp, summary });
  return summary;
}

function walk(source: ReplaySource, root: string, relative: string[], groups: ReplayGroup[]): void {
  let entries;
  try {
    entries = readdirSync(join(root, ...relative), { withFileTypes: true });
  } catch {
    return; // A source that does not exist yet has no games.
  }
  const games: ReplayEntry[] = [];
  for (const entry of entries) {
    const match = GAME_FILE.exec(entry.name);
    if (entry.isFile() && match !== null) {
      const summary = summaryOf(join(root, ...relative, entry.name));
      games.push({
        path: [source, ...relative, entry.name.replace(/\.json$/, '')].join('/'),
        game: Number(match[1]),
        summary: typeof summary === 'string' ? null : summary,
        problem: typeof summary === 'string' ? summary : null,
      });
    } else if (entry.isDirectory() && SEGMENT.test(entry.name) && relative.length < MAX_DEPTH) {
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
}

/** The game under these URL segments, or `null` when there is none. */
export function readReplay(segments: readonly string[]): LoadedReplay | null {
  const [source, ...rest] = segments;
  if (source === undefined || !(source in SOURCES) || rest.length === 0) return null;
  if (rest.length > MAX_DEPTH + 1 || !rest.every((segment) => SEGMENT.test(segment))) return null;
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
  };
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
