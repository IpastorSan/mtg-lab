import 'server-only';

/**
 * Everything Camp reads, from the same doors the other screens use: the Arena's
 * runs and pilots (`lib/benchmarks.ts`), the decks (`lib/decks.ts`) and the
 * games on disk (`lib/replays.ts`). What it adds is when each thing was
 * written, for "new since last visit" (`news.ts` has the rule).
 */

import { join } from 'node:path';

import { DECK_SIZE, totalCards } from '@mtg-lab/deckbuilder';

import { benchmarkHref } from '@/components/benchmarks/run-parts';

import { pilotSheets, type PilotSheet } from '../arena/pilots';
import { questsOf, type Quest } from '../arena/quests';
import { readArena } from '../benchmarks';
import { listing, type Run, type RunListing } from '../benchmarks/read';
import type { DeckView } from '../deck-view';
import { builtDecks, deckView, openDeckView } from '../decks';
import { listReplays, modifiedAt, sourceDir, type ReplayGroup } from '../replays';
import { arenaFactsOf, headlineOf, leaderOf, newestRun, runKey, type DatedRun } from './camp';
import type { ArenaFacts } from './milestones';
import type { NewsItem } from './news';

/** At most this many items travel to the browser for "new since", newest first. */
const NEWS_LIMIT = 40;

export interface LastRun {
  readonly run: Run;
  /** Its title, games and cost, as the Arena's run index lists them. */
  readonly listing: RunListing;
  readonly headline: string;
  /** `/replays/<path>` of the run's first game on disk, or `null` when none is. */
  readonly replay: string | null;
}

export interface CampData {
  /** The open deck, else the built deck saved last; `open` says which. */
  readonly deck: { readonly view: DeckView; readonly open: boolean } | null;
  readonly lastRun: LastRun | null;
  readonly sheets: readonly PilotSheet[];
  /** The ladder's leader. */
  readonly top: PilotSheet | null;
  readonly quests: readonly Quest[];
  readonly news: readonly NewsItem[];
  readonly facts: ArenaFacts;
  /** The server's clock when the page was drawn, ms since the epoch. */
  readonly now: number;
}

/** When a run's newest `summary.json` was written: the comparison's, or its opponents'. */
function writtenAt(run: Run): number {
  const dir = join(sourceDir(run.ref.source), run.ref.name);
  const summaries =
    run.kind === 'compare'
      ? [join(dir, 'summary.json')]
      : run.matchups.map((it) => join(dir, it.segments.at(-1) ?? '', 'summary.json'));
  return Math.max(0, ...summaries.map((file) => modifiedAt(file) ?? 0));
}

/** The first game on disk under the run's directory, as a replay URL. */
function firstReplay(run: Run, groups: readonly ReplayGroup[]): string | null {
  const group = groups.find(
    (it) => it.source === run.ref.source && it.directory.startsWith(`${run.ref.name}/`),
  );
  const game = group?.games.find((it) => it.problem === null);
  return game === undefined ? null : `/replays/${game.path}`;
}

function newestBuilt(built: ReturnType<typeof builtDecks>): CampData['deck'] {
  const last = built.reduce<(typeof built)[number] | undefined>(
    (best, it) => (best === undefined || it.deck.updatedAt > best.deck.updatedAt ? it : best),
    undefined,
  );
  return last === undefined ? null : { view: deckView(last.deck, last.id), open: false };
}

function newsOf(
  dated: readonly DatedRun[],
  built: ReturnType<typeof builtDecks>,
  groups: readonly ReplayGroup[],
): NewsItem[] {
  const runs = dated.map(({ run, writtenAt: at }): NewsItem => {
    const listed = listing(run);
    return {
      kind: 'run',
      key: `run:${runKey(run)}`,
      title: listed.title,
      detail: `${run.kind === 'compare' ? 'Pilot comparison' : 'Deck run'}, ${String(listed.games)} games`,
      href: benchmarkHref(run.ref.segments),
      at,
    };
  });
  const decks = built.map(({ deck }): NewsItem => ({
    kind: 'deck',
    key: `deck:${deck.slug}`,
    title: deck.name,
    detail: `Built deck, ${String(totalCards(deck))}/${String(DECK_SIZE)} cards`,
    href: '/decks',
    at: Date.parse(deck.updatedAt) || 0,
  }));
  const reviews = groups.flatMap((group) =>
    group.games.flatMap((game): NewsItem[] =>
      game.reviewedAt === null
        ? []
        : [
            {
              kind: 'review',
              key: `review:${game.path}`,
              title: `Game ${String(game.game)} of ${group.directory}`,
              detail: 'Reviewed for blunders',
              href: `/replays/${game.path}`,
              at: game.reviewedAt,
            },
          ],
    ),
  );
  return [...runs, ...decks, ...reviews]
    .filter((item) => item.at > 0)
    .sort((a, b) => b.at - a.at)
    .slice(0, NEWS_LIMIT);
}

/** Camp's panels, read in one go. */
export async function readCamp(): Promise<CampData> {
  const opened = openDeckView();
  const sources = readArena();
  const sheets = pilotSheets(sources);
  const top = leaderOf(sheets);
  const dated = sources.runs.map((run) => ({ run, writtenAt: writtenAt(run) }));
  const groups = listReplays();
  const built = builtDecks();
  const newest = newestRun(dated);
  const open = await opened;
  return {
    deck: open === null ? newestBuilt(built) : { view: open, open: true },
    lastRun:
      newest === null
        ? null
        : {
            run: newest.run,
            listing: listing(newest.run),
            headline: headlineOf(newest.run),
            replay: firstReplay(newest.run, groups),
          },
    sheets,
    top,
    quests: questsOf(sources.runs),
    news: newsOf(dated, built, groups),
    facts: arenaFactsOf(sources.runs, top),
    now: Date.now(),
  };
}
