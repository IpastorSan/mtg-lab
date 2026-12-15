/**
 * The structured half of a search: which cards a deck could use at all.
 *
 * This is the deck builder's vocabulary for the catalogue's filter — colours as
 * a deck's colours (a card fits when its identity is inside them), and the
 * Standard benchmark's defaults switched on — translated into the pool's own
 * `CardFilter`, so the SQL is written once, in `pool/queries.ts`, and every value
 * reaches SQLite as a bound parameter.
 */

import type { SupportIndex } from '../compile/cache.js';
import {
  filterConditions,
  type CardFilter as PoolCardFilter,
  type CardColor,
  type CardRarity,
  type Param,
} from '../pool/queries.js';

/** A colour a deck can be built in. Colourless is `CardFilter.colorless`. */
export type Color = Exclude<CardColor, 'C'>;

export interface CardFilter {
  /** The deck's colours: a card matches when its colour identity is a subset of them. */
  readonly colors?: readonly Color[];
  /** Whether cards with no colour identity fit a `colors` filter. Defaults to true. */
  readonly colorless?: boolean;
  readonly minManaValue?: number;
  readonly maxManaValue?: number;
  /** Any of these card types, on any face (`Creature`, `Instant`…). */
  readonly types?: readonly string[];
  /** Any of these subtypes, case-insensitively. */
  readonly subtypes?: readonly string[];
  /** Any of these keywords, case-insensitively. */
  readonly keywords?: readonly string[];
  /** Any of these wildcard rarities. */
  readonly rarity?: readonly CardRarity[];
  /** Only cards with at least one copy in the collection. */
  readonly ownedOnly?: boolean;
  /** Only Standard-legal cards. Defaults to true. */
  readonly legalStandard?: boolean;
  /** Leave out Universes Beyond. Defaults to true. */
  readonly excludeUb?: boolean;
  /** Only cards `support.json` marks `supported`. Needs a `SupportIndex`. */
  readonly supported?: boolean;
  /** Cards tagged with these roles (`removal-creature`…), by `cards tag`. */
  readonly roles?: readonly string[];
  /** `any` (the default): one of `roles` is enough. `all`: every one of them. */
  readonly rolesMatch?: 'any' | 'all';
}

export interface FilterContext {
  /** `data/cards/support.json`, read by the caller; required by `supported`. */
  readonly support?: SupportIndex;
}

/** A WHERE fragment over `cards c` and the values its `?`s bind, in order. */
export interface FilterSql {
  /** `1` when nothing is filtered, so it can always follow a `WHERE`. */
  readonly where: string;
  readonly params: readonly Param[];
}

/** The pool filter a search filter means. */
export function toPoolFilter(filter: CardFilter, context: FilterContext = {}): PoolCardFilter {
  const colors = filter.colors ?? [];
  return {
    ...(colors.length > 0
      ? {
          colors: filter.colorless === false ? colors : [...colors, 'C'],
          colorMatch: 'subset',
        }
      : {}),
    ...(filter.minManaValue === undefined ? {} : { manaValueMin: filter.minManaValue }),
    ...(filter.maxManaValue === undefined ? {} : { manaValueMax: filter.maxManaValue }),
    ...(filter.types === undefined ? {} : { types: filter.types }),
    ...(filter.subtypes === undefined ? {} : { subtypes: filter.subtypes }),
    ...(filter.keywords === undefined ? {} : { keywords: filter.keywords }),
    ...(filter.rarity === undefined ? {} : { rarities: filter.rarity }),
    ...(filter.roles === undefined ? {} : { tags: filter.roles }),
    ...(filter.rolesMatch === undefined ? {} : { tagMatch: filter.rolesMatch }),
    ownedOnly: filter.ownedOnly ?? false,
    standardOnly: filter.legalStandard ?? true,
    excludeUb: filter.excludeUb ?? true,
    ...(filter.supported === true ? { oracleIds: supportedIds(context) } : {}),
  };
}

/** The filter as SQL to put after `WHERE`, reading `cards` as `c`. */
export function filterSql(filter: CardFilter, context: FilterContext = {}): FilterSql {
  return poolFilterSql(toPoolFilter(filter, context));
}

/** The same, from the pool's own filter. */
export function poolFilterSql(filter: PoolCardFilter): FilterSql {
  const { clauses, params } = filterConditions(filter);
  return { where: clauses.length > 0 ? clauses.join(' AND ') : '1', params };
}

function supportedIds({ support }: FilterContext): string[] {
  if (support === undefined) {
    throw new Error('the supported filter needs the support index (data/cards/support.json)');
  }
  return Object.entries(support)
    .filter(([, entry]) => entry.status === 'supported')
    .map(([oracleId]) => oracleId);
}
