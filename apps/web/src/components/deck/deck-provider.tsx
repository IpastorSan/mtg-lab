'use client';

import { createContext, useContext, useMemo, useOptimistic, useState, useTransition } from 'react';

import { changeCount, removeLine, type ActionResult } from '@/app/actions/deck';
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

/** The open deck. Only the catalogue has one, so only its components may ask. */
export function useDeck(): DeckContextValue {
  const context = useContext(DeckContext);
  if (context === null) throw new Error('useDeck outside a DeckProvider');
  return context;
}
