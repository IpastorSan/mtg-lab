/**
 * Reading the pool back out: the filter/sort/page query the catalogue runs, the
 * single-card lookup behind its detail drawer, and the facet counts that tell a
 * filter panel which options are worth showing.
 *
 * These live here rather than in the web app because they are not a UI concern:
 * `cards search`, the deck builder's retrieval and the catalogue all want the
 * same "Standard-legal, two mana or less, that I own" question answered the same
 * way, and a second implementation would drift from this one the first time the
 * schema moves.
 *
 * Everything is read-only and synchronous — `node:sqlite` has no async API and
 * the whole pool is 3 500 rows on local disk, so a page comes back in under a
 * millisecond and there is nothing to cache.
 */

import type { DatabaseSync } from 'node:sqlite';

import { num, nullableStr, str, strings, type Row } from '../db/rows.js';
import {
  CARD_COLORS,
  CARD_RARITIES,
  CARD_TYPES,
  defaultDirection,
  defaultSort,
  effectiveSort,
} from './options.js';
import type { CardColor, CardSortKey, CardRarity, CardType, SortDirection } from './options.js';
import { splitJoinedFaces } from './build.js';

export * from './options.js';

/**
 * Layouts whose faces have an image each. Everything else — split, adventure,
 * prepare, saga — prints both halves on one card, so its faces share the one
 * image `image_normal` already holds.
 */
const TWO_IMAGE_LAYOUTS: ReadonlySet<string> = new Set([
  'transform',
  'modal_dfc',
  'double_faced_token',
  'reversible_card',
  'art_series',
]);

export interface CardFilter {
  /** Free text, run through FTS5 over name, type line, oracle text and keywords. */
  readonly text?: string;
  /** Colour identity, matched as `colorMatch` says. `C` stands for "no colour identity". */
  readonly colors?: readonly CardColor[];
  /**
   * `any` (the default, the catalogue's): a card matches when it shares *any*
   * selected colour. `subset`, the deck builder's: every colour of its identity
   * is selected, so it fits a deck of those colours; colourless cards fit only
   * when `C` is selected too.
   */
  readonly colorMatch?: 'any' | 'subset';
  readonly manaValueMin?: number;
  readonly manaValueMax?: number;
  /** Matched against the whole type line, so a card matches on any of its faces. */
  readonly types?: readonly string[];
  /** Any of these subtypes (`Elf`, `Aura`…), case-insensitively. */
  readonly subtypes?: readonly string[];
  /** Any of these keywords (`Flying`, `Ward`…), case-insensitively. */
  readonly keywords?: readonly string[];
  readonly rarities?: readonly string[];
  /** Only cards at least one printing of which is in the collection. */
  readonly ownedOnly?: boolean;
  /** Only cards that are Standard-legal right now. */
  readonly standardOnly?: boolean;
  /** Leave out Universes Beyond cards, which the benchmark does not play. */
  readonly excludeUb?: boolean;
  /**
   * Restrict to these oracle ids. The catalogue passes the cards the engine can
   * actually simulate (`data/cards/support.json`); nothing here knows that.
   */
  readonly oracleIds?: readonly string[];
  /** Cards carrying these `card_tags` tags, from any source. */
  readonly tags?: readonly string[];
  /** `any` (the default): one of `tags` is enough. `all`: every one of them. */
  readonly tagMatch?: 'any' | 'all';
}

export interface ListCardsOptions {
  readonly filter?: CardFilter;
  /** Defaults to `relevance` when the filter carries text, `name` otherwise. */
  readonly sort?: CardSortKey;
  readonly direction?: SortDirection;
  /** 1-based. Out-of-range pages come back empty rather than throwing. */
  readonly page?: number;
  readonly pageSize?: number;
}

/** One card as the grid shows it. */
export interface CardSummary {
  readonly oracleId: string;
  readonly name: string;
  readonly manaCost: string;
  readonly manaValue: number;
  readonly typeLine: string;
  readonly oracleText: string;
  readonly colorIdentity: readonly string[];
  readonly rarityBest: string;
  readonly legalStandard: boolean;
  readonly layout: string;
  readonly imageNormal: string | null;
  readonly scryfallId: string;
  /** Copies held across every printing of the card. 0 when none are owned. */
  readonly owned: number;
}

export interface CardListPage {
  readonly cards: readonly CardSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly pageCount: number;
}

/** One face of a card. Single-faced cards have exactly one. */
export interface CardFace {
  readonly name: string;
  readonly manaCost: string;
  readonly typeLine: string;
  readonly oracleText: string;
  /** `null` when Scryfall has no image for the card at all. */
  readonly image: string | null;
}

/** One Arena printing, as the detail drawer credits it. */
export interface CardPrinting {
  readonly grpId: number;
  readonly setCode: string;
  readonly collectorNumber: string;
  readonly rarity: string;
  readonly isPrimary: boolean;
  readonly artist: string;
  readonly owned: number;
}

export interface CardDetail extends CardSummary {
  readonly power: string | null;
  readonly toughness: string | null;
  readonly loyalty: string | null;
  readonly keywords: readonly string[];
  readonly releasedAt: string | null;
  readonly faces: readonly CardFace[];
  readonly printings: readonly CardPrinting[];
}

export interface FacetCount<T extends string = string> {
  readonly value: T;
  readonly cards: number;
}

/** What the pool holds, per filter dimension, for building the filter panel. */
export interface FacetCounts {
  readonly total: number;
  readonly standard: number;
  readonly owned: number;
  readonly manaValueMax: number;
  readonly colors: readonly FacetCount<CardColor>[];
  readonly rarities: readonly FacetCount<CardRarity>[];
  readonly types: readonly FacetCount<CardType>[];
  /**
   * The roles `cards tag` gave the pool (`removal-creature`, `ramp`…), most
   * common first; empty until it has run. A prefixed tag (`speed:instant`,
   * `archetype:aggro`) says how a card plays rather than what job it does, and
   * is left out.
   */
  readonly roles: readonly FacetCount[];
}

/** A value bound to one `?` of a filter's SQL. */
export type Param = string | number;

/** One `COUNT(*) AS n` query, which is most of what a facet is. */
function count(db: DatabaseSync, sql: string, ...params: readonly Param[]): number {
  return num(db.prepare(sql).get(...params) ?? {}, 'n');
}

/**
 * Turn what someone typed into an FTS5 query.
 *
 * FTS5's syntax is a language of its own — `NOT`, `*`, `"`, `:` and `(` all mean
 * something — and a search box full of card names hits every one of them
 * (`Pia's Revolution`, `Nicol Bolas, God-Pharaoh`). So nothing typed is treated
 * as syntax: each run of word characters becomes one quoted term, and the last
 * one gets a `*` so the grid narrows while you are still typing.
 */
export function toFtsQuery(text: string): string {
  const terms = ftsWords(text);
  if (terms.length === 0) return '';
  return terms.map((term, index) => `"${term}"${index === terms.length - 1 ? '*' : ''}`).join(' ');
}

/** The words of a search, lowercased, as FTS5's `unicode61` tokenizer splits them. */
export function ftsWords(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Copies owned per oracle card, as a joinable subquery.
 *
 * The collection is keyed by printing, but a deck is not: four Shocks are four
 * Shocks whether they came from M19 or Foundations, so every printing's count
 * adds up into the one number the catalogue shows.
 */
const OWNED_BY_CARD = 'LEFT JOIN owned_by_oracle o ON o.oracle_id = c.oracle_id';

const SUMMARY_COLUMNS = `
  c.oracle_id, c.name, c.mana_cost, c.mana_value, c.type_line, c.oracle_text,
  c.color_identity, c.rarity_best, c.legal_standard, c.layout, c.image_normal,
  c.scryfall_id, COALESCE(o.owned_total, 0) AS owned`;

/** `?, ?, ?` for a list of bound values. */
/** `?, ?, ?` for `count` bound values. */
export function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ');
}

interface Conditions {
  readonly clauses: readonly string[];
  readonly params: readonly Param[];
}

/**
 * The WHERE clauses one filter turns into, with the values they bind, in order.
 * Clause and parameter are pushed together — the two lists agreeing is the whole
 * contract, and splitting a clause from its value across two functions is how
 * that quietly stops being true.
 *
 * Every clause reads `cards` as `c` and nothing else, except the `match` one,
 * which needs `cards_fts` joined — so the catalogue, `cards search` and the deck
 * builder put the same filter on whatever query they wrap around it.
 */
export function filterConditions(filter: CardFilter, match = ''): Conditions {
  const clauses: string[] = [];
  const params: Param[] = [];

  if (match !== '') {
    clauses.push('cards_fts MATCH ?');
    params.push(match);
  }

  const colors = filter.colors ?? [];
  const named = colors.filter((color) => color !== 'C');
  if (colors.length > 0 && filter.colorMatch === 'subset') {
    clauses.push(
      `NOT EXISTS (SELECT 1 FROM json_each(c.color_identity)
                   WHERE json_each.value NOT IN (${placeholders(named.length)}))`,
    );
    params.push(...named);
    if (!colors.includes('C')) clauses.push('json_array_length(c.color_identity) > 0');
  } else if (colors.length > 0) {
    const alternatives: string[] = [];
    if (named.length > 0) {
      alternatives.push(
        `EXISTS (SELECT 1 FROM json_each(c.color_identity)
                 WHERE json_each.value IN (${placeholders(named.length)}))`,
      );
      params.push(...named);
    }
    if (colors.includes('C')) alternatives.push('json_array_length(c.color_identity) = 0');
    clauses.push(`(${alternatives.join(' OR ')})`);
  }

  if (filter.manaValueMin !== undefined) {
    clauses.push('c.mana_value >= ?');
    params.push(filter.manaValueMin);
  }
  if (filter.manaValueMax !== undefined) {
    clauses.push('c.mana_value <= ?');
    params.push(filter.manaValueMax);
  }

  const types = filter.types ?? [];
  if (types.length > 0) {
    clauses.push(`(${types.map(() => 'c.type_line LIKE ?').join(' OR ')})`);
    params.push(...types.map((type) => `%${type}%`));
  }

  for (const [column, wanted] of [
    ['subtypes', filter.subtypes ?? []],
    ['keywords', filter.keywords ?? []],
  ] as const) {
    if (wanted.length === 0) continue;
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(c.${column})
               WHERE lower(json_each.value) IN (${placeholders(wanted.length)}))`,
    );
    params.push(...wanted.map((value) => value.toLowerCase()));
  }

  const rarities = filter.rarities ?? [];
  if (rarities.length > 0) {
    clauses.push(`c.rarity_best IN (${placeholders(rarities.length)})`);
    params.push(...rarities);
  }

  if (filter.ownedOnly === true) {
    clauses.push('c.oracle_id IN (SELECT oracle_id FROM owned_by_oracle WHERE owned_total > 0)');
  }
  if (filter.standardOnly === true) clauses.push('c.legal_standard = 1');
  if (filter.excludeUb === true) clauses.push('c.is_ub = 0');

  const tags = filter.tags ?? [];
  if (tags.length > 0) {
    const all = filter.tagMatch === 'all';
    clauses.push(
      `c.oracle_id IN (SELECT oracle_id FROM card_tags WHERE tag IN (${placeholders(tags.length)})` +
        (all ? ' GROUP BY oracle_id HAVING COUNT(DISTINCT tag) = ?)' : ')'),
    );
    params.push(...tags);
    if (all) params.push(new Set(tags).size);
  }

  const oracleIds = filter.oracleIds;
  if (oracleIds !== undefined) {
    if (oracleIds.length === 0) clauses.push('0');
    else {
      clauses.push(`c.oracle_id IN (${placeholders(oracleIds.length)})`);
      params.push(...oracleIds);
    }
  }

  return { clauses, params };
}

/**
 * Rank the rarities in the order a collection thinks about them — a mythic is
 * dearer than a rare — rather than alphabetically, which puts uncommon last.
 */
const RARITY_RANK = `CASE c.rarity_best ${CARD_RARITIES.map(
  (rarity, index) => `WHEN '${rarity}' THEN ${String(index)}`,
).join(' ')} ELSE ${String(CARD_RARITIES.length)} END`;

/**
 * BM25 weights name above type line above oracle text: someone typing "counter"
 * usually wants Counterspell before the forty cards that put counters on things.
 * FTS5 returns bm25 as a negative number, best first, so plain `ASC` is right.
 */
export const RELEVANCE = 'bm25(cards_fts, 10.0, 2.0, 1.0, 1.0)';

function orderBy(sort: CardSortKey, direction: SortDirection): string {
  const dir = direction.toUpperCase();
  const byName = 'c.name COLLATE NOCASE ASC';
  switch (sort) {
    case 'relevance':
      return `${RELEVANCE} ${dir}, ${byName}`;
    case 'mana-value':
      return `c.mana_value ${dir}, ${byName}`;
    case 'rarity':
      return `${RARITY_RANK} ${dir}, ${byName}`;
    case 'owned':
      return `COALESCE(o.owned_total, 0) ${dir}, ${byName}`;
    case 'name':
      return `c.name COLLATE NOCASE ${dir}`;
  }
}

function toSummary(row: Row): CardSummary {
  return {
    oracleId: str(row, 'oracle_id'),
    name: str(row, 'name'),
    manaCost: str(row, 'mana_cost'),
    manaValue: num(row, 'mana_value'),
    typeLine: str(row, 'type_line'),
    oracleText: str(row, 'oracle_text'),
    colorIdentity: strings(row, 'color_identity'),
    rarityBest: str(row, 'rarity_best'),
    legalStandard: num(row, 'legal_standard') === 1,
    layout: str(row, 'layout'),
    imageNormal: nullableStr(row, 'image_normal'),
    scryfallId: str(row, 'scryfall_id'),
    owned: num(row, 'owned'),
  };
}

export const DEFAULT_PAGE_SIZE = 60;

/** One page of the pool, plus the total the filter matched. */
export function listCards(db: DatabaseSync, options: ListCardsOptions = {}): CardListPage {
  const filter = options.filter ?? {};
  const match = toFtsQuery(filter.text ?? '');
  const searching = match !== '';

  const sort = effectiveSort(options.sort ?? defaultSort(match), match);
  const direction = options.direction ?? defaultDirection(sort);

  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? DEFAULT_PAGE_SIZE));
  const requestedPage = Math.max(1, Math.trunc(options.page ?? 1));

  const { clauses, params: bound } = filterConditions(filter, match);
  const from = `FROM cards c ${searching ? 'JOIN cards_fts ON cards_fts.rowid = c.rowid' : ''} ${OWNED_BY_CARD}`;
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const total = num(db.prepare(`SELECT COUNT(*) AS n ${from} ${where}`).get(...bound) ?? {}, 'n');
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pageCount);

  const rows = db
    .prepare(
      `SELECT ${SUMMARY_COLUMNS} ${from} ${where}
       ORDER BY ${orderBy(sort, direction)}
       LIMIT ? OFFSET ?`,
    )
    .all(...bound, pageSize, (page - 1) * pageSize);

  return { cards: rows.map(toSummary), total, page, pageSize, pageCount };
}

/**
 * Cards whose name has words starting with the typed ones, for resolving a name
 * typed from memory: Standard-legal first, Universes Beyond last, then the
 * shortest name, which has the least left untyped. Oracle ids, best first.
 */
export function cardsByNamePrefix(db: DatabaseSync, text: string, limit: number): string[] {
  const match = toFtsQuery(text);
  if (match === '') return [];
  return db
    .prepare(
      `SELECT c.oracle_id FROM cards_fts JOIN cards c ON c.rowid = cards_fts.rowid
       WHERE cards_fts MATCH ?
       ORDER BY c.legal_standard DESC, c.is_ub, length(c.name), c.name
       LIMIT ?`,
    )
    .all(`name : (${match})`, limit)
    .map((row) => str(row, 'oracle_id'));
}

/**
 * The `card_tags` tags of the given cards, from every source, keyed by oracle
 * id; a card with none is left out. Each card's tags come sorted, so a caller
 * that counts them reads the same order on every run.
 */
export function cardTags(db: DatabaseSync, oracleIds: readonly string[]): Map<string, string[]> {
  const tags = new Map<string, string[]>();
  if (oracleIds.length === 0) return tags;
  const rows = db
    .prepare(
      `SELECT DISTINCT oracle_id, tag FROM card_tags
       WHERE oracle_id IN (${placeholders(oracleIds.length)}) ORDER BY oracle_id, tag`,
    )
    .all(...oracleIds);
  for (const row of rows) {
    const oracleId = str(row, 'oracle_id');
    const list = tags.get(oracleId) ?? [];
    list.push(str(row, 'tag'));
    tags.set(oracleId, list);
  }
  return tags;
}

/** Whether any card in the pool carries a tag, i.e. whether `cards tag` has run. */
export function hasCardTags(db: DatabaseSync): boolean {
  return db.prepare('SELECT 1 FROM card_tags LIMIT 1').get() !== undefined;
}

/**
 * The summaries of the given cards, keyed by oracle id, for a caller that has
 * already decided which cards and in what order — search ranks ids first and
 * reads the rows only for the ones it returns. Unknown ids are left out.
 */
export function cardSummaries(
  db: DatabaseSync,
  oracleIds: readonly string[],
): Map<string, CardSummary> {
  if (oracleIds.length === 0) return new Map();
  return new Map(
    db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM cards c ${OWNED_BY_CARD}
         WHERE c.oracle_id IN (${placeholders(oracleIds.length)})`,
      )
      .all(...oracleIds)
      .map((row) => {
        const summary = toSummary(row);
        return [summary.oracleId, summary] as const;
      }),
  );
}

/**
 * Split a card into its faces.
 *
 * The pool stores one row per oracle card with its faces already joined — ` // `
 * between names, type lines and mana costs, `\n//\n` between oracle texts — so
 * the drawer splits them back apart rather than the schema carrying a second
 * table that only the drawer would read. The back image is the one thing the
 * join drops, and Scryfall serves it by card id.
 */
export function cardFaces(card: CardSummary): CardFace[] {
  const twoImages = TWO_IMAGE_LAYOUTS.has(card.layout);
  return splitJoinedFaces(card.name, card.manaCost, card.typeLine, card.oracleText).map(
    (face, index) => ({
      ...face,
      image: index === 0 || !twoImages ? card.imageNormal : faceImage(card.scryfallId, 'back'),
    }),
  );
}

/**
 * Scryfall's image endpoint, which is how you ask for a face the card object's
 * top-level `image_uris` does not carry. It redirects to the same CDN the front
 * image comes from, so it is still a hotlink and not a copy.
 */
function faceImage(scryfallId: string, face: 'front' | 'back'): string | null {
  if (scryfallId === '') return null;
  return `https://api.scryfall.com/cards/${scryfallId}?format=image&version=normal&face=${face}`;
}

/** One card with everything the detail drawer shows, or `null` if unknown. */
export function getCard(db: DatabaseSync, oracleId: string): CardDetail | null {
  const row = db
    .prepare(
      `SELECT ${SUMMARY_COLUMNS}, c.power, c.toughness, c.loyalty, c.keywords, c.released_at
       FROM cards c ${OWNED_BY_CARD} WHERE c.oracle_id = ?`,
    )
    .get(oracleId);
  if (row === undefined) return null;

  const summary = toSummary(row);
  const printings = db
    .prepare(
      `SELECT p.grp_id, p.set_code, p.collector_number, p.rarity, p.is_primary, p.artist,
              COALESCE(w.count, 0) AS owned
       FROM printings p LEFT JOIN owned w ON w.grp_id = p.grp_id
       WHERE p.oracle_id = ?
       ORDER BY p.is_primary DESC, p.set_code, p.collector_number`,
    )
    .all(oracleId)
    .map((printing) => ({
      grpId: num(printing, 'grp_id'),
      setCode: str(printing, 'set_code'),
      collectorNumber: str(printing, 'collector_number'),
      rarity: str(printing, 'rarity'),
      isPrimary: num(printing, 'is_primary') === 1,
      artist: str(printing, 'artist'),
      owned: num(printing, 'owned'),
    }));

  return {
    ...summary,
    power: nullableStr(row, 'power'),
    toughness: nullableStr(row, 'toughness'),
    loyalty: nullableStr(row, 'loyalty'),
    keywords: strings(row, 'keywords'),
    releasedAt: nullableStr(row, 'released_at'),
    faces: cardFaces(summary),
    printings,
  };
}

/**
 * Oracle cards you hold at least one printing of — the definition of "owned",
 * in one place, because `cards stats` and the catalogue's filter both count it
 * and a collection is keyed by printing while a deck is not.
 */
export function countOwnedCards(db: DatabaseSync): number {
  return count(
    db,
    `SELECT COUNT(DISTINCT p.oracle_id) AS n
     FROM printings p JOIN owned w ON w.grp_id = p.grp_id AND w.count > 0`,
  );
}

/**
 * How many cards each filter option would match, counted over the whole pool.
 *
 * Deliberately not narrowed by the current filter: these numbers label the
 * controls, and a count that moved every time you clicked one would stop being
 * something you could learn the pool from.
 */
export function facetCounts(db: DatabaseSync): FacetCounts {
  // One pass per dimension rather than one per option: the grouped forms give
  // the same numbers as nine `LIKE` counts would, and read as the question being
  // asked — "how many of each", not "how many of this, nine times".
  const byColor = new Map(
    db
      .prepare(
        `SELECT json_each.value AS color, COUNT(*) AS n
         FROM cards c, json_each(c.color_identity)
         GROUP BY json_each.value`,
      )
      .all()
      .map((row) => [str(row, 'color'), num(row, 'n')] as const),
  );
  byColor.set(
    'C',
    count(db, 'SELECT COUNT(*) AS n FROM cards WHERE json_array_length(color_identity) = 0'),
  );

  const byRarity = new Map(
    db
      .prepare('SELECT rarity_best, COUNT(*) AS n FROM cards GROUP BY rarity_best')
      .all()
      .map((row) => [str(row, 'rarity_best'), num(row, 'n')] as const),
  );

  // A type line is one string covering every face, so a card counts once per
  // type it mentions and `SUM` over the whole table answers all nine at once.
  const typeSums =
    db
      .prepare(
        `SELECT ${CARD_TYPES.map((type) => `SUM(type_line LIKE '%${type}%') AS "${type}"`).join(
          ', ',
        )} FROM cards`,
      )
      .get() ?? {};

  const totals =
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(legal_standard), 0) AS standard,
                COALESCE(MAX(mana_value), 0) AS mana_value_max
         FROM cards`,
      )
      .get() ?? {};

  return {
    total: num(totals, 'total'),
    standard: num(totals, 'standard'),
    owned: countOwnedCards(db),
    manaValueMax: num(totals, 'mana_value_max'),
    colors: CARD_COLORS.map((color) => ({ value: color, cards: byColor.get(color) ?? 0 })),
    rarities: CARD_RARITIES.map((rarity) => ({ value: rarity, cards: byRarity.get(rarity) ?? 0 })),
    types: CARD_TYPES.map((type) => ({ value: type, cards: num(typeSums, type) })),
    roles: db
      .prepare(
        `SELECT tag, COUNT(DISTINCT oracle_id) AS n FROM card_tags
         WHERE instr(tag, ':') = 0 GROUP BY tag ORDER BY n DESC, tag`,
      )
      .all()
      .map((row) => ({ value: str(row, 'tag'), cards: num(row, 'n') })),
  };
}

/** One Arena printing, as a decklist names it: `(SET) 123`. */
export interface FactsPrinting {
  readonly set: string;
  readonly collectorNumber: string;
}

/**
 * What a deck needs to know about a card: enough to resolve a decklist line,
 * judge it against the format and count it in a curve.
 */
export interface CardFacts extends Pick<
  CardSummary,
  'oracleId' | 'name' | 'manaCost' | 'manaValue' | 'typeLine' | 'oracleText' | 'legalStandard'
> {
  readonly isUb: boolean;
  /** Primary printing first, then by set and number. */
  readonly printings: readonly FactsPrinting[];
}

/**
 * Every card in the pool with the facts a deck is validated against.
 *
 * The whole pool in two queries rather than a lookup per decklist line: a deck
 * builder resolves sixty names, validates them, then does it again on the next
 * edit, and 3 500 small rows held in memory make every one of those a map hit.
 */
export function listCardFacts(db: DatabaseSync): CardFacts[] {
  const printings = new Map<string, FactsPrinting[]>();
  const printingRows = db
    .prepare(
      `SELECT oracle_id, set_code, collector_number FROM printings
       ORDER BY is_primary DESC, set_code, collector_number`,
    )
    .all();
  for (const row of printingRows) {
    const oracleId = str(row, 'oracle_id');
    const list = printings.get(oracleId) ?? [];
    list.push({ set: str(row, 'set_code'), collectorNumber: str(row, 'collector_number') });
    printings.set(oracleId, list);
  }

  return db
    .prepare(
      `SELECT oracle_id, name, mana_cost, mana_value, type_line, oracle_text,
              legal_standard, is_ub
       FROM cards ORDER BY name COLLATE NOCASE`,
    )
    .all()
    .map((row) => ({
      oracleId: str(row, 'oracle_id'),
      name: str(row, 'name'),
      manaCost: str(row, 'mana_cost'),
      manaValue: num(row, 'mana_value'),
      typeLine: str(row, 'type_line'),
      oracleText: str(row, 'oracle_text'),
      legalStandard: num(row, 'legal_standard') === 1,
      isUb: num(row, 'is_ub') === 1,
      printings: printings.get(str(row, 'oracle_id')) ?? [],
    }));
}
