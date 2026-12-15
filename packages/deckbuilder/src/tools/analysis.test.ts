import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';
import { repoRoot } from '@mtg-lab/engine-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from '../deck.js';
import { fixtureDb, ref } from '../fixtures.js';
import { fromArenaText, fromListJson } from '../formats.js';
import { openPool } from '../pool.js';
import { loadDeck } from '../store.js';
import {
  deckExport,
  deckStats,
  deckStatsTool,
  deckSuggestLands,
  deckValidate,
  splitBasics,
  suggestLandCount,
  suggestLands,
  type ToolContext,
} from './index.js';

let ctx: ToolContext;

beforeEach(() => {
  const db = fixtureDb();
  ctx = {
    db,
    pool: openPool(db),
    support: { [ref('Shock').oracleId]: { name: 'Shock', status: 'supported' } },
  };
});

afterEach(() => {
  ctx.db.close();
});

function build(name: string, cards: readonly (readonly [string, number])[]): Deck {
  return cards.reduce((deck, [card, count]) => addCard(deck, ref(card), count), createDeck(name));
}

/** 20 spells and 6 lands: Boros with a splash of everything the fixtures have. */
const BOROS = [
  ['Shock', 4],
  ['Boros Recruit', 4],
  ["Healer's Hawk", 4],
  ['Fable of the Mirror-Breaker // Reflection of Kiki-Jiki', 2],
  ['Serra Angel', 2],
  ['Murder', 2],
  ['Colossal Dreadmaw', 2],
  ['Mountain', 3],
  ['Plains', 1],
  ['Blossoming Sands', 2],
] as const;

describe('suggestLandCount', () => {
  it('is 24 at an average of 3, two lands per mana value, held to 20–27', () => {
    expect(suggestLandCount(3)).toBe(24);
    expect(suggestLandCount(2.5)).toBe(23);
    expect(suggestLandCount(3.5)).toBe(25);
    expect(suggestLandCount(2.61)).toBe(23);
    expect(suggestLandCount(0)).toBe(20);
    expect(suggestLandCount(8)).toBe(27);
  });
});

describe('deck_stats on a fixture deck', () => {
  it('counts the curve, pips against sources, types and roles', () => {
    const deck = build('Boros', BOROS);
    // A land counts only as a utility land, a basic as nothing, and a speed is not a role.
    const insert = ctx.db.prepare(
      "INSERT INTO card_tags (oracle_id, tag, source, confidence) VALUES (?, ?, 'clef', 0.9)",
    );
    insert.run(ref('Murder').oracleId, 'removal-creature');
    insert.run(ref('Shock').oracleId, 'removal-creature');
    insert.run(ref('Colossal Dreadmaw').oracleId, 'threat');
    insert.run(ref('Colossal Dreadmaw').oracleId, 'speed:slow');
    insert.run(ref('Plains').oracleId, 'ramp');
    insert.run(ref('Plains').oracleId, 'utility-land');
    insert.run(ref('Blossoming Sands').oracleId, 'ramp');
    insert.run(ref('Blossoming Sands').oracleId, 'utility-land');
    const result = deckStatsTool(ctx, deck);
    const stats = result.details;
    // Manual count — mana value 1: Shock 4 + Recruit 4 + Hawk 4; 3: Fable 2 + Murder 2;
    // 5: Angel 2; 8: Dreadmaw 2, which lands in 6+.
    expect(stats?.curve).toEqual([0, 12, 0, 4, 0, 2, 2]);
    // (12·1 + 4·3 + 2·5 + 2·8) / 20 = 50 / 20.
    expect(stats?.averageManaValue).toBe(2.5);
    expect(stats?.suggestedLands).toBe(23);
    expect(stats?.lands).toBe(6);
    // W: Recruit 4 (hybrid) + Hawk 4 + Angel 2·2 = 12; B: Murder 2·2 = 4;
    // R: Shock 4 + Recruit 4 + Fable 2 = 10; G: Dreadmaw 2·4 = 8. Of 34 pips.
    // Sources — W: Plains 1 + Sands 2; R: Mountain 3; G: Sands 2.
    expect(stats?.colors).toEqual([
      { color: 'W', pips: 12, share: 12 / 34, sources: 3 },
      { color: 'B', pips: 4, share: 4 / 34, sources: 0 },
      { color: 'R', pips: 10, share: 10 / 34, sources: 3 },
      { color: 'G', pips: 8, share: 8 / 34, sources: 2 },
    ]);
    expect(stats?.types).toEqual([
      { type: 'Creature', count: 12 },
      { type: 'Instant', count: 6 },
      { type: 'Enchantment', count: 2 },
      { type: 'Land', count: 6 },
    ]);
    expect(stats?.roles).toEqual([
      { role: 'removal-creature', count: 6, cards: ['4 Shock', '2 Murder'] },
      { role: 'threat', count: 2, cards: ['2 Colossal Dreadmaw'] },
      { role: 'utility-land', count: 2, cards: ['2 Blossoming Sands'] },
    ]);
    expect(result.text).toBe(
      [
        'Boros (boros) — 26 cards: 20 spells, 6 lands',
        'Curve (average mana value 2.50)',
        '  1  ████████████ 12',
        '  2',
        '  3  ████ 4',
        '  4',
        '  5  ██ 2',
        '  6+ ██ 2',
        'Colours  pips  share  sources',
        '  W       12    35%        3',
        '  B        4    12%        0',
        '  R       10    29%        3',
        '  G        8    24%        2',
        'Types: Creature 12, Instant 6, Enchantment 2, Land 6',
        'Roles (from card tags)',
        '  removal-creature 6: 4 Shock, 2 Murder',
        '  threat 2: 2 Colossal Dreadmaw',
        '  utility-land 2: 2 Blossoming Sands',
        'Lands: 6 in the deck; 23 suggested for sixty cards at average mana value 2.50',
      ].join('\n'),
    );
  });

  it('says the pool has no tags rather than that the deck plays no roles', () => {
    const stats = deckStats(build('Burn', [['Shock', 4]]), ctx.pool, null);
    expect(stats.roles).toBeNull();
    expect(deckStatsTool(ctx, build('Burn', [['Shock', 4]])).text).toMatch(
      /Roles: the pool has no role tags \(run `pnpm cards tag`\)/,
    );
  });

  it('refuses an empty or missing deck as text', () => {
    expect(deckStatsTool(ctx, null).isError).toBe(true);
    expect(deckStatsTool(ctx, createDeck('Empty')).isError).toBe(true);
  });
});

describe('deck_suggest_lands', () => {
  it('splits basics by largest remainder, ties to the colour with more pips', () => {
    expect(splitBasics(14, { W: 34, U: 0, B: 0, R: 0, G: 13 })).toEqual({
      W: 10,
      U: 0,
      B: 0,
      R: 0,
      G: 4,
    });
    expect(splitBasics(3, { W: 1, U: 0, B: 0, R: 2, G: 0 })).toEqual({
      W: 1,
      U: 0,
      B: 0,
      R: 2,
      G: 0,
    });
    expect(splitBasics(5, { W: 0, U: 0, B: 0, R: 0, G: 0 })).toEqual({
      W: 0,
      U: 0,
      B: 0,
      R: 0,
      G: 0,
    });
  });

  it('keeps the non-basic lands and fills the rest with basics by pips', () => {
    const deck = build('Boros', BOROS);
    const suggestion = suggestLands(deck, ctx.pool, 22);
    // 22 lands − 2 Sands = 20 basics over 34 pips: W 7.06, B 2.35, R 5.88, G 4.71 → 7, 2, 6, 5.
    expect(suggestion?.basics).toEqual([
      { color: 'W', name: 'Plains', count: 7, current: 1 },
      { color: 'B', name: 'Swamp', count: 2, current: 0 },
      { color: 'R', name: 'Mountain', count: 6, current: 3 },
      { color: 'G', name: 'Forest', count: 5, current: 0 },
    ]);
    expect(suggestion?.sources).toEqual({ W: 9, U: 0, B: 2, R: 6, G: 7 });
    const text = deckSuggestLands(ctx, deck, { lands: 22 }).text;
    expect(text).toMatch(/^22 lands, keeping the 2 non-basic: 20 basics split by pips\n/);
    expect(text).toContain('  7 Plains (now 1, +6)');
    expect(deckSuggestLands(ctx, deck, {}).text).toMatch(/^23 lands, the count deck_stats/);
  });

  it('answers a bad count or a colourless deck as text', () => {
    const deck = build('Boros', BOROS);
    expect(deckSuggestLands(ctx, deck, { lands: 2.5 }).isError).toBe(true);
    expect(deckSuggestLands(ctx, build('Lands', [['Mountain', 4]]), {}).text).toMatch(
      /no coloured pips/,
    );
  });
});

describe('deck_validate', () => {
  it('lists the errors and names every card the engine cannot simulate yet', () => {
    const deck = build('Boros', [
      ['Shock', 5],
      ['Serra Angel', 2],
      ['Ancient Relic', 1],
    ]);
    const support = {
      ...ctx.support,
      [ref('Serra Angel').oracleId]: { name: 'Serra Angel', status: 'partial' as const },
    };
    const result = deckValidate({ ...ctx, support }, deck);
    expect(result.details?.legal).toBe(false);
    expect(result.text).toBe(
      [
        'Not legal for Standard: 3 problems.',
        '  error: the main deck has 8 cards; Standard needs at least 60',
        '  error: Shock: 5 copies across main deck and sideboard; Standard allows at most 4',
        '  error: Ancient Relic (1 copy) is not Standard-legal',
        'Engine: 2 of 3 cards (3 copies) not yet simulatable:',
        '  2 Serra Angel (partial)',
        '  1 Ancient Relic (not compiled yet)',
      ].join('\n'),
    );
  });
});

describe('deck_export', () => {
  it('writes the Arena text, which reads back to the same deck', () => {
    const root = mkdtempSync(join(tmpdir(), 'deckbuilder-export-'));
    const deck = build('Boros Export', BOROS);
    const done = deckExport(ctx, deck, { format: 'arena' }, { root });
    expect(done.deck).toBe(deck);
    expect(done.output.details?.file).toBe('data/decks/built/boros-export.txt');
    const written = readFileSync(join(root, 'data/decks/built/boros-export.txt'), 'utf8');
    expect(done.output.text).toContain(written.trimEnd());
    expect(fromArenaText(written, ctx.pool).main).toEqual(deck.main);
  });

  it('saves the deck file for json and hands the saved deck back', () => {
    const root = mkdtempSync(join(tmpdir(), 'deckbuilder-export-'));
    const now = new Date('2026-12-15T12:00:00Z');
    const done = deckExport(ctx, build('Boros', BOROS), { format: 'json' }, { root, now });
    expect(done.deck?.updatedAt).toBe(now.toISOString());
    expect(loadDeck('boros', { root })).toEqual(done.deck);
  });

  it('renames the deck first when given a name, so the file is named after it', () => {
    const root = mkdtempSync(join(tmpdir(), 'deckbuilder-export-'));
    const deck = build('Untitled deck', BOROS);
    const done = deckExport(ctx, deck, { format: 'arena', name: ' Boros Burn ' }, { root });
    expect(done.deck).toMatchObject({ name: 'Boros Burn', slug: 'boros-burn', main: deck.main });
    expect(done.output.details?.file).toBe('data/decks/built/boros-burn.txt');
    expect(existsSync(join(root, 'data/decks/built/boros-burn.txt'))).toBe(true);
    expect(existsSync(join(root, 'data/decks/built/untitled-deck.txt'))).toBe(false);
  });

  it('refuses a name with nothing to make a file name of', () => {
    const deck = build('Boros', BOROS);
    expect(deckExport(ctx, deck, { format: 'arena', name: '!!!' })).toMatchObject({
      deck,
      output: { isError: true, text: '"!!!" has no letters or digits to name a file after.' },
    });
  });

  it('refuses an unknown format or an empty deck, leaving the deck alone', () => {
    const deck = build('Boros', BOROS);
    expect(deckExport(ctx, deck, { format: 'mtgo' })).toMatchObject({
      deck,
      output: { isError: true },
    });
    expect(deckExport(ctx, null, { format: 'arena' }).output.isError).toBe(true);
  });
});

const dbPath = join(repoRoot(), DEFAULT_DB_PATH);

describe.skipIf(!existsSync(dbPath))('the tools on Cat Attack, against the real pool', () => {
  let real: ToolContext;
  let deck: Deck;

  beforeEach(() => {
    const db = openPoolDb(dbPath, { readOnly: true });
    const pool = openPool(db);
    real = { db, pool, support: {} };
    deck = fromListJson(join(repoRoot(), 'data/decks/starters/cat-attack.json'), pool);
  });

  afterEach(() => {
    real.db.close();
  });

  it('matches a count by hand', () => {
    const stats = deckStats(deck, real.pool, null);
    // Mana value 1: Savannah Lions 3, Leonin Vanguard 3, Giant Growth 2 = 8
    //            2: Dawnwing Marshal 2, Helpful Hunter 4, Wary Thespian 4, Anthem of Champions 1 = 11
    //            3: Arahbo 1, Good-Fortune Unicorn 3, Felling Blow 2, Banishing Light 2,
    //               Unflinching Courage 1 = 9
    //            4: Felidar Savior 2, Angelic Destiny 1 = 3
    //            5: Regal Caracal 1, Claws Out 4 = 5
    expect(stats.curve).toEqual([0, 8, 11, 9, 3, 5, 0]);
    // (8·1 + 11·2 + 9·3 + 3·4 + 5·5) / 36 = 94 / 36.
    expect(stats.averageManaValue).toBeCloseTo(94 / 36, 10);
    // 24 + 2·(2.61 − 3) = 23.2 → 23.
    expect(stats.suggestedLands).toBe(23);
    // Lands: Forest 6, Plains 9, Temple of Plenty 1, Blossoming Sands 4, Selesnya Guildgate 4.
    expect(stats.lands).toBe(24);
    // W pips: Lions 3, Marshal 2, Hunter 4, Arahbo 1, Caracal 1·2, Savior 2, Unicorn 3,
    //   Vanguard 3, Claws Out 4·2, Anthem 1, Banishing Light 2, Angelic Destiny 1·2,
    //   Unflinching Courage 1 = 34.
    // G pips: Unicorn 3, Thespian 4, Giant Growth 2, Felling Blow 2, Anthem 1, Courage 1 = 13.
    // Sources — W: Plains 9 + Temple 1 + Sands 4 + Guildgate 4 = 18; G: Forest 6 + 9 = 15.
    expect(stats.colors).toEqual([
      { color: 'W', pips: 34, share: 34 / 47, sources: 18 },
      { color: 'G', pips: 13, share: 13 / 47, sources: 15 },
    ]);
    // Creatures: 3 + 2 + 4 + 1 + 1 + 2 + 3 + 3 + 4 = 23; Instants: Giant Growth 2 + Claws Out 4;
    // Sorcery: Felling Blow 2; Enchantments: Anthem 1 + Banishing Light 2 + Destiny 1 + Courage 1.
    expect(stats.types).toEqual([
      { type: 'Creature', count: 23 },
      { type: 'Instant', count: 6 },
      { type: 'Sorcery', count: 2 },
      { type: 'Enchantment', count: 5 },
      { type: 'Land', count: 24 },
    ]);
  });

  it('suggests 10 Plains and 4 Forest beside the 9 duals', () => {
    // 23 − 9 non-basic = 14 basics; 14·34/47 = 10.13 W, 14·13/47 = 3.87 G → 10 and 4.
    expect(suggestLands(deck, real.pool)?.basics).toEqual([
      { color: 'W', name: 'Plains', count: 10, current: 9 },
      { color: 'G', name: 'Forest', count: 4, current: 6 },
    ]);
  });

  it('exports Arena text that reads back to the same deck', () => {
    const root = mkdtempSync(join(tmpdir(), 'deckbuilder-export-'));
    const done = deckExport(real, deck, { format: 'arena' }, { root });
    const back = fromArenaText(done.output.details?.arenaText ?? '', real.pool);
    expect(back.main).toEqual(deck.main);
    expect(done.output.details?.legal).toBe(true);
  });
});
