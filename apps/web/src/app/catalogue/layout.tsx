import { CodexScreen } from '@/components/codex/codex-panel';
import { DeckPanel } from '@/components/deck/deck-panel';
import { DeckProvider } from '@/components/deck/deck-provider';
import { openDeckView } from '@/lib/decks';

/**
 * The Codex's frame: the filter rail, the grid and the loadout in one row of
 * framed panels over the land, with the open deck shared by all three.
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
  return (
    <DeckProvider view={await openDeckView()}>
      {/* `CodexScreen` opens the layout: the rail, the grid and the loadout are framed panels of
          their own, and the shell's hero frame steps back so the land shows
          between them (`data-shell="open"`, `codex.css`). */}
      <CodexScreen>
        {children}
        <DeckPanel />
      </CodexScreen>
    </DeckProvider>
  );
}
