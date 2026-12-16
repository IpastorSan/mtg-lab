import type { Deck } from '@mtg-lab/deckbuilder';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';

import { deleteDeck, duplicateDeck, newDeck, openDeck } from '@/app/actions/deck';
import { CodexPanel, CodexScreen, PanelTitle } from '@/components/codex/codex-panel';
import { DeckPanel } from '@/components/deck/deck-panel';
import { DeckProvider } from '@/components/deck/deck-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  builtDecks,
  CURRENT_DECK_COOKIE,
  deckSummary,
  formatDeckId,
  openDeckView,
  starterDecks,
  type DeckId,
} from '@/lib/decks';

export const metadata: Metadata = {
  title: 'Decks · mtg-lab',
};

/**
 * The Loadout: the open deck laid out whole — its slots shelved by mana value,
 * the curve as a spell-slot bar, the colours as gems, the last simulation and
 * the export — in a framed panel over the land, and beside it the rack of
 * every deck there is to open: the ones built here or by the TUI agent, under
 * `data/decks/built/`, and the Arena starters the benchmark plays against. A
 * built deck opens for editing; a starter opens to be read and can be
 * duplicated into a built deck, because the benchmark's decks never change
 * under it.
 *
 * Opening a deck sets the cookie the catalogue reads and goes there, since the
 * catalogue is where a deck is edited. `CodexScreen` steps the shell's hero
 * frame back, so the land shows between the two panels.
 */
export default async function DecksPage() {
  const current = (await cookies()).get(CURRENT_DECK_COOKIE)?.value;
  const built = builtDecks();
  const starters = starterDecks();

  return (
    <DeckProvider view={await openDeckView()}>
      <CodexScreen as="main">
        <DeckPanel wide />

        <CodexPanel
          title={<PanelTitle as="h1">Decks</PanelTitle>}
          className="space-y-8 lg:w-[28rem] lg:shrink-0"
        >
          <form action={newDeck} className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <label htmlFor="new-deck-name" className="eyebrow block">
                Name
              </label>
              <Input
                id="new-deck-name"
                name="name"
                required
                placeholder="Rakdos Ember"
                data-testid="new-deck-name"
              />
            </div>
            <Button type="submit" data-testid="new-deck">
              New deck
            </Button>
          </form>

          <section className="space-y-3">
            <h2 className="typeline eyebrow">
              <span>Built</span>
              <span className="font-data order-last">{built.length}</span>
            </h2>
            {built.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                Nothing built yet. Start one above, or duplicate a starter below.
              </p>
            ) : (
              <DeckRack current={current} decks={built} />
            )}
          </section>

          <section className="space-y-3">
            <h2 className="typeline eyebrow">
              <span>Starters · read-only</span>
              <span className="font-data order-last">{starters.length}</span>
            </h2>
            <DeckRack current={current} decks={starters} />
          </section>
        </CodexPanel>
      </CodexScreen>
    </DeckProvider>
  );
}

/**
 * One row per deck on the rack: its name and whether it is the open one, its
 * count and legality in the data face, and the actions. A list rather than a
 * table, so it fits the rack's width; hairlines between rows, no zebra.
 */
function DeckRack({
  decks,
  current,
}: {
  decks: readonly { id: DeckId; deck: Deck }[];
  current: string | undefined;
}) {
  return (
    <ul className="divide-border divide-y text-sm">
      {decks.map(({ id, deck }) => {
        const value = formatDeckId(id);
        const { total, legal } = deckSummary(deck);
        return (
          <li
            key={value}
            data-testid="deck-row"
            data-deck-id={value}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-base">
                {deck.name}
                {value === current && <span className="eyebrow text-foreground ms-2">· open</span>}
              </p>
              <p className="font-data text-xs">
                <span className="tabular-nums">{total} cards</span>
                {' · '}
                <span className={legal ? 'text-muted-foreground' : 'text-destructive'}>
                  {legal ? 'Legal' : 'Not legal'}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-1">
              <form action={openDeck}>
                <input type="hidden" name="id" value={value} />
                <Button type="submit" variant="outline" size="sm">
                  Open
                </Button>
              </form>
              <form action={duplicateDeck}>
                <input type="hidden" name="id" value={value} />
                <Button type="submit" variant="ghost" size="sm">
                  Duplicate
                </Button>
              </form>
              {id.kind === 'built' && (
                <form action={deleteDeck}>
                  <input type="hidden" name="id" value={value} />
                  <Button
                    type="submit"
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${deck.name}`}
                  >
                    Delete
                  </Button>
                </form>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
