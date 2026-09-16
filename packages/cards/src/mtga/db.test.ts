import type { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openMtgaCardDb, readMtgaCards, type MtgaCard } from './db.js';
import { findMtgaCardDb } from './locate.js';

/** The card DB only exists where MTGA is installed, so these tests are opt-in. */
function locateCardDb(): string | null {
  try {
    return findMtgaCardDb();
  } catch {
    return null;
  }
}

const cardDbPath = locateCardDb();

describe.skipIf(cardDbPath === null)('readMtgaCards', () => {
  let db: DatabaseSync | undefined;
  let cards: MtgaCard[] = [];
  const byName = (name: string): MtgaCard[] => cards.filter((card) => card.name === name);

  beforeAll(() => {
    if (cardDbPath === null) return;
    db = openMtgaCardDb(cardDbPath);
    cards = readMtgaCards(db);
  });

  afterAll(() => {
    db?.close();
  });

  it('reads the whole Arena pool', () => {
    expect(cards.length).toBeGreaterThan(20_000);
  });

  it('resolves Lyra Dawnbringer', () => {
    const printings = byName('Lyra Dawnbringer');
    expect(printings.length).toBeGreaterThan(0);

    const lyra = printings[0];
    expect(lyra).toBeDefined();
    expect(lyra?.manaCost).toBe('{3}{W}{W}');
    expect(lyra?.manaValue).toBe(5);
    expect(lyra?.types).toEqual(['Creature']);
    expect(lyra?.supertypes).toEqual(['Legendary']);
    expect(lyra?.subtypes).toEqual(['Angel']);
    expect(lyra?.typeLine).toBe('Legendary Creature — Angel');
    expect(lyra?.power).toBe('5');
    expect(lyra?.toughness).toBe('5');
    expect(lyra?.colors).toEqual(['W']);
    expect(lyra?.colorIdentity).toEqual(['W']);
    expect(lyra?.abilities.length).toBeGreaterThanOrEqual(3);
    expect(lyra?.oracleText).toContain('Flying');
    expect(lyra?.oracleText).toContain('Other Angels you control get +1/+1 and have lifelink.');
  });

  it('keeps each ability classified and in printed order', () => {
    const lyra = byName('Lyra Dawnbringer')[0];
    expect(lyra?.abilities.map((ability) => ability.text)).toEqual(
      lyra?.oracleText.split('\n') ?? [],
    );
    for (const ability of lyra?.abilities ?? []) {
      expect(ability.id).toBeGreaterThan(0);
      expect(ability.category).toBeGreaterThan(0);
    }
  });

  it('parses hybrid, phyrexian and X costs the way the printed card reads', () => {
    expect(byName('Manamorphose')[0]).toMatchObject({ manaCost: '{1}{R/G}', manaValue: 2 });
    expect(byName('Gitaxian Probe')[0]).toMatchObject({ manaCost: '{U/P}', manaValue: 1 });
    expect(byName('Hydroid Krasis')[0]).toMatchObject({ manaCost: '{X}{G}{U}', manaValue: 2 });
    expect(byName('Forest')[0]).toMatchObject({ manaCost: '', manaValue: 0 });
  });

  it('leaves tokens out', () => {
    expect(cards.every((card) => card.grpId > 0)).toBe(true);
    expect(byName('Treasure')).toHaveLength(0);
  });
});
