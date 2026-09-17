/**
 * Build `data/cards.sqlite`: Scryfall's Standard pool joined to the printings
 * MTGA actually ships.
 *
 * Scryfall decides *what* is in the pool (`f:standard game:arena -is:ub`, one
 * entry per oracle card) and owns the oracle-level truth — legality, keywords,
 * layout, images. MTGA decides *which printings* of it exist in the client and
 * contributes its per-line rules-text classification, which the DSL compiler
 * leans on later.
 *
 * The join is `arena_id` = `grpId` first. It alone is not enough: the pool query
 * returns one representative printing per oracle card and that printing is often
 * a paper one with no `arena_id` at all, so the fallback — exact English name,
 * front face included for double-faced cards — carries most of the rows. A pool
 * card that ends up with no printing is reported rather than dropped: it means
 * one of the two sources knows something the other does not.
 */

import type { DatabaseSync } from 'node:sqlite';

import { migrate, openPoolDb, writeMeta } from '../db/schema.js';
import { openMtgaCardDb, readMtgaCards, RARITY_NAMES } from '../mtga/db.js';
import type { MtgaAbility, MtgaCard } from '../mtga/db.js';
import { findMtgaCardDb } from '../mtga/locate.js';
import { ScryfallClient, STANDARD_POOL_QUERY } from '../scryfall/client.js';
import { isUniversesBeyond } from '../scryfall/types.js';
import type { ScryfallCard, ScryfallCardFace } from '../scryfall/types.js';

/**
 * How a card's faces are joined into the one row the pool stores.
 *
 * Exported because `queries.ts` splits them apart again for the card drawer:
 * writer and reader agreeing by comment is how a separator quietly changes on
 * one side only.
 */
export const FACE_SEPARATOR = ' // ';
/** Oracle text gets its own separator — a card's text can contain ` // `. */
export const FACE_TEXT_SEPARATOR = '\n//\n';

/** One face of a card, as the joined columns split back apart. */
export interface JoinedFace {
  readonly name: string;
  readonly manaCost: string;
  readonly typeLine: string;
  readonly oracleText: string;
}

/**
 * Split the joined columns back into faces — the inverse of the join above.
 *
 * It lives here, next to the separators and next to the code that joins, because
 * a writer and a reader that agree only by comment are a writer and a reader
 * that will one day disagree: the catalogue drawer and the DSL compiler both
 * split a card's faces, and neither should own the rule.
 *
 * A single-faced card is one face, which is what makes the result safe to read
 * unconditionally.
 */
export function splitJoinedFaces(
  name: string,
  manaCost: string,
  typeLine: string,
  oracleText: string,
): JoinedFace[] {
  const names = name.split(FACE_SEPARATOR);
  if (names.length < 2) return [{ name, manaCost, typeLine, oracleText }];

  const manaCosts = manaCost.split(FACE_SEPARATOR);
  const typeLines = typeLine.split(FACE_SEPARATOR);
  const texts = oracleText.split(FACE_TEXT_SEPARATOR);
  return names.map((faceName, index) => ({
    name: faceName.trim(),
    manaCost: (manaCosts[index] ?? '').trim(),
    typeLine: (typeLines[index] ?? '').trim(),
    oracleText: (texts[index] ?? '').trim(),
  }));
}

/** One Arena printing of a pool card, with MTGA's reading of its rules text. */
export interface PoolPrinting {
  readonly grpId: number;
  readonly setCode: string;
  readonly collectorNumber: string;
  readonly rarity: string;
  readonly isPrimary: boolean;
  readonly artist: string;
  readonly artId: number;
  readonly abilities: readonly MtgaAbility[];
}

/** One oracle card of the pool, as it is written to `cards` + `printings`. */
export interface PoolCard {
  readonly oracleId: string;
  readonly name: string;
  readonly manaCost: string;
  readonly manaValue: number;
  readonly typeLine: string;
  readonly types: readonly string[];
  readonly subtypes: readonly string[];
  readonly supertypes: readonly string[];
  readonly colors: readonly string[];
  readonly colorIdentity: readonly string[];
  readonly power: string | null;
  readonly toughness: string | null;
  readonly loyalty: string | null;
  readonly oracleText: string;
  readonly keywords: readonly string[];
  readonly layout: string;
  readonly rarityBest: string;
  readonly legalStandard: boolean;
  readonly isUb: boolean;
  readonly imageNormal: string | null;
  readonly imageArtCrop: string | null;
  readonly scryfallId: string;
  readonly releasedAt: string;
  /** Empty when neither join key found this card in the MTGA database. */
  readonly printings: readonly PoolPrinting[];
}

/** How many rows one build wrote. */
export interface PoolCounts {
  readonly cards: number;
  readonly printings: number;
  readonly abilities: number;
}

export interface BuildPoolOptions {
  readonly dbPath: string;
  /** Ignore the Scryfall cache and fetch the pool again. */
  readonly refresh?: boolean;
  /** Defaults to the card database of the installed client. */
  readonly mtgaDbPath?: string;
  /** Defaults to a client on the shared `~/.cache/mtg-lab/scryfall` cache. */
  readonly client?: ScryfallClient;
  /** Progress milestones. Silent by default; the CLI supplies the sink. */
  readonly log?: (message: string) => void;
}

export interface BuildPoolResult extends PoolCounts {
  readonly dbPath: string;
  readonly durationMs: number;
  /** Pool cards no Arena printing could be found for. Expected to be empty. */
  readonly unmatchedNames: readonly string[];
}

/** The pool's identity: the oracle card, or the printing when it has no oracle. */
function poolKey(card: ScryfallCard): string {
  return card.oracle_id ?? card.id;
}

/**
 * MTGA and Scryfall agree on card names, but not always on how they type an
 * apostrophe, so names are compared folded rather than byte for byte.
 */
function foldName(name: string): string {
  return name.normalize('NFC').replace(/’/g, "'").trim().toLowerCase();
}

/** Front face first, so a transform card's MTGA name still finds its card. */
function faceNames(card: ScryfallCard): string[] {
  return (card.card_faces ?? []).map((face) => face.name);
}

/** Lookup tables over the Scryfall pool, in the order the join consults them. */
class PoolIndex {
  readonly #byArenaId = new Map<number, ScryfallCard>();
  readonly #byName = new Map<string, ScryfallCard>();
  /** A face name shared by two cards identifies neither; `null` retires it. */
  readonly #byFaceName = new Map<string, ScryfallCard | null>();

  constructor(cards: readonly ScryfallCard[]) {
    for (const card of cards) {
      if (card.arena_id !== undefined) this.#byArenaId.set(card.arena_id, card);
      this.#byName.set(foldName(card.name), card);
    }
    for (const card of cards) {
      for (const face of faceNames(card)) {
        const key = foldName(face);
        if (this.#byName.has(key)) continue;
        this.#byFaceName.set(key, this.#byFaceName.has(key) ? null : card);
      }
    }
  }

  /** The pool card an MTGA printing belongs to, or `null` if it is not in it. */
  match(row: MtgaCard): ScryfallCard | null {
    const byId = this.#byArenaId.get(row.grpId);
    if (byId !== undefined) return byId;
    const key = foldName(row.name);
    return this.#byName.get(key) ?? this.#byFaceName.get(key) ?? null;
  }
}

/** Primary printings first, then the newest — `grpId` grows with each set. */
function representative(rows: readonly MtgaCard[]): MtgaCard | undefined {
  return rows.reduce<MtgaCard | undefined>(
    (best, row) =>
      best === undefined || Number(row.isPrimary) - Number(best.isPrimary) || row.grpId > best.grpId
        ? row
        : best,
    undefined,
  );
}

/**
 * What the card costs to own: the *cheapest* rarity it was ever printed at on
 * Arena. Shock is a common in M19 and a mythic in the Mystical Archive, and the
 * wildcard you would actually spend on it is the common one. MTGA's rarity codes
 * already run cheapest to dearest, so the smallest one wins.
 */
function bestRarity(rows: readonly MtgaCard[], fallback: string): string {
  const cheapest = Math.min(...rows.map((row) => row.rarity));
  return RARITY_NAMES[cheapest] ?? fallback;
}

function toPrinting(row: MtgaCard): PoolPrinting {
  return {
    grpId: row.grpId,
    setCode: row.set,
    collectorNumber: row.collectorNumber,
    rarity: RARITY_NAMES[row.rarity] ?? '',
    isPrimary: row.isPrimary,
    artist: row.artist,
    artId: row.artId,
    abilities: row.abilities,
  };
}

function toPoolCard(card: ScryfallCard, rows: readonly MtgaCard[]): PoolCard {
  const faces = card.card_faces ?? [];
  const front = faces[0];
  const main = representative(rows);
  const joined = (sep: string, pick: (face: ScryfallCardFace) => string | undefined): string =>
    faces.map((face) => pick(face) ?? '').join(sep);

  return {
    oracleId: poolKey(card),
    name: card.name,
    manaCost: card.mana_cost ?? joined(FACE_SEPARATOR, (face) => face.mana_cost),
    manaValue: card.cmc,
    typeLine: card.type_line ?? joined(FACE_SEPARATOR, (face) => face.type_line),
    // Scryfall keeps the type line as one string; MTGA is the only source that
    // splits it, so a card with no Arena printing has no split to record.
    types: main?.types ?? [],
    subtypes: main?.subtypes ?? [],
    supertypes: main?.supertypes ?? [],
    colors: card.colors ?? main?.colors ?? [],
    colorIdentity: card.color_identity,
    power: card.power ?? front?.power ?? null,
    toughness: card.toughness ?? front?.toughness ?? null,
    loyalty: card.loyalty ?? front?.loyalty ?? null,
    oracleText: card.oracle_text ?? joined(FACE_TEXT_SEPARATOR, (face) => face.oracle_text),
    keywords: card.keywords,
    layout: card.layout,
    rarityBest: bestRarity(rows, card.rarity),
    legalStandard: card.legalities['standard'] === 'legal',
    isUb: isUniversesBeyond(card),
    imageNormal: card.image_uris?.normal ?? front?.image_uris?.normal ?? null,
    imageArtCrop: card.image_uris?.art_crop ?? front?.image_uris?.art_crop ?? null,
    scryfallId: card.id,
    releasedAt: card.released_at,
    printings: rows.map(toPrinting),
  };
}

/**
 * Join the Scryfall pool to the MTGA printings, one `PoolCard` per pool entry.
 *
 * Rebalanced (Alchemy) and digital-only printings are dropped: they are not the
 * card the Standard pool means, even when they share its name.
 */
export function joinPool(
  scryfallCards: readonly ScryfallCard[],
  mtgaCards: readonly MtgaCard[],
): PoolCard[] {
  const index = new PoolIndex(scryfallCards);
  const matched = new Map<string, MtgaCard[]>();

  for (const row of mtgaCards) {
    if (row.isRebalanced || row.isDigitalOnly) continue;
    const card = index.match(row);
    if (card === null) continue;
    const rows = matched.get(poolKey(card));
    if (rows === undefined) matched.set(poolKey(card), [row]);
    else rows.push(row);
  }

  return scryfallCards.map((card) => toPoolCard(card, matched.get(poolKey(card)) ?? []));
}

/**
 * Replace the pool in `db` with `cards`, in one transaction.
 *
 * `provenance` — what was read, and when — goes in with the rows rather than
 * after them, so a crash cannot leave a fresh `built_at` beside a stale source.
 * `owned` is left alone (see the note on the schema) and the FTS index follows
 * along through its triggers.
 */
export function writePool(
  db: DatabaseSync,
  cards: readonly PoolCard[],
  provenance: Readonly<Record<string, string>> = {},
): PoolCounts {
  const insertCard = db.prepare(`
    INSERT INTO cards (
      oracle_id, name, mana_cost, mana_value, type_line, types, subtypes, supertypes,
      colors, color_identity, power, toughness, loyalty, oracle_text, keywords, layout,
      rarity_best, legal_standard, is_ub, image_normal, image_art_crop, scryfall_id, released_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertPrinting = db.prepare(`
    INSERT INTO printings (
      grp_id, oracle_id, set_code, collector_number, rarity,
      is_primary, is_digital_only, is_rebalanced, artist, art_id
    ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`);
  const insertAbility = db.prepare(`
    INSERT INTO abilities (grp_id, ordinal, mtga_ability_id, text, category, sub_category, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  let printings = 0;
  let abilities = 0;

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM abilities');
    db.exec('DELETE FROM printings');
    db.exec('DELETE FROM cards');
    // The delete triggers leave 3 500 tombstones the re-insert then has to
    // merge against; emptying the index outright is ~90 ms cheaper per rebuild.
    db.exec("INSERT INTO cards_fts(cards_fts) VALUES('delete-all')");

    for (const card of cards) {
      insertCard.run(
        card.oracleId,
        card.name,
        card.manaCost,
        card.manaValue,
        card.typeLine,
        JSON.stringify(card.types),
        JSON.stringify(card.subtypes),
        JSON.stringify(card.supertypes),
        JSON.stringify(card.colors),
        JSON.stringify(card.colorIdentity),
        card.power,
        card.toughness,
        card.loyalty,
        card.oracleText,
        JSON.stringify(card.keywords),
        card.layout,
        card.rarityBest,
        Number(card.legalStandard),
        Number(card.isUb),
        card.imageNormal,
        card.imageArtCrop,
        card.scryfallId,
        card.releasedAt,
      );
      for (const printing of card.printings) {
        insertPrinting.run(
          printing.grpId,
          card.oracleId,
          printing.setCode,
          printing.collectorNumber,
          printing.rarity,
          Number(printing.isPrimary),
          printing.artist,
          printing.artId,
        );
        printings += 1;

        printing.abilities.forEach((ability, ordinal) => {
          insertAbility.run(
            printing.grpId,
            ordinal,
            ability.id,
            ability.text,
            ability.category,
            ability.subCategory,
            JSON.stringify(ability.tags),
          );
          abilities += 1;
        });
      }
    }

    for (const [key, value] of Object.entries(provenance)) writeMeta(db, key, value);
    db.exec('COMMIT');
    return { cards: cards.length, printings, abilities };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Read both sources, join them and write the pool database. */
export async function buildPool(options: BuildPoolOptions): Promise<BuildPoolResult> {
  const log = options.log ?? (() => undefined);
  const startedAt = Date.now();

  const mtgaDbPath = options.mtgaDbPath ?? findMtgaCardDb();
  log(`MTGA card database: ${mtgaDbPath}`);
  const mtgaDb = openMtgaCardDb(mtgaDbPath);
  let mtgaCards: MtgaCard[];
  try {
    mtgaCards = readMtgaCards(mtgaDb);
  } finally {
    mtgaDb.close();
  }
  log(`  ${String(mtgaCards.length)} Arena printings`);

  const client = options.client ?? new ScryfallClient({ refresh: options.refresh ?? false });
  log(`Scryfall pool: ${STANDARD_POOL_QUERY}`);
  const scryfallCards = await client.searchAll(STANDARD_POOL_QUERY);
  log(`  ${String(scryfallCards.length)} oracle cards`);

  const cards = joinPool(scryfallCards, mtgaCards);
  const unmatchedNames = cards
    .filter((card) => card.printings.length === 0)
    .map((card) => card.name);

  const db = openPoolDb(options.dbPath);
  let counts: PoolCounts;
  try {
    migrate(db);
    counts = writePool(db, cards, {
      built_at: new Date().toISOString(),
      scryfall_query: STANDARD_POOL_QUERY,
      mtga_db: mtgaDbPath,
    });
  } finally {
    db.close();
  }

  return { ...counts, dbPath: options.dbPath, durationMs: Date.now() - startedAt, unmatchedNames };
}
