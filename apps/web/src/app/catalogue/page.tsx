import type { Metadata } from 'next';

import { CardDrawer } from '@/components/catalogue/card-drawer';
import { CardTile } from '@/components/catalogue/card-tile';
import { EmptyResults } from '@/components/catalogue/empty-results';
import { FilterPanel } from '@/components/catalogue/filter-panel';
import { HitRanksDetail } from '@/components/catalogue/hit-ranks';
import { CodexPanel, PanelTitle } from '@/components/codex/codex-panel';
import { Pagination } from '@/components/catalogue/pagination';
import { ResultsToolbar } from '@/components/catalogue/results-toolbar';
import {
  catalogueHref,
  parseCatalogueParams,
  searchParamsOf,
  withParams,
} from '@/lib/catalogue-params';
import { deckCard } from '@/lib/decks';
import { queryCard, queryFacets } from '@/lib/pool';
import { catalogueResults, type CatalogueResults } from '@/lib/search';
import { simulatableOracleIds } from '@/lib/support';

export const metadata: Metadata = {
  title: 'Catalogue · mtg-lab',
};

/**
 * The card pool, as the Codex: an inventory of card tiles in a framed panel,
 * the filter rail's sections as bookmarks along its own panel's edge.
 *
 * The grid is the page — filters sit in a rail beside it rather than above it,
 * so narrowing the pool never pushes the cards off the screen, and the page
 * shows as many of them as will fit. Everything is read here, on the server, out
 * of the SQLite pool; the client components below are the controls that rewrite
 * the URL, and the URL is what this function reads.
 *
 * With words in the search box the grid is the hybrid search's answer instead
 * of a listing (`lib/search.ts`). A search that throws — a model that will not
 * load, a pool without the vector extension — is reported where the cards would
 * be, and the rest of the page goes on working.
 */
export default async function CataloguePage({ searchParams }: PageProps<'/catalogue'>) {
  const params = parseCatalogueParams(searchParamsOf(await searchParams));
  const simulatable = simulatableOracleIds();

  let results: CatalogueResults | null = null;
  let failure = '';
  try {
    results = await catalogueResults(params, simulatable);
  } catch (error) {
    console.error('catalogue search failed', error);
    failure = error instanceof Error ? error.message : String(error);
  }
  const facets = queryFacets();
  const card = params.card === null ? null : queryCard(params.card);
  const mode = results?.mode ?? null;
  const cardRanks = card === null ? undefined : results?.ranks.get(card.oracleId);

  let notice: React.ReactNode = null;
  if (results === null) {
    notice = (
      <EmptyResults
        failed
        title="The search did not run"
        hint="Rebuild the pool with pnpm cards build --embed, then reload — or clear the search to list the pool."
        detail={failure}
      />
    );
  } else if (results.cards.length === 0) {
    notice =
      params.text === '' ? (
        <EmptyResults />
      ) : (
        <EmptyResults
          title={`Nothing in the pool matches “${params.text}”`}
          hint="Say it in other words, or widen a filter."
        />
      );
  }

  /* A fragment: the row these sit in, and the deck panel at its end, are the
     layout's, so the panel keeps its state while the filters change. */
  return (
    <>
      <CodexPanel
        as="aside"
        aria-label="Filters"
        title={<PanelTitle>Index</PanelTitle>}
        className="order-1 lg:sticky lg:top-24 lg:w-64 lg:shrink-0"
      >
        <FilterPanel facets={facets} simulatableCount={simulatable.length} />
      </CodexPanel>

      <CodexPanel
        as="main"
        title={<PanelTitle as="h1">Codex</PanelTitle>}
        className="order-3 min-w-0 flex-1 space-y-4 lg:order-2"
      >
        <ResultsToolbar
          total={results?.total ?? 0}
          page={results?.page ?? 1}
          pageCount={results?.pageCount ?? 0}
          mode={mode}
        />

        {notice ?? (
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
            {results?.cards.map((summary) => (
              <li key={summary.oracleId} className="min-w-0">
                <CardTile
                  card={summary}
                  href={catalogueHref(withParams(params, { card: summary.oracleId }))}
                  ranks={params.ranks ? results.ranks.get(summary.oracleId) : undefined}
                />
              </li>
            ))}
          </ul>
        )}

        {results !== null && <Pagination page={results.page} pageCount={results.pageCount} />}
      </CodexPanel>

      <CardDrawer
        card={card}
        deckCard={card === null ? null : deckCard(card.oracleId)}
        matched={
          cardRanks !== undefined &&
          mode !== null && <HitRanksDetail ranks={cardRanks} mode={mode} />
        }
      />
    </>
  );
}
