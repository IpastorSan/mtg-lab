/**
 * Where the compiler's facts about a card come from.
 *
 * Everything downstream — the bundle, its hash, the fast path, the prompt —
 * reads a {@link CompileInput} and nothing else, so the question "which card is
 * this?" is answered in exactly one place and answered the same way whether the
 * answer came out of the pool database or off the disk cache.
 *
 * Two implementations, and the difference between them is real rather than
 * cosmetic:
 *
 * - {@link PoolCardSource} reads `data/cards.sqlite` (MTG-4). It is the primary
 *   source because it alone carries MTGA's per-line classification of the rules
 *   text — which line is a trigger, which is an activated ability, which is a
 *   mana ability — and that is the strongest hint the prompt can carry.
 * - {@link ScryfallCacheCardSource} reads the JSON the starter-deck scraper left
 *   under `~/.cache/mtg-lab/scryfall/named/`. No MTGA classification, and the
 *   type line has to be parsed rather than read, but it works on a machine with
 *   no pool database — and it knows the 73 starter-deck cards that are not
 *   Standard-legal and are therefore not in the pool at all, which is why the
 *   CLI chains it behind the pool rather than treating it as an alternative.
 *
 * A source answers to an oracle id *or* a card name, because a deck list names
 * cards and everything after the compiler keys on oracle ids.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { ABILITY_CATEGORY_NAMES } from '../mtga/db.js';
import type { ScryfallCard } from '../scryfall/types.js';
import { FACE_TEXT_SEPARATOR, slugify } from './text.js';

/** One rules-text line as MTGA classified it. */
export interface MtgaLine {
  /** Where the line sits in the printed text. */
  readonly ordinal: number;
  /** MTGA's ability id — stable across every card that prints this line. */
  readonly abilityId: number;
  readonly text: string;
  /** `activated`, `triggered`, `static`, … — see `ABILITY_CATEGORY_NAMES`. */
  readonly category: string;
  /** MTGA's refinement of the category; `1` under `activated` means mana. */
  readonly subCategory: number;
}

/** One face of a card. A single-faced card has exactly one. */
export interface CompileFace {
  readonly name: string;
  readonly manaCost: string;
  readonly typeLine: string;
  readonly oracleText: string;
}

/**
 * Everything the compiler is allowed to know about a card.
 *
 * Deliberately only the printed half. The compiler writes abilities and copies
 * this across into `printed` untouched, so a hallucinated mana cost is not a
 * thing that can happen: it never had a chance to be invented.
 */
export interface CompileInput {
  readonly oracleId: string;
  readonly name: string;
  /** Scryfall symbol notation, `''` for a land. */
  readonly manaCost: string;
  readonly manaValue: number;
  readonly typeLine: string;
  /** Card types, lowercase as the DSL spells them. */
  readonly types: readonly string[];
  /** Subtypes as Scryfall spells them: `Angel`, `Aura`. */
  readonly subtypes: readonly string[];
  /** Supertypes, lowercase as the DSL spells them. */
  readonly supertypes: readonly string[];
  readonly colors: readonly string[];
  readonly power: string | null;
  readonly toughness: string | null;
  readonly loyalty: string | null;
  readonly oracleText: string;
  /** Scryfall's keyword list, as printed: `Flying`, `First strike`. */
  readonly keywords: readonly string[];
  readonly layout: string;
  readonly faces: readonly CompileFace[];
  /** MTGA's per-line classification; empty when the source has none. */
  readonly mtga: readonly MtgaLine[];
}

/** Where a {@link CompileInput} can be asked for. */
export interface CardSource {
  /** Named in the CLI's report, so a run says which source answered. */
  readonly kind: string;
  /** By oracle id or by exact card name; `null` when this source has neither. */
  get(oracleIdOrName: string): CompileInput | null;
}

/** The DSL's nine card types, lowercase, for parsing a type line. */
const CARD_TYPES = new Set([
  'artifact',
  'battle',
  'creature',
  'enchantment',
  'instant',
  'kindred',
  'land',
  'planeswalker',
  'sorcery',
]);

/** The DSL's four supertypes, lowercase. */
const SUPERTYPES = new Set(['basic', 'legendary', 'snow', 'world']);

/** Scryfall prints an em dash between the types and the subtypes. */
const TYPE_LINE_DASH = '—';

interface SplitTypeLine {
  readonly types: string[];
  readonly subtypes: string[];
  readonly supertypes: string[];
}

/**
 * Split `"Legendary Creature — Elf Druid"` into its three lists.
 *
 * Only the Scryfall source needs this: the pool database stores MTGA's own
 * split, which is authoritative where the two disagree. A word before the dash
 * that is neither a supertype nor a card type is dropped rather than guessed at.
 */
export function splitTypeLine(typeLine: string): SplitTypeLine {
  const front = typeLine.split(' // ')[0] ?? '';
  const [head = '', tail = ''] = front.split(TYPE_LINE_DASH, 2);
  const types: string[] = [];
  const supertypes: string[] = [];

  for (const word of head.trim().split(/\s+/)) {
    const lower = word.toLowerCase();
    if (SUPERTYPES.has(lower)) supertypes.push(lower);
    else if (CARD_TYPES.has(lower)) types.push(lower);
  }

  const subtypes = tail.trim() === '' ? [] : tail.trim().split(/\s+/);
  return { types, subtypes, supertypes };
}

/** JSON columns are stored as text; a corrupt one is an empty list, not a crash. */
function jsonStrings(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function nullable(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function number(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  return typeof value === 'number' ? value : Number(value ?? 0);
}

/**
 * The compiler's view of the pool database.
 *
 * The connection is the caller's: the CLI opens one read-only connection for a
 * whole deck and closes it, and a test hands in an in-memory database.
 */
export class PoolCardSource implements CardSource {
  readonly kind = 'pool';
  readonly #db: DatabaseSync;
  /** When the pool has never heard of the card, ask this. */
  readonly #fallback: CardSource | null;

  constructor(db: DatabaseSync, fallback: CardSource | null = null) {
    this.#db = db;
    this.#fallback = fallback;
  }

  get(oracleIdOrName: string): CompileInput | null {
    const row = this.#db
      .prepare(
        `SELECT oracle_id, name, mana_cost, mana_value, type_line, types, subtypes, supertypes,
                colors, power, toughness, loyalty, oracle_text, keywords, layout
         FROM cards WHERE oracle_id = ? OR name = ? COLLATE NOCASE LIMIT 1`,
      )
      .get(oracleIdOrName, oracleIdOrName);
    if (row === undefined) return this.#fallback?.get(oracleIdOrName) ?? null;

    const oracleId = text(row, 'oracle_id');
    const name = text(row, 'name');
    const manaCost = text(row, 'mana_cost');
    const typeLine = text(row, 'type_line');
    const oracleText = text(row, 'oracle_text');
    return {
      oracleId,
      name,
      manaCost,
      manaValue: number(row, 'mana_value'),
      typeLine,
      types: jsonStrings(row['types']).map((type) => type.toLowerCase()),
      subtypes: jsonStrings(row['subtypes']),
      supertypes: jsonStrings(row['supertypes']).map((type) => type.toLowerCase()),
      colors: jsonStrings(row['colors']),
      power: nullable(row, 'power'),
      toughness: nullable(row, 'toughness'),
      loyalty: nullable(row, 'loyalty'),
      oracleText,
      keywords: jsonStrings(row['keywords']),
      layout: text(row, 'layout'),
      faces: splitFaces(name, manaCost, typeLine, oracleText),
      mtga: this.#mtgaLines(oracleId),
    };
  }

  /**
   * MTGA's reading of the card's rules text, one row per printed line.
   *
   * Every Arena printing of a card repeats the same lines, so the rows are
   * folded by ordinal and ability id: without that, a card reprinted six times
   * arrives with each of its lines six times over, and the prompt says
   * everything six times.
   */
  #mtgaLines(oracleId: string): MtgaLine[] {
    const rows = this.#db
      .prepare(
        `SELECT DISTINCT a.ordinal, a.mtga_ability_id, a.text, a.category, a.sub_category
         FROM abilities a JOIN printings p ON p.grp_id = a.grp_id
         WHERE p.oracle_id = ?
         ORDER BY a.ordinal, a.mtga_ability_id`,
      )
      .all(oracleId);

    const seen = new Set<string>();
    const lines: MtgaLine[] = [];
    for (const row of rows) {
      const ordinal = number(row, 'ordinal');
      const abilityId = number(row, 'mtga_ability_id');
      const key = `${String(ordinal)}:${String(abilityId)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push({
        ordinal,
        abilityId,
        text: text(row, 'text'),
        category: ABILITY_CATEGORY_NAMES[number(row, 'category')] ?? 'unknown',
        subCategory: number(row, 'sub_category'),
      });
    }
    return lines;
  }
}

/** Where `scripts/scrape-starters.ts` left one JSON file per card it resolved. */
export function defaultScryfallCacheDir(): string {
  return join(homedir(), '.cache', 'mtg-lab', 'scryfall', 'named');
}

/**
 * The compiler's view of the cached Scryfall JSON.
 *
 * Its index is the file name — the slug of the card name — which is why it can
 * only be asked by name, and why an oracle id asked of it misses. That is the
 * honest limit of the fallback, and the reason the pool source is asked first:
 * everything the pool knows is keyed both ways.
 */
export class ScryfallCacheCardSource implements CardSource {
  readonly kind = 'scryfall-cache';
  readonly #dir: string;
  readonly #cache = new Map<string, CompileInput | null>();

  constructor(dir: string = defaultScryfallCacheDir()) {
    this.#dir = dir;
  }

  get(oracleIdOrName: string): CompileInput | null {
    const slug = slugify(oracleIdOrName);
    const known = this.#cache.get(slug);
    if (known !== undefined) return known;

    const path = join(this.#dir, `${slug}.json`);
    const input = existsSync(path) ? toCompileInput(readCard(path)) : null;
    this.#cache.set(slug, input);
    return input;
  }
}

function readCard(path: string): ScryfallCard | null {
  const body = readFileSync(path, 'utf8');
  if (body.trim() === '') return null; // A 404 is cached as an empty file.
  return JSON.parse(body) as ScryfallCard;
}

/** One Scryfall card object, in the shape the compiler reads. */
export function toCompileInput(card: ScryfallCard | null): CompileInput | null {
  if (card === null) return null;
  const faces = card.card_faces ?? [];
  const front = faces[0];
  const typeLine = card.type_line ?? front?.type_line ?? '';
  const oracleText =
    card.oracle_text ?? faces.map((face) => face.oracle_text ?? '').join(FACE_TEXT_SEPARATOR);
  const { types, subtypes, supertypes } = splitTypeLine(typeLine);
  const manaCost = card.mana_cost ?? front?.mana_cost ?? '';

  return {
    // A card with no `oracle_id` is a printing with no oracle card behind it;
    // its Scryfall id is then the only stable name it has.
    oracleId: card.oracle_id ?? card.id,
    name: card.name,
    manaCost,
    manaValue: card.cmc,
    typeLine,
    types,
    subtypes,
    supertypes,
    colors: card.colors ?? [],
    power: card.power ?? front?.power ?? null,
    toughness: card.toughness ?? front?.toughness ?? null,
    loyalty: card.loyalty ?? front?.loyalty ?? null,
    oracleText,
    keywords: card.keywords,
    layout: card.layout,
    faces:
      faces.length > 0
        ? faces.map((face) => ({
            name: face.name,
            manaCost: face.mana_cost ?? '',
            typeLine: face.type_line ?? '',
            oracleText: face.oracle_text ?? '',
          }))
        : splitFaces(card.name, manaCost, typeLine, oracleText),
    mtga: [],
  };
}

/**
 * Split the pool's joined columns back into faces.
 *
 * `pool/build.ts` joins a card's faces with ` // ` and their texts with `\n//\n`
 * to keep one row per oracle card; `queries.ts` splits them for the catalogue
 * drawer and this splits them for the prompt. A single-faced card is one face,
 * which is what makes the field safe to read unconditionally.
 */
function splitFaces(
  name: string,
  manaCost: string,
  typeLine: string,
  oracleText: string,
): CompileFace[] {
  const names = name.split(' // ');
  if (names.length < 2) return [{ name, manaCost, typeLine, oracleText }];

  const manaCosts = manaCost.split(' // ');
  const typeLines = typeLine.split(' // ');
  const texts = oracleText.split(FACE_TEXT_SEPARATOR);
  return names.map((faceName, index) => ({
    name: faceName.trim(),
    manaCost: (manaCosts[index] ?? '').trim(),
    typeLine: (typeLines[index] ?? '').trim(),
    oracleText: (texts[index] ?? '').trim(),
  }));
}
