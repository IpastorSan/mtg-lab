'use client';

import { SearchIcon, XIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Long enough that a word is finished, short enough to feel like it is live. */
const DEBOUNCE_MS = 250;

/**
 * Search over the pool, typed into the header.
 *
 * The query runs the hybrid search (`lib/search.ts`): the sidebar's filters,
 * then BM25 over name, type line and oracle text and a vector kNN over the same,
 * fused by rank — or BM25 alone on a pool with no vectors yet. Typing rewrites
 * the URL rather than fetching, so a search is a place you can go back to, and
 * the result ordering switches to "best match" on its own — alphabetical results
 * for a search are a list, not an answer.
 */
export function SearchInput() {
  const { params, update } = useCatalogueParams();
  const [text, setText] = useState(params.text);
  const committed = useRef(params.text);

  // Someone else changed the URL — a cleared filter, Back, a pasted link.
  useEffect(() => {
    if (params.text !== committed.current) {
      committed.current = params.text;
      setText(params.text);
    }
  }, [params.text]);

  useEffect(() => {
    if (text === committed.current) return;
    const timer = setTimeout(() => {
      committed.current = text;
      update({ text });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text, update]);

  return (
    <div className="relative w-full md:w-auto">
      <SearchIcon
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
      />
      <Input
        type="search"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        placeholder="Search cards"
        aria-label="Search cards"
        className="w-full pl-8 md:w-56"
      />
      {text !== '' && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Clear search"
          className="absolute top-1/2 right-0.5 size-7 -translate-y-1/2"
          onClick={() => {
            setText('');
          }}
        >
          <XIcon />
        </Button>
      )}
    </div>
  );
}
