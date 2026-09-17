'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { viewOf } from '@/lib/catalogue-params';
import { cn } from '@/lib/utils';
import {
  applyView,
  chooseView,
  DEFAULT_VIEW,
  getServerView,
  getView,
  subscribeToView,
  VIEWS,
  type CardView,
} from '@/lib/view';

/** Arrow keys move within a radio group; nothing else in this one does. */
const STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/**
 * Text tiles or card art — the same two-button group as the land switcher, at
 * the other end of the toolbar from the sort it sits beside.
 *
 * A click paints and then navigates, in that order. `chooseView` writes the
 * attribute the CSS is keyed off, so the grid changes in the same frame and
 * nothing waits for a server; `update` puts the choice in the URL, so it can be
 * pasted, reloaded and stepped back through, and so the *server* rebuilds the
 * tile, page and filter links with the view in them. That second half is why
 * this is a real navigation and not a `history.pushState`: the links are built
 * where the pool is read.
 *
 * The effect is the other direction — the page following the URL. A URL that
 * names a view wins, which is what a link is for. A URL that names none means
 * the default, *except* on the address you arrived at, where the remembered
 * choice gets one say and is written back into the URL (`replace`, because the
 * reader did not ask for a history entry). Both cases have to be told apart from
 * each other and from a re-run on the same address, which is what `asked`'s
 * previous value does: `undefined` is the landing, a view going to `null` is a
 * step back onto a page that never had one.
 */
export function ViewSwitcher() {
  const view = useSyncExternalStore(subscribeToView, getView, getServerView);
  const { update } = useCatalogueParams();
  const asked = viewOf(useSearchParams());
  const previous = useRef<CardView | null | undefined>(undefined);

  useEffect(() => {
    const before = previous.current;
    previous.current = asked;

    if (asked !== null) {
      applyView(asked);
    } else if (before === undefined) {
      const remembered = getView();
      if (remembered !== DEFAULT_VIEW) update({ view: remembered }, { replace: true });
    } else if (before !== null) {
      applyView(DEFAULT_VIEW);
    }
  }, [asked, update]);

  function choose(next: CardView) {
    chooseView(next);
    update({ view: next });
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();

    const index = VIEWS.findIndex((option) => option.value === view);
    const next = VIEWS[(index + step + VIEWS.length) % VIEWS.length];
    if (next === undefined) return;
    choose(next.value);
    event.currentTarget
      .querySelector<HTMLButtonElement>(`[data-view-option='${next.value}']`)
      ?.focus();
  }

  return (
    <nav
      aria-label="Grid view"
      onKeyDown={onKeyDown}
      className="flex items-center gap-1"
      data-testid="view-switcher"
    >
      {VIEWS.map((option) => {
        const active = option.value === view;
        return (
          <button
            key={option.value}
            type="button"
            data-view-option={option.value}
            aria-pressed={active}
            tabIndex={active ? 0 : -1}
            onClick={() => {
              choose(option.value);
            }}
            className={cn(
              'eyebrow rounded-sm border px-2 py-1.5 transition-colors duration-120',
              active
                ? 'border-foreground bg-secondary text-foreground'
                : 'hover:bg-secondary hover:text-foreground border-transparent',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </nav>
  );
}
