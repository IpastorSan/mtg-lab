'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from 'react';

import { changeCount, removeLine, type ActionResult } from '@/app/actions/deck';
import { parseSixty, SIXTY_KEY, sixtyMilestone } from '@/lib/camp/milestones';
import { celebrate } from '@/lib/codex/milestone';
import { readStored, writeStored } from '@/lib/storage';
import { applyCountChange, EMPTY_VIEW, type DeckCard, type DeckView } from '@/lib/deck-view';

interface DeckContextValue {
  /** The open deck as it will be once every edit in flight lands, or `null` for none. */
  readonly deck: DeckView | null;
  /** Whether an edit is still on its way to the file. */
  readonly saving: boolean;
  /** What the last failed edit said, until the next one. */
  readonly error: string | null;
  readonly countOf: (oracleId: string) => number;
  readonly change: (card: DeckCard, delta: number) => void;
  readonly remove: (card: DeckCard) => void;
}

const DeckContext = createContext<DeckContextValue | null>(null);

/**
 * The open deck, shared by everything on the catalogue that shows or edits it:
 * the panel, the drawer's buttons, and the count on each tile.
 *
 * The server's view is the truth and arrives as a prop; every edit is applied
 * to an optimistic copy at once and sent as a server action, whose response
 * re-renders the route with the deck as the file now says. So a click moves
 * the count immediately, and the curve, pips and validation follow when the
 * deck builder has recomputed them.
 */
export function DeckProvider({
  view,
  children,
}: {
  view: DeckView | null;
  children: React.ReactNode;
}) {
  const [deck, edit] = useOptimistic(
    view,
    (state: DeckView | null, { card, delta }: { card: DeckCard; delta: number }) =>
      applyCountChange(state ?? EMPTY_VIEW, card, delta),
  );
  const [saving, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  useSixtyWatch(view);

  const value = useMemo<DeckContextValue>(() => {
    // Ninety-odd tiles ask for their count on every render; one map answers them all.
    const counts = new Map(deck?.lines.map((line) => [line.oracleId, line.count]));
    const countOf = (oracleId: string): number => counts.get(oracleId) ?? 0;
    const send = (card: DeckCard, delta: number, action: () => Promise<ActionResult>) => {
      setError(null);
      startTransition(async () => {
        edit({ card, delta });
        const result = await action();
        if (result !== undefined) setError(result.error);
      });
    };
    return {
      deck,
      saving,
      error,
      countOf,
      change: (card, delta) => {
        send(card, delta, () => changeCount(card.oracleId, delta));
      },
      remove: (card) => {
        send(card, -countOf(card.oracleId), () => removeLine(card.oracleId));
      },
    };
  }, [deck, saving, error, edit]);

  return <DeckContext value={value}>{children}</DeckContext>;
}

/**
 * The deck-reached-sixty milestone: watches the deck as the server saved it
 * (never the optimistic copy, which runs ahead of the file) and celebrates the
 * first time a deck's count moves to exactly its size in this browser
 * (`sixtyMilestone`). Opening a deck that is already whole is not a move.
 */
function useSixtyWatch(view: DeckView | null): void {
  const previous = useRef<{ id: string; total: number } | null>(null);
  const id = view?.id ?? null;
  const total = view?.total ?? 0;
  const size = view?.size ?? 0;
  const slug = view?.slug ?? '';
  const name = view?.name ?? '';
  useEffect(() => {
    const before = previous.current;
    previous.current = id === null ? null : { id, total };
    if (id === null || before?.id !== id || view?.readOnly !== false) return;
    const found = sixtyMilestone(
      parseSixty(readStored(SIXTY_KEY)),
      { slug, name },
      before.total,
      total,
      size,
    );
    if (found === null) return;
    writeStored(SIXTY_KEY, JSON.stringify(found.next));
    celebrate(found.milestone);
  }, [id, total, size, slug, name, view?.readOnly]);
}

/** The open deck. Only the catalogue has one, so only its components may ask. */
export function useDeck(): DeckContextValue {
  const context = useContext(DeckContext);
  if (context === null) throw new Error('useDeck outside a DeckProvider');
  return context;
}
