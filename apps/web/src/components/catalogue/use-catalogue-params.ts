'use client';

import { useRouter, useSearchParams } from 'next/navigation';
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
 *
 * `replace` is for a change the reader did not make: a remembered view written
 * into an address that did not name one is the URL catching up with the page,
 * not a step to go back to.
 */
export function useCatalogueParams(): {
  params: CatalogueParams;
  update: (changes: Partial<CatalogueParams>, options?: { replace?: boolean }) => void;
} {
  const search = useSearchParams();
  const router = useRouter();

  const params = useMemo(() => parseCatalogueParams(search), [search]);

  const update = useCallback(
    (changes: Partial<CatalogueParams>, options?: { replace?: boolean }) => {
      const href = catalogueHref(withParams(params, changes));
      if (options?.replace === true) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [router, params],
  );

  return { params, update };
}
