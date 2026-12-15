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
import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { CardType, Supertype } from '@mtg-lab/engine-client';

import { num, nullableStr, str, strings } from '../db/rows.js';
import { ABILITY_CATEGORY_NAMES } from '../mtga/db.js';
import { FACE_TEXT_SEPARATOR, splitJoinedFaces } from '../pool/build.js';
import type { ScryfallCard } from '../scryfall/types.js';
import { slugify } from './text.js';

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

/** One card of the pool, as `--all-missing` enumerates it. */
export interface PoolEntry {
  readonly oracleId: string;
  readonly name: string;
}

/** Where a {@link CompileInput} can be asked for. */
export interface CardSource {
  /** Named in the CLI's report, so a run says which source answered. */
  readonly kind: string;
  /** By oracle id or by exact card name; `null` when this source has neither. */
  get(oracleIdOrName: string): CompileInput | null;
  /**
   * Every Standard-legal card this source can enumerate, for `--all-missing`.
   *
   * Optional because it is a real capability and not every source has it: a
   * directory of cached JSON is a bag of files with no notion of a pool, and
   * asking it for "everything" would silently mean "the 270 that happen to be on
   * disk". Absent is the honest answer, and the CLI says so — which is better
   * than the caller testing for a concrete class.
   */
  standardCards?(): readonly PoolEntry[];
  /** Every card of the pool with a printing in one set, for `--set`. Same caveat. */
  setCards?(setCode: string): readonly PoolEntry[];
}

/**
 * The DSL's card types and supertypes, for parsing a type line.
 *
 * Written as exhaustive records over the generated unions rather than as bare
 * sets, so `tsc` fails here when Rust adds or renames one. That matters more
 * than it looks: {@link splitTypeLine} *drops* a word it does not recognise, so
 * a card type this table had never heard of would produce cards silently
 * missing a type rather than an error anybody could act on.
 */
const CARD_TYPES: Readonly<Record<CardType, true>> = {
  artifact: true,
  battle: true,
  creature: true,
  enchantment: true,
  instant: true,
  kindred: true,
  land: true,
  planeswalker: true,
  sorcery: true,
};

const SUPERTYPES: Readonly<Record<Supertype, true>> = {
  basic: true,
  legendary: true,
  snow: true,
  world: true,
};

/** Scryfall prints an em dash between the types and the subtypes. */
const TYPE_LINE_DASH = '—';

/** Everything the compiler reads off a `cards` row. */
const CARD_COLUMNS = `oracle_id, name, mana_cost, mana_value, type_line, types, subtypes,
  supertypes, colors, power, toughness, loyalty, oracle_text, keywords, layout`;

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
    if (Object.hasOwn(SUPERTYPES, lower)) supertypes.push(lower);
    else if (Object.hasOwn(CARD_TYPES, lower)) types.push(lower);
  }

  const subtypes = tail.trim() === '' ? [] : tail.trim().split(/\s+/);
  return { types, subtypes, supertypes };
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
  /**
   * What has already been looked up.
   *
   * The compiler asks for the same card more than once — the corpus indexes it,
   * the run bundles it — and a `CompileInput` is a pure function of the two
   * queries below, so the second ask is free. The Scryfall source memoises for
   * the same reason.
   */
  readonly #memo = new Map<string, CompileInput | null>();

  /**
   * Prepared once, not per call.
   *
   * Two statements rather than one `oracle_id = ? OR name = ?`: the `OR` plus
   * the `COLLATE NOCASE` defeats the primary key and SQLite full-scans the
   * table, which is 60x slower than the indexed lookup — and every lookup the
   * corpus makes is by oracle id, so it never needed the name branch at all.
   */
  #byId: StatementSync | undefined;
  #byName: StatementSync | undefined;
  #abilities: StatementSync | undefined;
  #standard: StatementSync | undefined;
  #set: StatementSync | undefined;

  constructor(db: DatabaseSync, fallback: CardSource | null = null) {
    this.#db = db;
    this.#fallback = fallback;
  }

  get(oracleIdOrName: string): CompileInput | null {
    const known = this.#memo.get(oracleIdOrName);
    if (known !== undefined) return known;
    const input = this.#lookUp(oracleIdOrName);
    this.#memo.set(oracleIdOrName, input);
    return input;
  }

  /** Every Standard-legal card in the pool, by name. */
  standardCards(): PoolEntry[] {
    this.#standard ??= this.#db.prepare(
      'SELECT oracle_id, name FROM cards WHERE legal_standard = 1 ORDER BY name',
    );
    return this.#standard
      .all()
      .map((row) => ({ oracleId: str(row, 'oracle_id'), name: str(row, 'name') }));
  }

  /** Every card with a printing in `setCode`, by name; the code is matched case-blind. */
  setCards(setCode: string): PoolEntry[] {
    this.#set ??= this.#db.prepare(
      `SELECT DISTINCT c.oracle_id, c.name FROM cards c
       JOIN printings p ON p.oracle_id = c.oracle_id
       WHERE p.set_code = ? COLLATE NOCASE ORDER BY c.name`,
    );
    return this.#set
      .all(setCode)
      .map((row) => ({ oracleId: str(row, 'oracle_id'), name: str(row, 'name') }));
  }

  #lookUp(oracleIdOrName: string): CompileInput | null {
    this.#byId ??= this.#db.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE oracle_id = ?`);
    this.#byName ??= this.#db.prepare(
      `SELECT ${CARD_COLUMNS} FROM cards WHERE name = ? COLLATE NOCASE LIMIT 1`,
    );
    const row = this.#byId.get(oracleIdOrName) ?? this.#byName.get(oracleIdOrName);
    if (row === undefined) return this.#fallback?.get(oracleIdOrName) ?? null;

    const oracleId = str(row, 'oracle_id');
    const name = str(row, 'name');
    const manaCost = str(row, 'mana_cost');
    const typeLine = str(row, 'type_line');
    const oracleText = str(row, 'oracle_text');
    return {
      oracleId,
      name,
      manaCost,
      manaValue: num(row, 'mana_value'),
      typeLine,
      types: strings(row, 'types').map((type) => type.toLowerCase()),
      subtypes: strings(row, 'subtypes'),
      supertypes: strings(row, 'supertypes').map((type) => type.toLowerCase()),
      colors: strings(row, 'colors'),
      power: nullableStr(row, 'power'),
      toughness: nullableStr(row, 'toughness'),
      loyalty: nullableStr(row, 'loyalty'),
      oracleText,
      keywords: strings(row, 'keywords'),
      layout: str(row, 'layout'),
      faces: splitJoinedFaces(name, manaCost, typeLine, oracleText),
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
    this.#abilities ??= this.#db.prepare(
      `SELECT DISTINCT a.ordinal, a.mtga_ability_id, a.text, a.category, a.sub_category
       FROM abilities a JOIN printings p ON p.grp_id = a.grp_id
       WHERE p.oracle_id = ?
       ORDER BY a.ordinal, a.mtga_ability_id`,
    );

    const seen = new Set<string>();
    const lines: MtgaLine[] = [];
    for (const row of this.#abilities.all(oracleId)) {
      const ordinal = num(row, 'ordinal');
      const abilityId = num(row, 'mtga_ability_id');
      const key = `${String(ordinal)}:${String(abilityId)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push({
        ordinal,
        abilityId,
        text: str(row, 'text'),
        category: ABILITY_CATEGORY_NAMES[num(row, 'category')] ?? 'unknown',
        subCategory: num(row, 'sub_category'),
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
        : splitJoinedFaces(card.name, manaCost, typeLine, oracleText),
    mtga: [],
  };
}
