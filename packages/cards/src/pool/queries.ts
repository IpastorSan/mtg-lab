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

/** Colours a card can be filtered by. `C` means "no colour identity at all". */
export const CARD_COLORS = ['W', 'U', 'B', 'R', 'G', 'C'] as const;
export type CardColor = (typeof CARD_COLORS)[number];

/**
 * Wildcard rarities, cheapest first. This is `rarity_best` — the cheapest rarity
 * the card was ever printed at on Arena — because that is the wildcard you would
 * actually spend, not the rarity of any one printing.
 */
export const CARD_RARITIES = ['basic', 'common', 'uncommon', 'rare', 'mythic'] as const;
export type CardRarity = (typeof CARD_RARITIES)[number];

/** The card types the type filter offers, in the order it lists them. */
export const CARD_TYPES = [
  'Creature',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Land',
  'Planeswalker',
  'Battle',
  'Kindred',
] as const;
export type CardType = (typeof CARD_TYPES)[number];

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

/** Which half of a face-split string belongs to which face. */
const FACE_SEPARATOR = ' // ';
/** `joinPool` writes oracle text with this between faces, not ` // `. */
const FACE_TEXT_SEPARATOR = '\n//\n';

export interface CardFilter {
  /** Free text, run through FTS5 over name, type line, oracle text and keywords. */
  readonly text?: string;
  /** Colour identity. A card matches when it shares *any* selected colour. */
  readonly colors?: readonly CardColor[];
  readonly manaValueMin?: number;
  readonly manaValueMax?: number;
  /** Matched against the whole type line, so a card matches on any of its faces. */
  readonly types?: readonly string[];
  readonly rarities?: readonly string[];
  /** Only cards at least one printing of which is in the collection. */
  readonly ownedOnly?: boolean;
  /** Only cards that are Standard-legal right now. */
  readonly standardOnly?: boolean;
  /**
   * Restrict to these oracle ids. The catalogue passes the cards the engine can
   * actually simulate (`data/cards/support.json`); nothing here knows that.
   */
  readonly oracleIds?: readonly string[];
}

export type CardSortKey = 'relevance' | 'name' | 'mana-value' | 'rarity' | 'owned';
export type SortDirection = 'asc' | 'desc';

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
}

type Row = Record<string, unknown>;
type Param = string | number;

function str(row: Row, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function nullableStr(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(row: Row, key: string): number {
  const value = row[key];
  return typeof value === 'number' ? value : Number(value ?? 0);
}

function strings(row: Row, key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(str(row, key) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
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
  const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (terms.length === 0) return '';
  return terms.map((term, index) => `"${term}"${index === terms.length - 1 ? '*' : ''}`).join(' ');
}

/**
 * Copies owned per oracle card, as a joinable subquery.
 *
 * The collection is keyed by printing, but a deck is not: four Shocks are four
 * Shocks whether they came from M19 or Foundations, so every printing's count
 * adds up into the one number the catalogue shows.
 */
const OWNED_BY_CARD = `
  LEFT JOIN (
    SELECT p.oracle_id AS oracle_id, SUM(w.count) AS copies
    FROM printings p JOIN owned w ON w.grp_id = p.grp_id
    GROUP BY p.oracle_id
  ) o ON o.oracle_id = c.oracle_id`;

const SUMMARY_COLUMNS = `
  c.oracle_id, c.name, c.mana_cost, c.mana_value, c.type_line, c.oracle_text,
  c.color_identity, c.rarity_best, c.legal_standard, c.layout, c.image_normal,
  c.scryfall_id, COALESCE(o.copies, 0) AS owned`;

/** `?, ?, ?` for a list of bound values. */
function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ');
}

interface Conditions {
  readonly clauses: readonly string[];
  readonly params: readonly Param[];
}

function conditions(filter: CardFilter, searching: boolean): Conditions {
  const clauses: string[] = [];
  const params: Param[] = [];

  // First, so its parameter binds ahead of every other one.
  if (searching) clauses.push('cards_fts MATCH ?');

  const colors = filter.colors ?? [];
  if (colors.length > 0) {
    const named = colors.filter((color) => color !== 'C');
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

  const rarities = filter.rarities ?? [];
  if (rarities.length > 0) {
    clauses.push(`c.rarity_best IN (${placeholders(rarities.length)})`);
    params.push(...rarities);
  }

  if (filter.ownedOnly === true) clauses.push('COALESCE(o.copies, 0) > 0');
  if (filter.standardOnly === true) clauses.push('c.legal_standard = 1');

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
const RELEVANCE = 'bm25(cards_fts, 10.0, 2.0, 1.0, 1.0)';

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
      return `COALESCE(o.copies, 0) ${dir}, ${byName}`;
    case 'name':
      return `c.name COLLATE NOCASE ${dir}`;
  }
}

/** `owned` reads best largest-first; everything else reads smallest-first. */
function defaultDirection(sort: CardSortKey): SortDirection {
  return sort === 'owned' ? 'desc' : 'asc';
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

  const sort = options.sort ?? (searching ? 'relevance' : 'name');
  // Relevance without a search term would order by a rank column that does not
  // exist; fall back rather than fail the request.
  const effectiveSort = sort === 'relevance' && !searching ? 'name' : sort;
  const direction = options.direction ?? defaultDirection(effectiveSort);

  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? DEFAULT_PAGE_SIZE));
  const requestedPage = Math.max(1, Math.trunc(options.page ?? 1));

  const { clauses, params } = conditions(filter, searching);
  const bound: Param[] = searching ? [match, ...params] : [...params];
  const from = `FROM cards c ${searching ? 'JOIN cards_fts ON cards_fts.rowid = c.rowid' : ''} ${OWNED_BY_CARD}`;
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const total = num(db.prepare(`SELECT COUNT(*) AS n ${from} ${where}`).get(...bound) ?? {}, 'n');
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pageCount);

  const rows = db
    .prepare(
      `SELECT ${SUMMARY_COLUMNS} ${from} ${where}
       ORDER BY ${orderBy(effectiveSort, direction)}
       LIMIT ? OFFSET ?`,
    )
    .all(...bound, pageSize, (page - 1) * pageSize);

  return { cards: rows.map(toSummary), total, page, pageSize, pageCount };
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
  const names = card.name.split(FACE_SEPARATOR);
  if (names.length < 2) {
    return [
      {
        name: card.name,
        manaCost: card.manaCost,
        typeLine: card.typeLine,
        oracleText: card.oracleText,
        image: card.imageNormal,
      },
    ];
  }

  const manaCosts = card.manaCost.split(FACE_SEPARATOR);
  const typeLines = card.typeLine.split(FACE_SEPARATOR);
  const texts = card.oracleText.split(FACE_TEXT_SEPARATOR);
  const twoImages = TWO_IMAGE_LAYOUTS.has(card.layout);

  return names.map((name, index) => ({
    name: name.trim(),
    manaCost: (manaCosts[index] ?? '').trim(),
    typeLine: (typeLines[index] ?? '').trim(),
    oracleText: (texts[index] ?? '').trim(),
    image: index === 0 || !twoImages ? card.imageNormal : faceImage(card.scryfallId, 'back'),
  }));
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
 * How many cards each filter option would match, counted over the whole pool.
 *
 * Deliberately not narrowed by the current filter: these numbers label the
 * controls, and a count that moved every time you clicked one would stop being
 * something you could learn the pool from.
 */
export function facetCounts(db: DatabaseSync): FacetCounts {
  const colors = CARD_COLORS.map((color) => ({
    value: color,
    cards: num(
      db
        .prepare(
          color === 'C'
            ? 'SELECT COUNT(*) AS n FROM cards c WHERE json_array_length(c.color_identity) = 0'
            : `SELECT COUNT(*) AS n FROM cards c
               WHERE EXISTS (SELECT 1 FROM json_each(c.color_identity) WHERE json_each.value = ?)`,
        )
        .get(...(color === 'C' ? [] : [color])) ?? {},
      'n',
    ),
  }));

  const byRarity = new Map(
    db
      .prepare('SELECT rarity_best, COUNT(*) AS n FROM cards GROUP BY rarity_best')
      .all()
      .map((row) => [str(row, 'rarity_best'), num(row, 'n')] as const),
  );

  const types = CARD_TYPES.map((type) => ({
    value: type,
    cards: num(
      db.prepare('SELECT COUNT(*) AS n FROM cards WHERE type_line LIKE ?').get(`%${type}%`) ?? {},
      'n',
    ),
  }));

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
    owned: num(
      db
        .prepare(
          `SELECT COUNT(DISTINCT p.oracle_id) AS n
           FROM printings p JOIN owned w ON w.grp_id = p.grp_id AND w.count > 0`,
        )
        .get() ?? {},
      'n',
    ),
    manaValueMax: num(totals, 'mana_value_max'),
    colors,
    rarities: CARD_RARITIES.map((rarity) => ({ value: rarity, cards: byRarity.get(rarity) ?? 0 })),
    types,
  };
}
