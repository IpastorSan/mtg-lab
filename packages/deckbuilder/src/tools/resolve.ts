/**
 * The card a tool argument names. A model types names from memory, so an exact
 * match (full name or any face, case and apostrophes folded) comes first, then
 * a prefix search over card names, and more than one candidate is an answer
 * naming them rather than a guess.
 */
import { cardsByNamePrefix } from '@mtg-lab/cards';

import type { CardFacts } from '../pool.js';
import type { ToolContext } from './context.js';

/** How many candidates a "did you mean" offers. */
const SUGGESTIONS = 5;

export type Resolution =
  | { readonly ok: true; readonly card: CardFacts }
  | { readonly ok: false; readonly message: string };

export function resolveCard(ctx: ToolContext, name: string): Resolution {
  const typed = name.trim();
  if (typed === '') return { ok: false, message: 'Give a card name.' };

  const exact = ctx.pool.byName(typed);
  if (exact !== undefined) return { ok: true, card: exact };

  // One more than is offered, to know whether to say there are others.
  const candidates = cardsByNamePrefix(ctx.db, typed, SUGGESTIONS + 1).flatMap(
    (id) => ctx.pool.byId(id) ?? [],
  );
  const [only] = candidates;
  if (only !== undefined && candidates.length === 1) return { ok: true, card: only };
  if (candidates.length === 0) {
    return { ok: false, message: `No card named "${typed}" in the pool. Try search_cards.` };
  }
  const names = candidates.slice(0, SUGGESTIONS).map((card) => card.name);
  const more = candidates.length > SUGGESTIONS ? ', …' : '';
  return {
    ok: false,
    message: `"${typed}" is ambiguous. Did you mean: ${names.join('; ')}${more}?`,
  };
}
