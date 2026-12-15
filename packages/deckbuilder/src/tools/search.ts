/**
 * `search_cards`: the hybrid search with the deck builder's filters, as flat
 * arguments a model fills in reliably (`colors: "RG"`, `types: "Creature"`)
 * and a compact table back — one row per card, owned copies, the wildcard an
 * unowned card would cost, and whether the engine can simulate it yet.
 */
import { CARD_TYPES } from '@mtg-lab/cards/options';
import { searchCards, type CardFilter, type SearchMode } from '@mtg-lab/cards/search';
import type { SupportIndex } from '@mtg-lab/cards/support';

import { COLORS, type Color } from '../deck.js';
import type { ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';

export interface SearchParams {
  readonly query: string;
  /** Deck colours as letters or words: `"RG"`, `"R,G"`, `"red green"`. */
  readonly colors?: string;
  readonly maxManaValue?: number;
  /** Card types, any of which may match: `"Creature"`, `"Instant, Sorcery"`. */
  readonly types?: string;
  readonly ownedOnly?: boolean;
  readonly limit?: number;
}

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 30;

/** What a card's row says about the engine, from `support.json`. */
export function simulatable(support: SupportIndex, oracleId: string): string {
  return support[oracleId]?.status ?? 'not compiled yet';
}

export interface SearchRow {
  readonly oracleId: string;
  readonly name: string;
  readonly manaCost: string;
  readonly manaValue: number;
  readonly typeLine: string;
  readonly oracleText: string;
  readonly owned: number;
  /** The cheapest rarity it was printed at on Arena, when none are owned. */
  readonly wildcard: string | null;
  readonly simulatable: string;
}

export interface SearchDetails {
  readonly query: string;
  readonly mode: SearchMode;
  readonly filter: CardFilter;
  readonly hits: readonly SearchRow[];
}

const COLOR_WORDS: Readonly<Record<string, Color>> = {
  white: 'W',
  blue: 'U',
  black: 'B',
  red: 'R',
  green: 'G',
};

/**
 * `"RG"`, `"R, G"`, `"red/green"` → `['R', 'G']`. `C` and `colorless` are
 * accepted and add nothing: colourless cards fit every colour filter already.
 *
 * @throws naming the word it could not read
 */
export function parseColors(text: string): Color[] {
  const colors = new Set<Color>();
  for (const word of text
    .toLowerCase()
    .split(/[\s,/+]+/)
    .filter(Boolean)) {
    const named = COLOR_WORDS[word];
    if (named !== undefined) colors.add(named);
    else if (word === 'colorless' || word === 'colourless') continue;
    else if (/^[wubrgc]+$/.test(word)) {
      for (const letter of word.toUpperCase()) {
        if ((COLORS as readonly string[]).includes(letter)) colors.add(letter as Color);
      }
    } else {
      throw new Error(`colors: cannot read "${word}" — use letters WUBRG or colour names`);
    }
  }
  return COLORS.filter((color) => colors.has(color));
}

/**
 * `"creature, instant"` → `['Creature', 'Instant']`.
 *
 * @throws naming a word that is not a card type
 */
export function parseTypes(text: string): string[] {
  return text
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((word) => {
      const type = CARD_TYPES.find((known) => known.toLowerCase() === word.toLowerCase());
      if (type === undefined) {
        throw new Error(`types: "${word}" is not a card type — one of ${CARD_TYPES.join(', ')}`);
      }
      return type;
    });
}

function toFilter(params: SearchParams): CardFilter {
  const colors = params.colors === undefined ? [] : parseColors(params.colors);
  const types = params.types === undefined ? [] : parseTypes(params.types);
  return {
    ...(colors.length > 0 ? { colors } : {}),
    ...(params.maxManaValue === undefined ? {} : { maxManaValue: params.maxManaValue }),
    ...(types.length > 0 ? { types } : {}),
    ...(params.ownedOnly === true ? { ownedOnly: true } : {}),
  };
}

/** What the filter was, in words, for the line above the table. */
function describeFilter(filter: CardFilter): string {
  const parts = [
    filter.colors === undefined ? null : `colors ${filter.colors.join('')}`,
    filter.maxManaValue === undefined ? null : `mana value ≤ ${String(filter.maxManaValue)}`,
    filter.types === undefined ? null : `types ${filter.types.join('/')}`,
    filter.ownedOnly === true ? 'owned only' : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? '' : `; ${parts.join(', ')}`;
}

/** Oracle text on one line, cut to fit a table row. */
function brief(text: string, width = 90): string {
  const line = text.replace(/\s*\n\s*/g, ' / ');
  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}

function ownedCell(row: SearchRow): string {
  return row.wildcard === null ? String(row.owned) : `0 (${row.wildcard} wc)`;
}

export function formatSearch(details: SearchDetails): string {
  const head = `${String(details.hits.length)} cards for "${details.query}" (${details.mode} search${describeFilter(details.filter)})`;
  if (details.hits.length === 0) return `${head}. Loosen a filter or reword the query.`;
  const rows = details.hits.map((row) =>
    [
      row.name,
      row.manaCost === '' ? '-' : row.manaCost,
      row.typeLine,
      ownedCell(row),
      row.simulatable,
      brief(row.oracleText),
    ]
      .join(' | ')
      .trimEnd(),
  );
  return [head, 'name | cost | type | owned | sim | text', ...rows].join('\n');
}

export async function searchCardsTool(
  ctx: ToolContext,
  params: SearchParams,
): Promise<ToolOutput<SearchDetails>> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(params.limit ?? DEFAULT_LIMIT)));
  let filter: CardFilter;
  try {
    filter = toFilter(params);
  } catch (error) {
    return failure((error as Error).message);
  }
  const result = await searchCards(ctx.db, { query: params.query, filter, limit });
  const details: SearchDetails = {
    query: params.query,
    mode: result.mode,
    filter,
    hits: result.hits.map(({ card, owned }) => ({
      oracleId: card.oracleId,
      name: card.name,
      manaCost: card.manaCost,
      manaValue: card.manaValue,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      owned,
      wildcard: owned > 0 ? null : card.rarityBest,
      simulatable: simulatable(ctx.support, card.oracleId),
    })),
  };
  return ok(formatSearch(details), details);
}
