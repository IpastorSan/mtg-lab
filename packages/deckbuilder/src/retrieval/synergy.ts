/**
 * "Pairs well with": cards that share what a card cares about, found without a
 * model.
 *
 * Each card is reduced to features — the creature types it is or names in its
 * text (`Elf`, "other Elves you control"), its keywords, and mechanic words in
 * its oracle text (life gain, tokens, +1/+1 counters, sacrifice, the
 * graveyard…). Two cards pair when they share features, and a feature counts
 * for more the rarer it is in the pool (inverse document frequency), so two
 * Elves pair more than two flyers. Reminder text is dropped first, so every
 * card with a keyword does not also "care about" what its reminder explains.
 *
 * The index is built from the pool once per connection and kept; scoring a
 * card against it is a pass over a few thousand feature sets.
 */
import type { DatabaseSync } from 'node:sqlite';

/** Mechanic words and what they look like in oracle text. */
const MECHANICS: readonly (readonly [string, RegExp])[] = [
  ['life gain', /\bgains? [^.]*?\blife\b|\blifelink\b|\bgain life\b/],
  ['tokens', /\btokens?\b/],
  ['+1/+1 counters', /\+1\/\+1 counters?/],
  ['-1/-1 counters', /-1\/-1 counters?/],
  ['sacrifice', /\bsacrifices?\b/],
  ['graveyard', /\bgraveyards?\b/],
  ['card draw', /\bdraws? (?:a|two|three|four|x|that many) cards?/],
  ['discard', /\bdiscards?\b/],
  ['mill', /\bmills?\b/],
  ['artifacts', /\bartifacts?\b/],
  ['enchantments', /\benchantments?\b/],
  ['landfall', /\blandfall\b|\blands? (?:you control )?enters?\b/],
  ['spells', /\binstant (?:or|and) sorcery\b|\bnoncreature spells?\b/],
  ['attacking', /\bwhenever [^.]*\battacks?\b/],
  ['dies', /\bdies\b/],
  ['go wide', /\bcreatures you control get \+/],
];

/** Keywords say less about a deck than a mechanic or a tribe does. */
const KEYWORD_WEIGHT = 0.5;
/** A feature this common (share of the pool) says nothing about a pairing. */
const TOO_COMMON = 0.25;

export interface SynergyCard {
  readonly oracleId: string;
  readonly name: string;
  readonly colorIdentity: readonly string[];
  readonly playable: boolean;
  readonly features: ReadonlySet<string>;
}

export interface SynergyIndex {
  readonly cards: readonly SynergyCard[];
  readonly byId: ReadonlyMap<string, SynergyCard>;
  /** How much sharing each feature is worth. */
  readonly weight: ReadonlyMap<string, number>;
}

export interface Pairing {
  readonly oracleId: string;
  readonly name: string;
  readonly score: number;
  /** The shared features, heaviest first, as the builder reads them. */
  readonly shared: readonly string[];
}

interface Row {
  readonly oracle_id: string;
  readonly name: string;
  readonly type_line: string;
  readonly subtypes: string;
  readonly keywords: string;
  readonly oracle_text: string;
  readonly color_identity: string;
  readonly legal_standard: number;
  readonly is_ub: number;
}

/** Lower-case word → creature type, for every way oracle text names one. */
export type TribeWords = ReadonlyMap<string, string>;

/** Add the words oracle text names `Elf` by: `elf`, `elfs`, `elfes`, `elves`. */
function addTribeWords(words: Map<string, string>, subtype: string): void {
  const word = subtype.toLowerCase();
  const forms = [word, `${word}s`, `${word}es`];
  if (word.endsWith('f')) forms.push(`${word.slice(0, -1)}ves`);
  for (const form of forms) if (!words.has(form)) words.set(form, subtype);
}

/** The features of one card. `tribes` names the pool's creature types, word by word. */
export function cardFeatures(
  card: {
    readonly name: string;
    readonly typeLine: string;
    readonly subtypes: readonly string[];
    readonly keywords: readonly string[];
    readonly oracleText: string;
  },
  tribes: TribeWords,
): Set<string> {
  const features = new Set<string>();
  const text = card.oracleText
    .replace(/\([^)]*\)/g, '')
    .replaceAll(card.name, 'this card')
    .toLowerCase();
  const isLand = /\bLand\b/.test(card.typeLine);
  if (!isLand) {
    for (const subtype of card.subtypes) {
      if (tribes.get(subtype.toLowerCase()) === subtype) features.add(subtype);
    }
  }
  // One pass over the words, not one regex per creature type.
  for (const word of text.match(/[a-z][a-z'-]*/g) ?? []) {
    const tribe = tribes.get(word);
    if (tribe !== undefined) features.add(tribe);
  }
  for (const keyword of card.keywords) features.add(`kw:${keyword}`);
  for (const [name, pattern] of MECHANICS) if (pattern.test(text)) features.add(name);
  if (card.keywords.includes('Lifelink')) features.add('life gain');
  return features;
}

function parseList(json: string): string[] {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

const indexes = new WeakMap<DatabaseSync, SynergyIndex>();

/** The pool's synergy index, built on first use and kept per connection. */
export function synergyIndex(db: DatabaseSync): SynergyIndex {
  const known = indexes.get(db);
  if (known !== undefined) return known;
  const rows = db
    .prepare(
      `SELECT oracle_id, name, type_line, subtypes, keywords, oracle_text, color_identity,
              legal_standard, is_ub FROM cards ORDER BY name`,
    )
    .all() as unknown as Row[];

  const tribes = new Map<string, string>();
  for (const row of rows) {
    if (!/\bCreature\b/.test(row.type_line)) continue;
    for (const subtype of parseList(row.subtypes)) addTribeWords(tribes, subtype);
  }

  const cards = rows.map((row) => ({
    oracleId: row.oracle_id,
    name: row.name,
    colorIdentity: parseList(row.color_identity),
    playable: row.legal_standard === 1 && row.is_ub === 0,
    features: cardFeatures(
      {
        name: row.name,
        typeLine: row.type_line,
        subtypes: parseList(row.subtypes),
        keywords: parseList(row.keywords),
        oracleText: row.oracle_text,
      },
      tribes,
    ),
  }));

  const counts = new Map<string, number>();
  for (const card of cards) {
    for (const feature of card.features) counts.set(feature, (counts.get(feature) ?? 0) + 1);
  }
  const weight = new Map<string, number>();
  for (const [feature, count] of counts) {
    // A feature on a single card pairs it with nothing; one on a quarter of the pool with everything.
    if (count < 2 || count / cards.length > TOO_COMMON) continue;
    const idf = Math.log(cards.length / count);
    weight.set(feature, feature.startsWith('kw:') ? idf * KEYWORD_WEIGHT : idf);
  }

  const index = { cards, byId: new Map(cards.map((card) => [card.oracleId, card])), weight };
  indexes.set(db, index);
  return index;
}

export interface PairsOptions {
  readonly limit?: number;
  /**
   * The colours a partner may be in (its identity inside them). Defaults to
   * the card's own colour identity; empty means any.
   */
  readonly colors?: readonly string[];
}

/** The playable cards that share the most with this one, best first. */
export function pairsWellWith(
  index: SynergyIndex,
  oracleId: string,
  options: PairsOptions = {},
): Pairing[] {
  const card = index.byId.get(oracleId);
  if (card === undefined) return [];
  const colors = new Set(options.colors ?? card.colorIdentity);
  const fits = (other: SynergyCard) =>
    colors.size === 0 || other.colorIdentity.every((color) => colors.has(color));
  const mine = [...card.features].filter((feature) => index.weight.has(feature));
  if (mine.length === 0) return [];

  const pairings: Pairing[] = [];
  for (const other of index.cards) {
    if (other.oracleId === oracleId || !other.playable || !fits(other)) continue;
    const shared = mine.filter((feature) => other.features.has(feature));
    // A shared keyword alone is two flyers, not a pairing.
    if (!shared.some((feature) => !feature.startsWith('kw:'))) continue;
    const score = shared.reduce((total, feature) => total + (index.weight.get(feature) ?? 0), 0);
    pairings.push({
      oracleId: other.oracleId,
      name: other.name,
      score,
      shared: shared
        .sort((a, b) => (index.weight.get(b) ?? 0) - (index.weight.get(a) ?? 0))
        .map((feature) => feature.replace(/^kw:/, '')),
    });
  }
  return pairings
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, options.limit ?? 5);
}
