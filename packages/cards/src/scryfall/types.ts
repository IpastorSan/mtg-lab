/**
 * The slice of Scryfall's card JSON the card pipeline stores, plus the
 * Universes Beyond test the Standard benchmark is defined by.
 *
 * Scryfall returns far more than this; every field here is one we either write
 * into `data/cards.sqlite` or branch on while building it. Optional fields are
 * the ones Scryfall genuinely omits (a double-faced card has no top-level
 * `mana_cost`, a card with no arena printing has no `arena_id`, and so on).
 */

export interface ScryfallImageUris {
  readonly small?: string;
  readonly normal?: string;
  readonly large?: string;
  readonly png?: string;
  readonly art_crop?: string;
  readonly border_crop?: string;
}

/** One face of a split, transform, modal or adventure card. */
export interface ScryfallCardFace {
  readonly name: string;
  readonly mana_cost?: string;
  readonly type_line?: string;
  readonly oracle_text?: string;
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly image_uris?: ScryfallImageUris;
}

export interface ScryfallCard {
  readonly id: string;
  readonly oracle_id?: string;
  readonly name: string;
  /** MTGA's `grp_id` — the join key against the local Arena card database. */
  readonly arena_id?: number;
  readonly set: string;
  readonly set_type: string;
  readonly collector_number: string;
  readonly rarity: string;
  readonly layout: string;
  readonly mana_cost?: string;
  readonly cmc: number;
  readonly type_line?: string;
  readonly oracle_text?: string;
  readonly colors?: readonly string[];
  readonly color_identity: readonly string[];
  readonly keywords: readonly string[];
  readonly power?: string;
  readonly toughness?: string;
  readonly loyalty?: string;
  readonly produced_mana?: readonly string[];
  readonly legalities: Readonly<Record<string, string>>;
  readonly image_uris?: ScryfallImageUris;
  readonly card_faces?: readonly ScryfallCardFace[];
  /** `paper`, `arena`, `mtgo` — which clients this printing exists in. */
  readonly games: readonly string[];
  readonly digital: boolean;
  readonly promo: boolean;
  readonly released_at: string;
}

/** A page of `/cards/search`: `data` plus the cursor to the next page. */
export interface ScryfallList {
  readonly object: string;
  readonly total_cards?: number;
  readonly has_more?: boolean;
  readonly next_page?: string;
  readonly data: readonly ScryfallCard[];
}

/**
 * Universes Beyond sets, excluded from the Standard benchmark. `-is:ub` already
 * keeps them out of the pool query; this is the belt-and-braces check on data
 * joined from the Arena database, which has no such filter.
 */
export const UB_SETS = ['FIN', 'SPM', 'TLA', 'TMT', 'TRK'] as const;

const UB_SET_CODES = new Set<string>(UB_SETS.map((code) => code.toLowerCase()));

/** Scryfall writes set codes lowercase, MTGA and `UB_SETS` upper; compare blind. */
export function isUniversesBeyond(card: Pick<ScryfallCard, 'set'>): boolean {
  return UB_SET_CODES.has(card.set.toLowerCase());
}
