/**
 * `get_card`: one card in full — every face's cost, type and oracle text — with
 * what a deck builder decides on: copies owned, the wildcard it would cost,
 * Standard legality and engine support, and the cards it pairs well with
 * (`retrieval/synergy.ts`), in the open deck's colours when there is one.
 */
import { getCard, type CardDetail } from '@mtg-lab/cards';

import { colorPips, COLORS, type Deck } from '../deck.js';
import type { CardFacts } from '../pool.js';
import { pairsWellWith, synergyIndex, type Pairing } from '../retrieval/synergy.js';
import { simulatable, type ToolContext } from './context.js';
import { resolveCard } from './resolve.js';
import { failure, ok, type ToolOutput } from './result.js';

export interface CardDetails {
  readonly card: CardDetail;
  readonly legality: string;
  readonly simulatable: string;
  /** Playable cards sharing its tribes, keywords and mechanics, best first. */
  readonly pairs: readonly Pairing[];
}

const PAIRS_SHOWN = 5;

function stats(card: CardDetail): string | null {
  if (card.power !== null && card.toughness !== null) return `${card.power}/${card.toughness}`;
  if (card.loyalty !== null) return `loyalty ${card.loyalty}`;
  return null;
}

function formatCard(details: CardDetails): string {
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
    ...(details.pairs.length === 0
      ? []
      : [
          `Pairs well with: ${details.pairs
            .map((pair) => `${pair.name} (${pair.shared.join(', ')})`)
            .join(' · ')}`,
        ]),
  ].join('\n');
}

function legality(card: CardFacts): string {
  if (card.isUb) return 'Universes Beyond (excluded)';
  return card.legalStandard ? 'legal' : 'not legal';
}

/**
 * The colours partners may be in: the open deck's, when it has coloured pips,
 * otherwise the card's own (`undefined` lets `pairsWellWith` read them).
 */
function partnerColors(ctx: ToolContext, deck: Deck | null): string[] | undefined {
  if (deck === null) return undefined;
  const pips = colorPips(deck, ctx.pool);
  const colors = COLORS.filter((color) => pips[color] > 0);
  return colors.length === 0 ? undefined : colors;
}

export function getCardTool(
  ctx: ToolContext,
  params: { name: string },
  deck: Deck | null = null,
): ToolOutput<CardDetails> {
  const found = resolveCard(ctx, params.name);
  if (!found.ok) return failure(found.message);
  const card = getCard(ctx.db, found.card.oracleId);
  if (card === null) return failure(`"${found.card.name}" is not in the pool database.`);
  const colors = partnerColors(ctx, deck);
  const details: CardDetails = {
    card,
    legality: legality(found.card),
    simulatable: simulatable(ctx.support, card.oracleId),
    pairs: pairsWellWith(synergyIndex(ctx.db), card.oracleId, {
      limit: PAIRS_SHOWN,
      ...(colors === undefined ? {} : { colors }),
    }),
  };
  return ok(formatCard(details), details);
}
