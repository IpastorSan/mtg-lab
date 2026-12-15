'use client';

import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { ViewSwitcher } from '@/components/catalogue/view-switcher';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Toggle } from '@/components/ui/toggle';
import { defaultDirection, SORT_OPTIONS } from '@/lib/catalogue-params';
import type { CardSortKey } from '@mtg-lab/cards';
import type { SearchMode } from '@mtg-lab/cards/search';

/** What the mode badge says when you point at it. */
const MODE_TITLES: Readonly<Record<Exclude<SearchMode, 'filter'>, string>> = {
  hybrid: 'Ranked by words (BM25) and meaning (vectors), fused',
  text: 'Ranked by words alone: the pool has no vectors yet (pnpm cards build --embed)',
};

/**
 * How many cards matched, how they are drawn, and how they are ordered.
 *
 * The count sits in the gap of a type-line rule — the hairline under a printed
 * card's type line, borrowed. It is allowed to be here only because it carries
 * something: take the number out and the rule would be decoration.
 *
 * "Best match" is only offered while there is something to match: BM25 has no
 * opinion about an unfiltered pool, and a sort option that silently means
 * something else would be worse than one that is not there.
 *
 * A search also says which retrievers answered it — `hybrid` once the pool has
 * vectors, `text` before — and offers its ranks, so the fusion can be watched
 * at work rather than taken on trust.
 */
export function ResultsToolbar({
  total,
  page,
  pageCount,
  mode,
}: {
  total: number;
  page: number;
  pageCount: number;
  /** Which search answered, or `null` for a plain listing. */
  mode: Exclude<SearchMode, 'filter'> | null;
}) {
  const { params, update } = useCatalogueParams();
  const options = SORT_OPTIONS.filter((option) => option.key !== 'relevance' || params.text !== '');

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p
        className="typeline eyebrow min-w-0 flex-1 basis-64"
        aria-live="polite"
        data-testid="result-count"
      >
        <span className="text-foreground">
          <span className="font-data">{total.toLocaleString()}</span>{' '}
          {total === 1 ? 'card' : 'cards'}
        </span>
        {mode !== null && (
          <Badge data-testid="search-mode" title={MODE_TITLES[mode]}>
            {mode}
          </Badge>
        )}
        {pageCount > 1 && (
          <span className="font-data shrink-0">
            page {page} of {pageCount}
          </span>
        )}
      </p>

      <div className="flex shrink-0 items-center gap-1.5">
        {mode !== null && (
          <Toggle
            size="sm"
            pressed={params.ranks}
            onPressedChange={(ranks) => {
              update({ ranks });
            }}
            title="Show each hit's BM25 rank, vector rank and fused score"
          >
            Ranks
          </Toggle>
        )}
        <ViewSwitcher />
        <Select
          value={params.sort}
          onValueChange={(value) => {
            const sort = value as CardSortKey;
            update({ sort, direction: defaultDirection(sort) });
          }}
        >
          <SelectTrigger size="sm" className="w-40" aria-label="Sort by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={params.direction === 'asc' ? 'Ascending' : 'Descending'}
          onClick={() => {
            update({ direction: params.direction === 'asc' ? 'desc' : 'asc' });
          }}
        >
          {params.direction === 'asc' ? <ArrowUpIcon /> : <ArrowDownIcon />}
        </Button>
      </div>
    </div>
  );
}
