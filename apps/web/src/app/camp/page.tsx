import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';

import { openDeck } from '@/app/actions/deck';
import { ArenaWatch } from '@/components/camp/arena-watch';
import { CampNews } from '@/components/camp/camp-news';
import { SoundToggle } from '@/components/camp/sound-toggle';
import { Quests } from '@/components/arena/panels';
import { ArenaPanel, CharacterSheet, count, rosterScale } from '@/components/arena/parts';
import { benchmarkHref, dayOf } from '@/components/benchmarks/run-parts';
import { Frame } from '@/components/codex/frame';
import { Gem } from '@/components/codex/gem';
import { DeckCurve, DeckSimulation } from '@/components/deck/deck-stats';
import { Button } from '@/components/ui/button';
import type { PilotSheet } from '@/lib/arena/pilots';
import { readCamp, type CampData, type LastRun } from '@/lib/camp/read';
import { COLOR_LABELS } from '@/lib/catalogue-params';
import { DECK_COLORS } from '@/lib/deck-view';
import { costText } from '@/lib/replay/describe';

export const metadata: Metadata = {
  title: 'Camp · mtg-lab',
};

const LINK = 'text-primary underline-offset-4 hover:underline';

function LastDeck({ deck }: { deck: CampData['deck'] }) {
  if (deck === null) {
    return (
      <ArenaPanel title="Last deck" data-testid="camp-deck">
        <p className="text-muted-foreground text-sm" data-testid="camp-deck-empty">
          No deck yet. Start one in{' '}
          <Link href="/decks" className={LINK}>
            Decks
          </Link>
          , or ask the Deckwright in{' '}
          <Link href="/chat" className={LINK}>
            Chat
          </Link>{' '}
          to build one.
        </p>
      </ArenaPanel>
    );
  }
  const { view, open } = deck;
  const colors = DECK_COLORS.filter((color) => view.pips[color] > 0 || view.sources[color] > 0);
  return (
    <ArenaPanel title="Last deck" data-testid="camp-deck" data-deck={view.slug}>
      <div className="space-y-4">
        <div className="flex items-baseline justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-display truncate text-lg leading-tight">{view.name}</h3>
            <p className="text-muted-foreground text-xs">
              {open ? 'Open in the catalogue' : 'Saved last'}
            </p>
          </div>
          <span className="font-data text-lg tabular-nums" data-testid="camp-deck-count">
            {view.total}/{view.size}
          </span>
        </div>
        {colors.length === 0 ? (
          <p className="text-muted-foreground text-sm">No coloured mana yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Colours">
            {colors.map((color) => (
              <li key={color} className="flex items-center gap-1.5 text-sm">
                <Gem color={color} className="[--gem-size:1.1rem]" />
                {COLOR_LABELS[color]}
              </li>
            ))}
          </ul>
        )}
        <DeckCurve curve={view.curve} />
        <DeckSimulation simulation={view.simulation} slug={view.slug} />
        <form action={openDeck}>
          <input type="hidden" name="id" value={view.id} />
          <Button type="submit" data-testid="camp-continue">
            Continue
          </Button>
        </form>
      </div>
    </ArenaPanel>
  );
}

function LastRunPanel({ last }: { last: LastRun | null }) {
  return (
    <ArenaPanel title="Last run" data-testid="camp-run">
      {last === null ? (
        <p className="text-muted-foreground text-sm" data-testid="camp-run-empty">
          No run on disk yet: <code className="font-data text-xs">pnpm arena compare</code> or a
          simulation from the deck builder writes one.
        </p>
      ) : (
        <div className="space-y-3" data-run={last.run.ref.segments.join('/')}>
          <div>
            <p className="eyebrow">
              {last.run.kind === 'compare' ? 'Pilot comparison' : 'Deck run'} ·{' '}
              {dayOf(last.listing.startedAt)}
            </p>
            <h3 className="font-display text-lg leading-tight">
              <Link href={benchmarkHref(last.run.ref.segments)} className="hover:text-primary">
                {last.listing.title}
              </Link>
            </h3>
            <p className="font-data text-muted-foreground text-xs">{last.run.ref.name}</p>
          </div>
          <p data-testid="camp-run-headline">{last.headline}.</p>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground">Games</dt>
              <dd className="font-data tabular-nums">{count(last.listing.games)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Cost</dt>
              <dd className="font-data tabular-nums">{costText(last.listing.costUsd)}</dd>
            </div>
          </dl>
          <p className="flex flex-wrap gap-x-4 text-sm">
            <Link href={benchmarkHref(last.run.ref.segments)} className={LINK}>
              The run
            </Link>
            {last.replay !== null && (
              <Link href={last.replay} className={LINK} data-testid="camp-run-replay">
                Watch a game
              </Link>
            )}
          </p>
        </div>
      )}
    </ArenaPanel>
  );
}

function TopPilot({ top, sheets }: { top: PilotSheet | null; sheets: readonly PilotSheet[] }) {
  return (
    <ArenaPanel title="Top pilot" data-testid="camp-pilot">
      {top === null ? (
        <p className="text-muted-foreground text-sm" data-testid="camp-pilot-empty">
          No pilot has played another yet.
        </p>
      ) : (
        <div className="space-y-3">
          <CharacterSheet sheet={top} scale={rosterScale(sheets)} />
          <p className="text-sm">
            <Link href="/benchmarks" className={LINK}>
              The ladder in the Arena
            </Link>
          </p>
        </div>
      )}
    </ArenaPanel>
  );
}

/**
 * Camp, the home page: where things stand, in one look — the deck being built,
 * the last run, who leads the ladder, the runs still out on a quest, and what
 * appeared since the last visit. Every number is read from a file by the same
 * code the Decks and Arena screens use (`lib/camp/read.ts`). The panels stand
 * on the land (`data-shell="open"`), and the milestones the Arena's facts hold
 * are celebrated from here.
 */
export default async function CampPage() {
  await connection();
  const camp = await readCamp();
  return (
    <main data-shell="open" className="space-y-8 px-1 py-2 md:px-0" data-testid="camp">
      <Frame weight="panel" className="mx-auto max-w-3xl px-5 py-3 text-center">
        <h1 className="font-display text-2xl">Camp</h1>
        <p className="text-muted-foreground text-sm">
          Where things stand: the deck on the table, the last run, who leads, and what is new.
        </p>
        <div className="mt-2 flex justify-center">
          <SoundToggle />
        </div>
      </Frame>

      <div className="grid items-start gap-8 lg:grid-cols-2 xl:grid-cols-3">
        <LastDeck deck={camp.deck} />
        <div className="space-y-8">
          <LastRunPanel last={camp.lastRun} />
          <ArenaPanel title="New since last visit" data-testid="camp-news">
            <CampNews items={camp.news} now={camp.now} />
          </ArenaPanel>
        </div>
        <div className="space-y-8">
          <TopPilot top={camp.top} sheets={camp.sheets} />
          <Quests quests={camp.quests} />
        </div>
      </div>
      <ArenaWatch facts={camp.facts} />
    </main>
  );
}
