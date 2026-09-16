/**
 * Read MTGA's bundled SQLite card database.
 *
 * The DB is normalised: `Cards` holds ids and CSV references, every piece of
 * English text lives in `Localizations_enUS`, type/colour names come from
 * `Enums` and rules text is assembled from `Abilities`. This module joins all of
 * that back into one flat `MtgaCard` per printing, keeping MTGA's own per-line
 * ability classification, which the DSL compiler later leans on.
 *
 * The file belongs to the game client: it is opened read-only and never written.
 */

import { DatabaseSync } from 'node:sqlite';

import { normalizeOracle, parseManaCost, stripHtmlTags } from './mana.js';

/** MTGA rarity codes, as stored in `Cards.Rarity`. */
export const RARITY_NAMES: Readonly<Record<number, string>> = {
  1: 'basic',
  2: 'common',
  3: 'uncommon',
  4: 'rare',
  5: 'mythic',
};

/** MTGA ability categories, as stored in `Abilities.Category`. */
export const ABILITY_CATEGORY_NAMES: Readonly<Record<number, string>> = {
  1: 'activated',
  2: 'triggered',
  3: 'static',
  4: 'spell-effect',
  5: 'additional-cost',
  7: 'sub-effect',
  8: 'alt-cost-keyword',
  9: 'opening-hand',
};

/** One rules-text line of a card, with MTGA's classification of it. */
export interface MtgaAbility {
  readonly id: number;
  readonly textId: number;
  /** Oracle-normalised text; empty for intrinsic abilities that print nothing. */
  readonly text: string;
  /** See {@link ABILITY_CATEGORY_NAMES}. */
  readonly category: number;
  readonly subCategory: number;
  /** Opaque MTGA tag hashes. */
  readonly tags: readonly number[];
}

/** One non-token card printing. */
export interface MtgaCard {
  readonly grpId: number;
  readonly name: string;
  readonly set: string;
  readonly collectorNumber: string;
  /** See {@link RARITY_NAMES}. */
  readonly rarity: number;
  readonly isPrimary: boolean;
  readonly isDigitalOnly: boolean;
  readonly isRebalanced: boolean;
  readonly manaCost: string;
  readonly manaValue: number;
  readonly power: string;
  readonly toughness: string;
  readonly typeLine: string;
  readonly types: readonly string[];
  readonly subtypes: readonly string[];
  readonly supertypes: readonly string[];
  readonly colors: readonly string[];
  readonly colorIdentity: readonly string[];
  readonly oracleText: string;
  readonly flavorText: string;
  readonly artist: string;
  readonly artId: number;
  /** Ordered as in `Cards.AbilityIds`. */
  readonly abilities: readonly MtgaAbility[];
}

const COLOR_LETTERS: Readonly<Record<string, string>> = {
  White: 'W',
  Blue: 'U',
  Black: 'B',
  Red: 'R',
  Green: 'G',
  Colorless: 'C',
};

/** Open an MTGA card database read-only. */
export function openMtgaCardDb(path: string): DatabaseSync {
  return new DatabaseSync(`file:${path}?mode=ro`, { readOnly: true });
}

/** SQLite hands back numbers for INTEGER columns and NULL for the rest. */
function toInt(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  return 0;
}

function toText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseIntList(raw: unknown): number[] {
  const text = toText(raw);
  if (!text) return [];
  const out: number[] = [];
  for (const token of text.split(',')) {
    const parsed = Number.parseInt(token.trim(), 10);
    if (!Number.isNaN(parsed)) out.push(parsed);
  }
  return out;
}

function decodeCsv(raw: unknown, table: ReadonlyMap<number, string>): string[] {
  const out: string[] = [];
  for (const value of parseIntList(raw)) {
    const name = table.get(value);
    if (name) out.push(name);
  }
  return out;
}

/**
 * English text by `LocId`. MTGA stores up to three variants per id: `0` plain,
 * `1` with markup, `2` a second plain spelling. Prefer plain, strip the markup
 * from `1` when that is all there is, and otherwise take whatever came first.
 */
function readLocalizations(db: DatabaseSync): (locId: number) => string {
  const plain = new Map<number, string>();
  const formatted = new Map<number, string>();
  const other = new Map<number, string>();

  for (const row of db.prepare('SELECT LocId, Formatted, Loc FROM Localizations_enUS').iterate()) {
    const locId = toInt(row['LocId']);
    const text = toText(row['Loc']);
    switch (toInt(row['Formatted'])) {
      case 0:
        plain.set(locId, text);
        break;
      case 1:
        formatted.set(locId, text);
        break;
      default:
        if (!other.has(locId)) other.set(locId, text);
    }
  }

  return (locId) => {
    if (!locId) return '';
    const exact = plain.get(locId);
    if (exact !== undefined) return exact;
    const markup = formatted.get(locId);
    if (markup !== undefined) return stripHtmlTags(markup);
    return other.get(locId) ?? '';
  };
}

/** Enum member names by enum `Type`, e.g. `CardType` → `2` → `Creature`. */
function readEnums(
  db: DatabaseSync,
  loc: (locId: number) => string,
): Map<string, Map<number, string>> {
  const enums = new Map<string, Map<number, string>>();
  for (const row of db.prepare('SELECT Type, Value, LocId FROM Enums').iterate()) {
    const type = toText(row['Type']);
    let table = enums.get(type);
    if (table === undefined) {
      table = new Map<number, string>();
      enums.set(type, table);
    }
    table.set(toInt(row['Value']), loc(toInt(row['LocId'])));
  }
  return enums;
}

/** Every ability, minus its text — a card supplies the text id it prints with. */
type AbilityRecord = Omit<MtgaAbility, 'text' | 'textId'> & { readonly defaultTextId: number };

function readAbilities(db: DatabaseSync): Map<number, AbilityRecord> {
  const abilities = new Map<number, AbilityRecord>();
  const rows = db
    .prepare('SELECT Id, TextId, Category, SubCategory, Tags FROM Abilities')
    .iterate();

  for (const row of rows) {
    const id = toInt(row['Id']);
    abilities.set(id, {
      id,
      defaultTextId: toInt(row['TextId']),
      category: toInt(row['Category']),
      subCategory: toInt(row['SubCategory']),
      tags: parseIntList(row['Tags']),
    });
  }
  return abilities;
}

const NO_TAGS: readonly number[] = [];

/**
 * `Cards.AbilityIds` is a CSV of `abilityId:textId` pairs in printed order. A
 * `textId` of 0 means "use the ability's own text".
 */
function buildAbilities(
  raw: unknown,
  abilities: ReadonlyMap<number, AbilityRecord>,
  abilityText: (textId: number) => string,
): MtgaAbility[] {
  const out: MtgaAbility[] = [];
  for (const pair of toText(raw).split(',')) {
    const [idPart, textPart] = pair.split(':');
    if (textPart === undefined) continue;
    const id = Number.parseInt(idPart?.trim() ?? '', 10);
    const printedTextId = Number.parseInt(textPart.trim(), 10);
    if (Number.isNaN(id) || Number.isNaN(printedTextId)) continue;

    const record = abilities.get(id);
    const textId = printedTextId === 0 ? (record?.defaultTextId ?? 0) : printedTextId;
    out.push({
      id,
      textId,
      text: abilityText(textId),
      category: record?.category ?? 0,
      subCategory: record?.subCategory ?? 0,
      tags: record?.tags ?? NO_TAGS,
    });
  }
  return out;
}

/** `Legendary Creature — Angel`, from the two localised halves MTGA stores. */
function buildTypeLine(head: string, tail: string): string {
  if (head && tail) return `${head} — ${tail}`;
  return head || tail;
}

/**
 * Every non-token printing in the database.
 *
 * Roughly 25 000 rows on a current client; the joins are done in memory because
 * the lookup tables are small and SQLite's CSV columns cannot be joined in SQL.
 */
export function readMtgaCards(db: DatabaseSync): MtgaCard[] {
  const loc = readLocalizations(db);
  const enums = readEnums(db, loc);
  const abilities = readAbilities(db);

  const empty = new Map<number, string>();
  const cardTypes = enums.get('CardType') ?? empty;
  const subTypes = enums.get('SubType') ?? empty;
  const superTypes = enums.get('SuperType') ?? empty;
  const cardColors = enums.get('CardColor') ?? empty;
  const colors = enums.get('Color') ?? empty;

  const toLetters = (names: string[]): string[] => names.map((name) => COLOR_LETTERS[name] ?? name);

  // The same rules line is reprinted on thousands of cards; normalise it once.
  const normalized = new Map<number, string>();
  const abilityText = (textId: number): string => {
    let text = normalized.get(textId);
    if (text === undefined) {
      text = normalizeOracle(loc(textId)).trim();
      normalized.set(textId, text);
    }
    return text;
  };

  const rows = db
    .prepare(
      `SELECT GrpId, TitleId, ExpansionCode, CollectorNumber,
              Rarity, IsPrimaryCard, IsDigitalOnly, IsRebalanced,
              OldSchoolManaText, Power, Toughness,
              TypeTextId, SubtypeTextId, FlavorTextId,
              Types, Subtypes, Supertypes, Colors, ColorIdentity,
              AbilityIds, ArtistCredit, ArtId
       FROM Cards
       WHERE IsToken = 0`,
    )
    .iterate();

  const cards: MtgaCard[] = [];
  for (const row of rows) {
    const { manaCost, manaValue } = parseManaCost(toText(row['OldSchoolManaText']));
    const cardAbilities = buildAbilities(row['AbilityIds'], abilities, abilityText);
    cards.push({
      grpId: toInt(row['GrpId']),
      name: loc(toInt(row['TitleId'])),
      set: toText(row['ExpansionCode']).toUpperCase(),
      collectorNumber: toText(row['CollectorNumber']),
      rarity: toInt(row['Rarity']),
      isPrimary: Boolean(toInt(row['IsPrimaryCard'])),
      isDigitalOnly: Boolean(toInt(row['IsDigitalOnly'])),
      isRebalanced: Boolean(toInt(row['IsRebalanced'])),
      manaCost,
      manaValue,
      power: toText(row['Power']),
      toughness: toText(row['Toughness']),
      typeLine: buildTypeLine(
        loc(toInt(row['TypeTextId'])).trim(),
        loc(toInt(row['SubtypeTextId'])).trim(),
      ),
      types: decodeCsv(row['Types'], cardTypes),
      subtypes: decodeCsv(row['Subtypes'], subTypes),
      supertypes: decodeCsv(row['Supertypes'], superTypes),
      colors: toLetters(decodeCsv(row['Colors'], cardColors)),
      colorIdentity: toLetters(decodeCsv(row['ColorIdentity'], colors)),
      oracleText: cardAbilities
        .map((ability) => ability.text)
        .filter((text) => text !== '')
        .join('\n'),
      flavorText: loc(toInt(row['FlavorTextId'])),
      artist: toText(row['ArtistCredit']),
      artId: toInt(row['ArtId']),
      abilities: cardAbilities,
    });
  }
  return cards;
}
