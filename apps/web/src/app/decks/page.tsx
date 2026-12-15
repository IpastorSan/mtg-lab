import type { Deck } from '@mtg-lab/deckbuilder';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';

import { deleteDeck, duplicateDeck, newDeck, openDeck } from '@/app/actions/deck';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  builtDecks,
  CURRENT_DECK_COOKIE,
  deckSummary,
  formatDeckId,
  starterDecks,
  type DeckId,
} from '@/lib/decks';

export const metadata: Metadata = {
  title: 'Decks · mtg-lab',
};

/**
 * Every deck there is to open: the ones built here or by the TUI agent, under
 * `data/decks/built/`, and the fifteen Arena starters the benchmark plays
 * against. A built deck opens for editing; a starter opens to be read and can
 * be duplicated into a built deck, because the benchmark's decks never change
 * under it.
 *
 * Opening a deck sets the cookie the catalogue reads and goes there, since the
 * catalogue is where a deck is edited.
 */
export default async function DecksPage() {
  const current = (await cookies()).get(CURRENT_DECK_COOKIE)?.value;
  const built = builtDecks();
  const starters = starterDecks();

  return (
    <main className="mx-auto max-w-3xl space-y-10 px-4 py-8">
      <h1 className="font-display text-2xl">Decks</h1>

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
          <DeckTable
            current={current}
            decks={built.map((deck) => ({ id: { kind: 'built', slug: deck.slug }, deck }))}
          />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="typeline eyebrow">
          <span>Starters · read-only</span>
          <span className="font-data order-last">{starters.length}</span>
        </h2>
        <DeckTable current={current} decks={starters} />
      </section>
    </main>
  );
}

/**
 * One row per deck, typeset the way the brief sets a results table: no zebra,
 * hairlines between rows, a full-strength rule under the head, numbers in the
 * data face. It scrolls inside itself on a phone, never the page.
 */
function DeckTable({
  decks,
  current,
}: {
  decks: readonly { id: DeckId; deck: Deck }[];
  current: string | undefined;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-foreground border-b">
            <th className="eyebrow py-1.5 text-left font-normal">Deck</th>
            <th className="eyebrow py-1.5 text-right font-normal">Cards</th>
            <th className="eyebrow py-1.5 text-left font-normal ps-4">Status</th>
            <th className="py-1.5">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-border divide-y">
          {decks.map(({ id, deck }) => {
            const value = formatDeckId(id);
            const { total, legal } = deckSummary(deck);
            return (
              <tr key={value} data-testid="deck-row" data-deck-id={value}>
                <td className="py-2 pe-2 text-base">
                  {deck.name}
                  {value === current && (
                    <span className="eyebrow text-foreground ms-2">· open</span>
                  )}
                </td>
                <td className="font-data py-2 text-right tabular-nums">{total}</td>
                <td className={legal ? 'py-2 ps-4' : 'text-destructive py-2 ps-4'}>
                  {legal ? 'Legal' : 'Not legal'}
                </td>
                <td className="py-2">
                  <div className="flex justify-end gap-1">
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
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
