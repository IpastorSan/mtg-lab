/**
 * `get_card`: one card in full — every face's cost, type and oracle text — with
 * what a deck builder decides on: copies owned, the wildcard it would cost,
 * Standard legality and engine support.
 */
import { getCard, type CardDetail } from '@mtg-lab/cards';

import type { ToolContext } from './context.js';
import { resolveCard } from './resolve.js';
import { failure, ok, type ToolOutput } from './result.js';
import { simulatable } from './search.js';

export interface CardDetails {
  readonly card: CardDetail;
  readonly legality: string;
  readonly simulatable: string;
}

function stats(card: CardDetail): string | null {
  if (card.power !== null && card.toughness !== null) return `${card.power}/${card.toughness}`;
  if (card.loyalty !== null) return `loyalty ${card.loyalty}`;
  return null;
}

export function formatCard(details: CardDetails): string {
  const { card } = details;
  const faces = card.faces.flatMap((face, index) => [
    ...(index > 0 ? ['//'] : []),
    `${face.name} ${face.manaCost} — ${face.typeLine}`.replace(/\s+—/, ' —'),
    ...(face.oracleText === '' ? [] : [face.oracleText]),
  ]);
  const pt = stats(card);
  const owned =
    card.owned > 0 ? `owned ${String(card.owned)}` : `owned 0 (${card.rarityBest} wildcard)`;
  return [
    ...faces,
    ...(pt === null ? [] : [pt]),
    `${owned} · Standard: ${details.legality} · sim: ${details.simulatable}`,
  ].join('\n');
}

export function getCardTool(ctx: ToolContext, params: { name: string }): ToolOutput<CardDetails> {
  const found = resolveCard(ctx, params.name);
  if (!found.ok) return failure(found.message);
  const card = getCard(ctx.db, found.card.oracleId);
  if (card === null) return failure(`"${found.card.name}" is not in the pool database.`);
  const details: CardDetails = {
    card,
    legality: found.card.isUb
      ? 'Universes Beyond (excluded)'
      : found.card.legalStandard
        ? 'legal'
        : 'not legal',
    simulatable: simulatable(ctx.support, card.oracleId),
  };
  return ok(formatCard(details), details);
}
