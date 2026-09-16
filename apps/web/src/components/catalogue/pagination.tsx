'use client';

import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { Button } from '@/components/ui/button';
import { catalogueHref, withParams } from '@/lib/catalogue-params';

/**
 * Previous and next, as real links.
 *
 * Paging is navigation — it belongs in the history and in a right-click "open in
 * new tab" — so an available step is an anchor, not a button that fetches. At
 * either end there is nowhere to go, and a disabled button says that better than
 * a link back to the page you are already on.
 */
export function Pagination({ page, pageCount }: { page: number; pageCount: number }) {
  const { params } = useCatalogueParams();
  if (pageCount <= 1) return null;

  const step = (to: number, label: string, icon: React.ReactNode, rel: 'prev' | 'next') => {
    const reachable = to >= 1 && to <= pageCount;
    const body = (
      <>
        {rel === 'prev' && icon}
        {label}
        {rel === 'next' && icon}
      </>
    );
    return reachable ? (
      <Button asChild variant="outline" size="sm">
        <Link href={catalogueHref(withParams(params, { page: to }))} scroll={false} rel={rel}>
          {body}
        </Link>
      </Button>
    ) : (
      <Button variant="outline" size="sm" disabled>
        {body}
      </Button>
    );
  };

  return (
    <nav aria-label="Pages" className="flex items-center justify-center gap-3 pt-2">
      {step(page - 1, 'Previous', <ChevronLeftIcon />, 'prev')}
      <span className="text-muted-foreground text-sm tabular-nums">
        {page} / {pageCount}
      </span>
      {step(page + 1, 'Next', <ChevronRightIcon />, 'next')}
    </nav>
  );
}
