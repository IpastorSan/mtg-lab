import { cookies } from 'next/headers';

import { DeckPanel } from '@/components/deck/deck-panel';
import { DeckProvider } from '@/components/deck/deck-provider';
import { CURRENT_DECK_COOKIE, deckView, parseDeckId, readDeck } from '@/lib/decks';

/**
 * The catalogue's frame: the filter rail, the grid and the deck panel in one
 * row, with the open deck shared by all three.
 *
 * The panel lives here rather than in the page because a layout is not
 * re-rendered when only the query string changes — filtering, paging and
 * opening a card leave the panel exactly as it was. A deck edit re-renders it,
 * since every edit action refreshes the route, and that is the only time the
 * deck can have changed.
 *
 * Which deck is open comes from a cookie rather than the URL: the catalogue's
 * URL is its filters, every link on the page rewrites it, and the Decks page has
 * to know the same answer without being handed it.
 */
export default async function CatalogueLayout({ children }: LayoutProps<'/catalogue'>) {
  const id = parseDeckId((await cookies()).get(CURRENT_DECK_COOKIE)?.value);
  const deck = id === null ? null : readDeck(id);

  return (
    <DeckProvider view={id === null || deck === null ? null : deckView(deck, id)}>
      <div className="flex flex-col gap-6 px-4 py-6 lg:flex-row">
        {children}
        <DeckPanel />
      </div>
    </DeckProvider>
  );
}
