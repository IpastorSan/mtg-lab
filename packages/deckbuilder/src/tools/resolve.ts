/**
 * The card a tool argument names. A model types names from memory, so an exact
 * match (full name or any face, case and apostrophes folded) comes first, then
 * a prefix search over card names, and more than one candidate is an answer
 * naming them rather than a guess.
 */
import { toFtsQuery } from '@mtg-lab/cards';

import type { CardFacts } from '../pool.js';
import type { ToolContext } from './context.js';

/** How many candidates a "did you mean" offers. */
export const SUGGESTIONS = 5;

export type Resolution =
  | { readonly ok: true; readonly card: CardFacts }
  | { readonly ok: false; readonly message: string };

/**
 * Names whose words start with the query's words, in order of how playable they
 * are: Standard-legal first, Universes Beyond last, then shortest name — the
 * name with the least left untyped is the likeliest meant.
 */
function nameCandidates(ctx: ToolContext, name: string): string[] {
  const match = toFtsQuery(name);
  if (match === '') return [];
  return ctx.db
    .prepare(
      `SELECT c.oracle_id FROM cards_fts JOIN cards c ON c.rowid = cards_fts.rowid
       WHERE cards_fts MATCH ?
       ORDER BY c.legal_standard DESC, c.is_ub, length(c.name), c.name
       LIMIT ?`,
    )
    .all(`name : (${match})`, SUGGESTIONS + 1)
    .map((row) => String(row['oracle_id']));
}

export function resolveCard(ctx: ToolContext, name: string): Resolution {
  const typed = name.trim();
  if (typed === '') return { ok: false, message: 'Give a card name.' };

  const exact = ctx.pool.byName(typed);
  if (exact !== undefined) return { ok: true, card: exact };

  const candidates = nameCandidates(ctx, typed).flatMap((id) => ctx.pool.byId(id) ?? []);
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
