'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo } from 'react';

import {
  catalogueHref,
  parseCatalogueParams,
  withParams,
  type CatalogueParams,
} from '@/lib/catalogue-params';

/**
 * Read the catalogue's state out of the URL, and change it by navigating.
 *
 * Every control shares this: there is no second copy of the filter state in
 * React, so Back, Forward, reload and a pasted link all behave the same way.
 * `scroll: false` keeps the grid where it is — re-filtering is not a new page
 * so much as the same page, narrowed.
 */
export function useCatalogueParams(): {
  params: CatalogueParams;
  update: (changes: Partial<CatalogueParams>) => void;
  onCatalogue: boolean;
} {
  const search = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const params = useMemo(() => parseCatalogueParams(search), [search]);

  const update = useCallback(
    (changes: Partial<CatalogueParams>) => {
      router.push(catalogueHref(withParams(params, changes)), { scroll: false });
    },
    [router, params],
  );

  return { params, update, onCatalogue: pathname === '/catalogue' };
}
