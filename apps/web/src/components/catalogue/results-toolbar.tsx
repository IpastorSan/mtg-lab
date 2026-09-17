'use client';

import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { ViewSwitcher } from '@/components/catalogue/view-switcher';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { defaultDirection, SORT_OPTIONS } from '@/lib/catalogue-params';
import type { CardSortKey } from '@mtg-lab/cards';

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
 */
export function ResultsToolbar({
  total,
  page,
  pageCount,
}: {
  total: number;
  page: number;
  pageCount: number;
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
        {pageCount > 1 && (
          <span className="font-data shrink-0">
            page {page} of {pageCount}
          </span>
        )}
      </p>

      <div className="flex shrink-0 items-center gap-1.5">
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
