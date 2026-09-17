import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb } from '../db/schema.js';
import { seedPool } from './compile.fixtures.js';
import { PoolCardSource, ScryfallCacheCardSource, splitTypeLine } from './source.js';

describe('splitTypeLine', () => {
  it('splits supertypes, types and subtypes', () => {
    expect(splitTypeLine('Legendary Creature — Elf Druid')).toEqual({
      supertypes: ['legendary'],
      types: ['creature'],
      subtypes: ['Elf', 'Druid'],
    });
  });

  it('reads a type line with no subtypes', () => {
    expect(splitTypeLine('Instant')).toEqual({ supertypes: [], types: ['instant'], subtypes: [] });
  });

  it('takes the front face of a split type line', () => {
    expect(splitTypeLine('Instant // Sorcery').types).toEqual(['instant']);
  });
});

describe('PoolCardSource', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
  });

  afterEach(() => {
    db.close();
  });

  it('finds a card by name and by oracle id', () => {
    const source = new PoolCardSource(db);
    const byName = source.get('Serra Angel');
    const byId = source.get('4b7ac066-e5c7-43e6-9e7e-2739b24a905d');
    expect(byName?.name).toBe('Serra Angel');
    expect(byId).toEqual(byName);
  });

  it('spells types and supertypes the way the DSL does', () => {
    const plains = new PoolCardSource(db).get('Plains');
    expect(plains?.types).toEqual(['land']);
    expect(plains?.supertypes).toEqual(['basic']);
    // Subtypes keep Scryfall's casing, which is what the schema asks for.
    expect(plains?.subtypes).toEqual(['Plains']);
  });

  it('folds the MTGA lines a card repeats across its printings', () => {
    // The fixture gives every card two printings with the same lines on both.
    const serra = new PoolCardSource(db).get('Serra Angel');
    expect(serra?.mtga.map((line) => line.text)).toEqual(['Flying', 'Vigilance']);
    expect(serra?.mtga[0]?.category).toBe('static');
  });

  it('names the mana ability MTGA calls one', () => {
    const elves = new PoolCardSource(db).get('Llanowar Elves');
    expect(elves?.mtga[0]).toMatchObject({ category: 'activated', subCategory: 1 });
  });

  it('asks its fallback for a card the pool has never heard of', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-scryfall-'));
    writeFileSync(
      join(dir, 'charmed-stray.json'),
      JSON.stringify({
        id: 'scry-1',
        oracle_id: 'oracle-charmed-stray',
        name: 'Charmed Stray',
        set: 'war',
        set_type: 'expansion',
        collector_number: '8',
        rarity: 'common',
        layout: 'normal',
        mana_cost: '{W}',
        cmc: 1,
        type_line: 'Creature — Cat',
        oracle_text: 'Lifelink',
        colors: ['W'],
        color_identity: ['W'],
        keywords: ['Lifelink'],
        power: '0',
        toughness: '3',
        legalities: { standard: 'not_legal' },
        games: ['arena'],
        digital: false,
        promo: false,
        released_at: '2019-05-03',
      }),
    );

    const source = new PoolCardSource(db, new ScryfallCacheCardSource(dir));
    expect(source.get('Charmed Stray')).toMatchObject({
      name: 'Charmed Stray',
      types: ['creature'],
      subtypes: ['Cat'],
      keywords: ['Lifelink'],
      // The cache carries no MTGA classification, and says so rather than
      // pretending: an empty list is the honest answer.
      mtga: [],
    });
  });

  it('is null for a card neither source knows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-scryfall-'));
    const source = new PoolCardSource(db, new ScryfallCacheCardSource(dir));
    expect(source.get('Black Lotus')).toBeNull();
  });
});
