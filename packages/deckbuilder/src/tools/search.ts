/**
 * `search_cards`: the hybrid search with the deck builder's filters, as flat
 * arguments a model fills in reliably (`colors: "RG"`, `types: "Creature"`)
 * and a compact table back — one row per card, owned copies, the wildcard an
 * unowned card would cost, and whether the engine can simulate it yet.
 *
 * With Clef available the query is also read for the filters it implies (a
 * role, colours, a cost) and the top hits are put in order by how well each
 * answers it, with the open deck's summary beside the ask; the probability is
 * the `fit` column. `retrieval/retrieve.ts` has the steps; the arguments the
 * model sets by hand always win over what was read from the query.
 */
import { join } from 'node:path';

import { cardTags, hasCardTags } from '@mtg-lab/cards';
import { CARD_TYPES } from '@mtg-lab/cards/options';
import type { CardFilter, SearchMode } from '@mtg-lab/cards/search';

import { COLORS, type Color, type Deck } from '../deck.js';
import { deckContext, type DeckContext } from '../retrieval/deck.js';
import { retrieve } from '../retrieval/retrieve.js';
import { simulatable, type ToolContext } from './context.js';
import { ok, type ToolOutput } from './result.js';
import { deckStats } from './stats.js';

export interface SearchParams {
  readonly query: string;
  /** Deck colours as letters or words: `"RG"`, `"R,G"`, `"red green"`. */
  readonly colors?: string;
  readonly maxManaValue?: number;
  /** Card types, any of which may match: `"Creature"`, `"Instant, Sorcery"`. */
  readonly types?: string;
  readonly ownedOnly?: boolean;
  readonly limit?: number;
  /** Read the open deck (colours, curve, roles) into the search. Default on when a deck is open. */
  readonly useDeckContext?: boolean;
  /** Let Clef put the top hits in order. Default on. */
  readonly rerank?: boolean;
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 30;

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
  /** Clef's probability that the card answers the query, when the hits were reranked. */
  readonly explain: number | null;
}

export interface SearchDetails {
  readonly query: string;
  readonly mode: SearchMode;
  readonly filter: CardFilter;
  readonly hits: readonly SearchRow[];
  /** Whether Clef put the hits in order. */
  readonly reranked: boolean;
  /** Whether the open deck was read into the search. */
  readonly deckContext: boolean;
  /** What the Clef steps cost, in US dollars; 0 when cached or off. */
  readonly costUsd: number;
  /** Why the Clef steps did not run, when they were wanted. */
  readonly note: string | null;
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
    filter.roles === undefined ? null : `role ${filter.roles.join('/')}`,
    filter.colors === undefined ? null : `colors ${filter.colors.join('')}`,
    filter.minManaValue === undefined ? null : `mana value ≥ ${String(filter.minManaValue)}`,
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

function formatSearch(details: SearchDetails): string {
  const how = [
    `${details.mode} search${describeFilter(details.filter)}`,
    ...(details.deckContext ? ['read against the open deck'] : []),
    ...(details.reranked ? ['ordered by Clef'] : []),
  ].join('; ');
  const head = `${String(details.hits.length)} cards for "${details.query}" (${how})`;
  const note = details.note === null ? [] : [`Clef skipped: ${details.note}`];
  if (details.hits.length === 0) {
    return [`${head}. Loosen a filter or reword the query.`, ...note].join('\n');
  }
  const rows = details.hits.map((row) =>
    [
      ...(details.reranked ? [fitCell(row.explain)] : []),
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
  const columns = `${details.reranked ? 'fit | ' : ''}name | cost | type | owned | sim | text`;
  return [head, ...note, columns, ...rows].join('\n');
}

/** Clef's probability as a percentage: `87%`. */
function fitCell(explain: number | null): string {
  return explain === null ? '-' : `${String(Math.round(explain * 100))}%`;
}

/** The deck as retrieval reads it, or `null` when there is no deck worth reading. */
function contextOf(ctx: ToolContext, deck: Deck | null): DeckContext | null {
  if (deck === null || deck.main.length === 0) return null;
  const ids = deck.main.flatMap((entry) => (entry.oracleId === null ? [] : [entry.oracleId]));
  const tags = hasCardTags(ctx.db) ? cardTags(ctx.db, ids) : null;
  return deckContext(deckStats(deck, ctx.pool, tags), deck.strategy);
}

export async function searchCardsTool(
  ctx: ToolContext,
  params: SearchParams,
  deck: Deck | null = null,
): Promise<ToolOutput<SearchDetails>> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(params.limit ?? DEFAULT_LIMIT)));
  // A filter it cannot read throws a sentence naming the argument; the caller's
  // `guarded` turns that into the answer.
  const filter = toFilter(params);
  const context = params.useDeckContext === false ? null : contextOf(ctx, deck);
  const result = await retrieve(ctx.db, {
    query: params.query,
    filter,
    limit,
    deck: context,
    classifier: ctx.classifier ?? null,
    ...(ctx.cacheRoot === undefined
      ? {}
      : {
          intentCacheDir: join(ctx.cacheRoot, 'intent'),
          rerankCacheDir: join(ctx.cacheRoot, 'rerank'),
        }),
    ...(params.rerank === undefined ? {} : { rerank: params.rerank }),
  });
  const details: SearchDetails = {
    query: params.query,
    mode: result.mode,
    filter: result.filter,
    reranked: result.reranked,
    deckContext: context !== null,
    costUsd: result.costUsd,
    note: result.clefError,
    hits: result.hits.map(({ card, owned, explain }) => ({
      oracleId: card.oracleId,
      name: card.name,
      manaCost: card.manaCost,
      manaValue: card.manaValue,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      owned,
      wildcard: owned > 0 ? null : card.rarityBest,
      simulatable: simulatable(ctx.support, card.oracleId),
      explain: explain ?? null,
    })),
  };
  return ok(formatSearch(details), details);
}
