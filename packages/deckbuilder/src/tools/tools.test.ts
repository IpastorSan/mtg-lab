import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from '../deck.js';
import { fixtureCard, fixtureDb, poolDbOf, ref } from '../fixtures.js';
import { openPool } from '../pool.js';
import { choice, stubClassifier } from '../retrieval/stub.js';
import {
  deckAdd,
  deckRemove,
  deckShow,
  findUp,
  getCardTool,
  guarded,
  latestDeck,
  liveSupport,
  parseColors,
  parseTypes,
  poolDbPath,
  resolveCard,
  searchCardsTool,
  UNTITLED,
  type ToolContext,
} from './index.js';

let ctx: ToolContext;

beforeEach(() => {
  const db = fixtureDb();
  // Two Shocks owned, through the printing the collection is keyed by.
  db.prepare(
    `INSERT INTO owned (grp_id, count)
     SELECT grp_id, 2 FROM printings WHERE oracle_id = ?`,
  ).run(ref('Shock').oracleId);
  ctx = {
    db,
    pool: openPool(db),
    support: { [ref('Shock').oracleId]: { name: 'Shock', status: 'supported' } },
  };
});

afterEach(() => {
  ctx.db.close();
});

describe('resolveCard', () => {
  it('takes an exact name, folded, or a face name', () => {
    expect(resolveCard(ctx, 'healer’s hawk')).toMatchObject({ card: { name: "Healer's Hawk" } });
    expect(resolveCard(ctx, 'Fable of the Mirror-Breaker')).toMatchObject({ ok: true });
  });

  it('takes a prefix when only one card starts that way', () => {
    expect(resolveCard(ctx, 'colossal dread')).toMatchObject({
      card: { name: 'Colossal Dreadmaw' },
    });
  });

  it('offers the candidates when a prefix is ambiguous', () => {
    const result = resolveCard(ctx, 'b');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toMatch(/Did you mean: .*Blossoming Sands/);
      expect(result.message).toMatch(/Boros Recruit/);
    }
  });

  it('says so when nothing matches', () => {
    expect(resolveCard(ctx, 'Lightning Bolt')).toEqual({
      ok: false,
      message: 'No card named "Lightning Bolt" in the pool. Try search_cards.',
    });
  });
});

describe('the search filters', () => {
  it('reads colours as letters or words, in WUBRG order', () => {
    expect(parseColors('gr')).toEqual(['R', 'G']);
    expect(parseColors('Red, white / C')).toEqual(['W', 'R']);
    expect(() => parseColors('purple')).toThrow(/cannot read "purple"/);
  });

  it('reads card types case-insensitively and refuses others', () => {
    expect(parseTypes('creature, Instant')).toEqual(['Creature', 'Instant']);
    expect(() => parseTypes('Goblin')).toThrow(/"Goblin" is not a card type/);
  });
});

describe('search_cards', () => {
  it('lists cheap red creatures with owned, wildcard and support columns', async () => {
    const result = await searchCardsTool(ctx, {
      query: '',
      colors: 'R',
      maxManaValue: 2,
      types: 'Creature',
    });
    expect(result.isError).toBe(false);
    expect(result.details?.mode).toBe('filter');
    // The fixture cards carry no colour identity, so every cheap creature fits red.
    expect(result.details?.hits.map((hit) => hit.name)).toEqual(['Boros Recruit', "Healer's Hawk"]);

    const burn = await searchCardsTool(ctx, { query: 'shock', colors: 'R' });
    const [shock] = burn.details?.hits ?? [];
    expect(shock).toMatchObject({
      name: 'Shock',
      owned: 2,
      wildcard: null,
      simulatable: 'supported',
    });
    expect(burn.text).toContain('Shock | {R} | Instant | 2 | supported');
  });

  it('shows the wildcard and "not simulatable yet" for an unowned, uncompiled card', async () => {
    const result = await searchCardsTool(ctx, { query: 'angel' });
    expect(result.details?.hits[0]).toMatchObject({
      name: 'Serra Angel',
      owned: 0,
      wildcard: 'common',
      simulatable: 'not compiled yet',
    });
    expect(result.text).toContain(
      'Serra Angel | {3}{W}{W} | Creature — Angel | 0 (common wc) | not simulatable yet (not compiled yet)',
    );
    expect(result.text).toMatch(/\n\d+ of these are not simulatable yet: simulate_deck plays/);
  });

  it('answers a bad filter, once guarded as the extension runs it, with a sentence', async () => {
    const result = await guarded(() => searchCardsTool(ctx, { query: 'x', colors: 'purple' }));
    expect(result).toMatchObject({ isError: true, details: null });
    expect(result.text).toMatch(/^Error: colors: cannot read "purple"/);
  });
});

describe('search_cards with Clef', () => {
  let cacheRoot: string;

  beforeEach(() => {
    cacheRoot = mkdtempSync(join(tmpdir(), 'mtg-lab-search-'));
  });

  afterEach(() => {
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  /** Reads every ask as "any", and likes Serra Angel best. */
  const clef = () =>
    stubClassifier((_id, question) =>
      question.type === 'choice'
        ? choice(question, Object.hasOwn(question.criteria, 'none') ? 'none' : 'any', 0.9)
        : { type: 'noul', noul: question.instructions.includes('Serra Angel') ? 0.87 : 0.05 },
    );

  it('reads the open deck, orders the hits and shows the fit', async () => {
    const classifier = clef();
    const deck = addCard(createDeck('Angels'), ref('Serra Angel'), 4);
    const result = await searchCardsTool(
      { ...ctx, classifier, cacheRoot },
      { query: 'angel hawk' },
      deck,
    );
    expect(result.details).toMatchObject({ reranked: true, deckContext: true, note: null });
    expect(result.text).toContain('read against the open deck; ordered by Clef');
    expect(result.text).toContain('fit | name | cost');
    expect(result.text).toContain('87% | Serra Angel | {3}{W}{W}');
    expect(classifier.states[0]).toContain('Deck being built: 4 cards, colours W.');
  });

  it('leaves the deck and the order alone when told to', async () => {
    const classifier = clef();
    const deck = addCard(createDeck('Angels'), ref('Serra Angel'), 4);
    const result = await searchCardsTool(
      { ...ctx, classifier, cacheRoot },
      { query: 'angel hawk', useDeckContext: false, rerank: false },
      deck,
    );
    expect(result.details).toMatchObject({ reranked: false, deckContext: false });
    expect(result.text).toContain('name | cost | type');
    expect(result.text).not.toContain('fit |');
    expect(classifier.states[0]).not.toContain('Deck being built');
  });

  it('says why when Clef cannot run, and searches anyway', async () => {
    const classifier = () => {
      throw new Error('Clef needs CLOUDFLARE_API_TOKEN');
    };
    const result = await searchCardsTool({ ...ctx, classifier, cacheRoot }, { query: 'shock' });
    expect(result.text).toContain('Clef skipped: Clef needs CLOUDFLARE_API_TOKEN');
    expect(result.details?.hits[0]?.name).toBe('Shock');
  });
});

describe('get_card', () => {
  it('gives the card in full with owned count and legality', () => {
    const result = getCardTool(ctx, { name: 'shock' });
    expect(result.text).toBe('Shock {R} — Instant\nowned 2 · Standard: legal · sim: supported');
  });

  it('names a Universes Beyond card as excluded', () => {
    const result = getCardTool(ctx, { name: 'Cloud, Midgar Mercenary' });
    expect(result.text).toMatch(/owned 0 \(common wildcard\) · Standard: Universes Beyond/);
  });

  it('answers an unknown name as text', () => {
    expect(getCardTool(ctx, { name: 'Nope' })).toMatchObject({ isError: true, details: null });
  });

  it('names the cards it pairs well with and what they share', () => {
    const cat = (name: string, oracleText: string) =>
      fixtureCard({ name, typeLine: 'Creature — Cat', subtypes: ['Cat'], oracleText });
    const db = poolDbOf([
      cat('Pridemate', 'Whenever you gain life, put a +1/+1 counter on this creature.'),
      cat('Lion Cub', 'When this creature enters, you gain 2 life.'),
      ...Array.from({ length: 10 }, (_, index) =>
        fixtureCard({ name: `Filler ${'abcdefghij'[index] ?? ''}` }),
      ),
    ]);
    try {
      const result = getCardTool({ db, pool: openPool(db), support: {} }, { name: 'Pridemate' });
      expect(result.text).toMatch(
        /\nPairs well with: Lion Cub \((Cat, life gain|life gain, Cat)\)$/,
      );
      expect(result.details?.pairs.map((pair) => pair.name)).toEqual(['Lion Cub']);
    } finally {
      db.close();
    }
  });
});

describe('the deck tools', () => {
  it('starts an untitled deck on the first add and counts copies', () => {
    const first = deckAdd(ctx, null, { name: 'Shock', count: 2 });
    expect(first.deck?.name).toBe(UNTITLED);
    expect(first.output.text).toMatch(
      /^Added 2 Shock: 2 copies in the main deck, 2 cards in all\.\nStarted/,
    );

    const second = deckAdd(ctx, first.deck, { name: 'shock', count: 3 });
    expect(second.output.details).toEqual({ card: 'Shock', count: 5, main: 5 });
    expect(second.output.text).toMatch(/Warning: Shock: 5 copies .* at most 4\.$/);
  });

  it('leaves the deck alone on a bad count or an unknown card', () => {
    const deck = createDeck('Burn');
    for (const params of [
      { name: 'Shock', count: 0 },
      { name: 'Shock', count: 1.5 },
      { name: 'Lightning Bolt' },
    ]) {
      const result = deckAdd(ctx, deck, params);
      expect(result.deck).toBe(deck);
      expect(result.output.isError).toBe(true);
    }
  });

  it('removes copies, and the card once none are left', () => {
    const deck = addCard(createDeck('Burn'), ref('Shock'), 4);
    const once = deckRemove(ctx, deck, { name: 'Shock' });
    expect(once.output.text).toBe('Removed 1 Shock: 3 copies left, 3 cards in all.');
    const all = deckRemove(ctx, once.deck, { name: 'Shock', count: 9 });
    expect(all.deck?.main).toEqual([]);
    expect(all.output.text).toBe('Removed 3 Shock: none left, 0 cards in all.');
  });

  it('removes a card the pool does not know by the name it was added under', () => {
    const deck = addCard(createDeck('Old'), { oracleId: null, name: 'Rotated Card' }, 2);
    expect(deckRemove(ctx, deck, { name: 'rotated card', count: 2 }).deck?.main).toEqual([]);
  });

  it('refuses to remove what is not there', () => {
    expect(deckRemove(ctx, null, { name: 'Shock' }).output.isError).toBe(true);
    expect(deckRemove(ctx, createDeck('Burn'), { name: 'Shock' }).output.text).toBe(
      'Shock is not in the main deck.',
    );
  });

  it('shows the deck grouped by type with a curve', () => {
    let deck: Deck = createDeck('Boros');
    for (const [name, count] of [
      ['Mountain', 8],
      ['Shock', 4],
      ['Boros Recruit', 4],
      ['Serra Angel', 2],
      ['Fable of the Mirror-Breaker // Reflection of Kiki-Jiki', 1],
    ] as const) {
      deck = addCard(deck, ref(name), count);
    }
    const result = deckShow(ctx, deck);
    expect(result.details?.groups.map((group) => [group.type, group.count])).toEqual([
      ['Creature', 6],
      ['Instant', 4],
      ['Enchantment', 1],
      ['Land', 8],
    ]);
    expect(result.details?.curve).toEqual([0, 8, 0, 1, 0, 2, 0, 0]);
    expect(result.text).toBe(
      [
        'Boros (boros) — 19 cards, 8 lands',
        'Creature (6)',
        '  4 Boros Recruit {R/W}',
        '  2 Serra Angel {3}{W}{W}',
        'Instant (4)',
        '  4 Shock {R}',
        'Enchantment (1)',
        '  1 Fable of the Mirror-Breaker // Reflection of Kiki-Jiki {2}{R} // ',
        'Land (8)',
        '  8 Mountain',
        'Curve',
        '  1  ████████ 8',
        '  2',
        '  3  █ 1',
        '  4',
        '  5  ██ 2',
        '  6',
        '  7+',
      ].join('\n'),
    );
  });

  it('says how to start when no deck is open', () => {
    expect(deckShow(ctx, null).text).toMatch(/^No deck is open/);
  });
});

describe('restoring a session', () => {
  it('takes the last deck entry on the branch and ignores everything else', () => {
    const one = createDeck('One');
    const two = createDeck('Two');
    expect(
      latestDeck([
        { type: 'custom', customType: 'deck', data: one },
        { type: 'custom', customType: 'deck', data: two },
        { type: 'custom', customType: 'other', data: one },
        { type: 'custom', customType: 'deck', data: { not: 'a deck' } },
        { type: 'message' },
      ]),
    ).toEqual(two);
    expect(latestDeck([])).toBeNull();
  });
});

describe('finding the pool', () => {
  it('prefers MTG_LAB_POOL_DB, then walks up from cwd', () => {
    const root = mkdtempSync(join(tmpdir(), 'deckbuilder-tools-'));
    mkdirSync(join(root, 'data'));
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'data', 'cards.sqlite'), '');
    const cwd = join(root, 'a', 'b');
    expect(poolDbPath(cwd, {})).toBe(join(root, 'data', 'cards.sqlite'));
    expect(poolDbPath(cwd, { MTG_LAB_POOL_DB: '../pool.db' })).toBe(join(root, 'a', 'pool.db'));
    expect(findUp(cwd, 'nowhere.json')).toBeNull();
    expect(() => poolDbPath(tmpdir(), {})).toThrow(/run `pnpm cards build`/);
  });
});

describe('support.json in a session', () => {
  it('is read again when the file changes, and is empty when there is none', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'deckbuilder-support-')), 'support.json');
    const support = liveSupport(path);
    expect(support()).toEqual({});
    writeFileSync(path, JSON.stringify({ a: { name: 'A', status: 'partial' } }));
    expect(support()['a']?.status).toBe('partial');
    writeFileSync(path, JSON.stringify({ a: { name: 'A', status: 'supported' } }));
    utimesSync(path, new Date(), new Date(Date.now() + 1000));
    expect(support()['a']?.status).toBe('supported');
    expect(liveSupport(null)()).toEqual({});
  });

  it('says "not simulatable yet" on a card that is only partly supported', () => {
    const partial = {
      ...ctx,
      support: { [ref('Shock').oracleId]: { name: 'Shock', status: 'partial' as const } },
    };
    expect(getCardTool(partial, { name: 'shock' }).text).toContain(
      'sim: not simulatable yet (partial)',
    );
  });
});
