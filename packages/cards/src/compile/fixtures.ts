/**
 * The cards the compiler's tests compile.
 *
 * Real cards, with their real oracle text, written into an in-memory pool rather
 * than read off this machine: a test that needed `data/cards.sqlite` or the
 * home-directory Scryfall cache would pass or fail depending on whose laptop it
 * ran on, and the thing being tested — which lines the fast path takes — is a
 * property of the text, not of where the text came from.
 *
 * Five shapes, one each: keywords, a basic land, a vanilla creature, a mana
 * ability, and a trigger that nothing can compile without a model.
 */

import type { DatabaseSync } from 'node:sqlite';

import type { MtgaAbility } from '../mtga/db.js';
import { writePool, type PoolCard } from '../pool/build.js';

function ability(id: number, text: string, category: number, subCategory = 0): MtgaAbility {
  return { id, textId: id, text, category, subCategory, tags: [] };
}

function card(over: Partial<PoolCard> & Pick<PoolCard, 'name' | 'oracleId'>): PoolCard {
  return {
    manaCost: '',
    manaValue: 0,
    typeLine: 'Creature',
    types: ['Creature'],
    subtypes: [],
    supertypes: [],
    colors: [],
    colorIdentity: [],
    power: null,
    toughness: null,
    loyalty: null,
    oracleText: '',
    keywords: [],
    layout: 'normal',
    rarityBest: 'common',
    legalStandard: true,
    isUb: false,
    imageNormal: null,
    imageArtCrop: null,
    scryfallId: `scry-${over.oracleId}`,
    releasedAt: '2025-02-14',
    printings: [],
    ...over,
  };
}

/** A printing, repeated so the folding of duplicate MTGA lines is exercised. */
function printings(grpId: number, abilities: readonly MtgaAbility[]): PoolCard['printings'] {
  return [1, 2].map((copy) => ({
    grpId: grpId + copy,
    setCode: copy === 1 ? 'M19' : 'FDN',
    collectorNumber: String(grpId + copy),
    rarity: 'rare',
    isPrimary: copy === 1,
    artist: 'Rebecca Guay',
    artId: grpId + copy,
    abilities,
  }));
}

/** Two keyword lines, one of them with reminder text. The fast path takes it. */
export const SERRA_ANGEL = card({
  oracleId: '4b7ac066-e5c7-43e6-9e7e-2739b24a905d',
  name: 'Serra Angel',
  manaCost: '{3}{W}{W}',
  manaValue: 5,
  typeLine: 'Creature — Angel',
  types: ['Creature'],
  subtypes: ['Angel'],
  colors: ['W'],
  colorIdentity: ['W'],
  power: '4',
  toughness: '4',
  oracleText: "Flying\nVigilance (Attacking doesn't cause this creature to tap.)",
  keywords: ['Flying', 'Vigilance'],
  printings: printings(100, [ability(8, 'Flying', 3), ability(15, 'Vigilance', 3)]),
});

/** Nothing but reminder text, so no lines at all: the engine grants CR 305.6. */
export const PLAINS = card({
  oracleId: 'bc71ebf6-2056-41f7-be35-b2e5c34afa99',
  name: 'Plains',
  typeLine: 'Basic Land — Plains',
  types: ['Land'],
  subtypes: ['Plains'],
  supertypes: ['Basic'],
  oracleText: '({T}: Add {W}.)',
  printings: printings(200, []),
});

/** A vanilla creature: no lines, and no keywords either. */
export const GRIZZLY_BEARS = card({
  oracleId: '0b17e3c5-6e1f-4d1f-8f3f-4f2f6a0f0001',
  name: 'Grizzly Bears',
  manaCost: '{1}{G}',
  manaValue: 2,
  typeLine: 'Creature — Bear',
  types: ['Creature'],
  subtypes: ['Bear'],
  colors: ['G'],
  colorIdentity: ['G'],
  power: '2',
  toughness: '2',
  printings: printings(300, []),
});

/** One line, and it is exactly a mana ability. */
export const LLANOWAR_ELVES = card({
  oracleId: '68954295-54e3-4303-a6bc-fc4547a4e3a3',
  name: 'Llanowar Elves',
  manaCost: '{G}',
  manaValue: 1,
  typeLine: 'Creature — Elf Druid',
  types: ['Creature'],
  subtypes: ['Elf', 'Druid'],
  colors: ['G'],
  colorIdentity: ['G'],
  power: '1',
  toughness: '1',
  oracleText: '{T}: Add {G}.',
  printings: printings(400, [ability(1005, '{T}: Add {G}.', 1, 1)]),
});

/** A trigger. Nothing in the fast path's three rules can take this. */
export const CLOUDKIN_SEER = card({
  oracleId: 'c4e1f3aa-2b4e-4c7e-9d31-1f2a3b4c5d6e',
  name: 'Cloudkin Seer',
  manaCost: '{2}{U}',
  manaValue: 3,
  typeLine: 'Creature — Bird Wizard',
  types: ['Creature'],
  subtypes: ['Bird', 'Wizard'],
  colors: ['U'],
  colorIdentity: ['U'],
  power: '2',
  toughness: '1',
  oracleText: 'Flying\nWhen this creature enters, draw a card.',
  keywords: ['Flying'],
  printings: printings(500, [
    ability(8, 'Flying', 3),
    ability(90210, 'When this creature enters, draw a card.', 2),
  ]),
});

export const FIXTURE_CARDS = [
  SERRA_ANGEL,
  PLAINS,
  GRIZZLY_BEARS,
  LLANOWAR_ELVES,
  CLOUDKIN_SEER,
] as const;

/** Write them all into an open (usually in-memory) pool database. */
export function seedPool(db: DatabaseSync, cards: readonly PoolCard[] = FIXTURE_CARDS): void {
  writePool(db, cards);
}
