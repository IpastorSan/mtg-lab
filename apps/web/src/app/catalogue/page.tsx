import type { Metadata } from 'next';

import { CardDrawer } from '@/components/catalogue/card-drawer';
import { CardTile } from '@/components/catalogue/card-tile';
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

  return (
    <div className="flex flex-col gap-6 px-4 py-6 lg:flex-row">
      <aside className="lg:sticky lg:top-20 lg:h-fit lg:w-60 lg:shrink-0">
        <FilterPanel facets={facets} simulatableCount={simulatable.length} />
      </aside>

      <main className="min-w-0 flex-1 space-y-4">
        <ResultsToolbar total={results.total} page={results.page} pageCount={results.pageCount} />

        {results.cards.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border border-dashed p-12 text-center text-sm">
            No card in the pool matches that. Widen a filter, or clear them all.
          </p>
        ) : (
          <ul
            data-testid="card-grid"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-8"
          >
            {results.cards.map((summary, index) => (
              <li key={summary.oracleId}>
                <CardTile
                  card={summary}
                  href={catalogueHref(withParams(params, { card: summary.oracleId }))}
                  priority={index < 6}
                />
              </li>
            ))}
          </ul>
        )}

        <Pagination page={results.page} pageCount={results.pageCount} />
      </main>

      <CardDrawer card={card} />
    </div>
  );
}
