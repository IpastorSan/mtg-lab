import type { Metadata } from 'next';

import { CardDrawer } from '@/components/catalogue/card-drawer';
import { CardTile } from '@/components/catalogue/card-tile';
import { EmptyResults } from '@/components/catalogue/empty-results';
import { FilterPanel } from '@/components/catalogue/filter-panel';
import { Pagination } from '@/components/catalogue/pagination';
import { ResultsToolbar } from '@/components/catalogue/results-toolbar';
import {
  catalogueHref,
  PAGE_SIZE,
  parseCatalogueParams,
  searchParamsOf,
  toCardFilter,
  withParams,
} from '@/lib/catalogue-params';
import { deckCard } from '@/lib/decks';
import { queryCard, queryCards, queryFacets } from '@/lib/pool';
import { simulatableOracleIds } from '@/lib/support';

export const metadata: Metadata = {
  title: 'Catalogue · mtg-lab',
};

/**
 * The card pool, as a wall of cards.
 *
 * The grid is the page — filters sit in a rail beside it rather than above it,
 * so narrowing the pool never pushes the cards off the screen, and the page
 * shows as many of them as will fit. Everything is read here, on the server, out
 * of the SQLite pool; the client components below are the controls that rewrite
 * the URL, and the URL is what this function reads.
 */
export default async function CataloguePage({ searchParams }: PageProps<'/catalogue'>) {
  const params = parseCatalogueParams(searchParamsOf(await searchParams));
  const simulatable = simulatableOracleIds();

  const results = queryCards({
    filter: toCardFilter(params, simulatable),
    sort: params.sort,
    direction: params.direction,
    page: params.page,
    pageSize: PAGE_SIZE,
  });
  const facets = queryFacets();
  const card = params.card === null ? null : queryCard(params.card);

  /* A fragment: the row these sit in, and the deck panel at its end, are the
     layout's, so the panel keeps its state while the filters change. */
  return (
    <>
      <aside className="order-1 lg:sticky lg:top-20 lg:h-fit lg:w-60 lg:shrink-0">
        <FilterPanel facets={facets} simulatableCount={simulatable.length} />
      </aside>

      <main className="order-3 min-w-0 flex-1 space-y-4 lg:order-2">
        <ResultsToolbar total={results.total} page={results.page} pageCount={results.pageCount} />

        {results.cards.length === 0 ? (
          <EmptyResults />
        ) : (
          /* One grid, two ways to size it, and `<html data-view>` picks before
             the first paint — which is why nothing here has to know which.
             268px is four lines of rules text at 13px, the real constraint on
             how narrow a *text* tile may be. An art tile is sized by the wall
             instead: 10.5rem keeps two columns at 400px, and `100%/8` caps a
             wide screen at seven rather than letting cards shrink to stamps. */
          <ul
            data-testid="card-grid"
            className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,268px),1fr))] gap-3.5 art:grid-cols-[repeat(auto-fill,minmax(max(10.5rem,100%/8),1fr))]"
          >
            {results.cards.map((summary) => (
              <li key={summary.oracleId} className="min-w-0">
                <CardTile
                  card={summary}
                  href={catalogueHref(withParams(params, { card: summary.oracleId }))}
                />
              </li>
            ))}
          </ul>
        )}

        <Pagination page={results.page} pageCount={results.pageCount} />
      </main>

      <CardDrawer card={card} deckCard={card === null ? null : deckCard(card.oracleId)} />
    </>
  );
}
