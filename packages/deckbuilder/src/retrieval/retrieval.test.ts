import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import type { Answer, Question } from '@mtg-lab/cards/clef';
import type { SearchHit } from '@mtg-lab/cards/search';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fixtureCard, fixtureDb, poolDbOf, ref } from '../fixtures.js';
import { classifyCached } from './cache.js';
import type { DeckContext } from './deck.js';
import { classifyAsk, intentFromAnswers, INTENT_QUESTIONS, intentState } from './intent.js';
import { rerank, rerankState } from './rerank.js';
import { applyBoosts, retrieve } from './retrieve.js';
import { choice, stubClassifier } from './stub.js';
import { cardFeatures, pairsWellWith, synergyIndex } from './synergy.js';

let cacheDir: string;

beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'mtg-lab-retrieval-'));
});

afterEach(() => {
  rmSync(cacheDir, { recursive: true, force: true });
});

const DECK: DeckContext = {
  colors: ['W', 'R'],
  summary: 'Deck being built: 20 cards, colours WR.',
};

/** Intent answers: the choices given, `any`/`none` for the rest, no colours, not owned. */
function intentAnswers(
  picks: Readonly<Record<string, readonly [string, number]>> = {},
  colors: readonly string[] = [],
): (id: string, question: Question) => Answer {
  return (id, question) => {
    if (question.type === 'choice') {
      const [pick, p] = picks[id] ?? [id === 'role' ? 'none' : 'any', 0.9];
      return choice(question, pick, p);
    }
    return { type: 'noul', noul: colors.includes(id.replace(/^color/, '')) ? 0.9 : 0.05 };
  };
}

function answersFor(
  picks: Readonly<Record<string, readonly [string, number]>>,
  colors: readonly string[] = [],
): Record<string, Answer> {
  const answer = intentAnswers(picks, colors);
  return Object.fromEntries(
    Object.entries(INTENT_QUESTIONS).map(([id, question]) => [id, answer(id, question)]),
  );
}

describe('intentFromAnswers', () => {
  it('turns a sure role, colour and cost into a filter, and every likely role into a boost', () => {
    const intent = intentFromAnswers(
      answersFor({ role: ['removal-creature', 0.7], maxMana: ['2', 0.6] }, ['B']),
    );
    expect(intent.filter).toEqual({ roles: ['removal-creature'], colors: ['B'], maxManaValue: 2 });
    expect(intent.boosts['removal-creature']).toBeCloseTo(0.7);
    expect(intent.colorsFrom).toBe('ask');
  });

  it('keeps an unsure role out of the filter but still boosts it', () => {
    const intent = intentFromAnswers(answersFor({ role: ['finisher', 0.3] }));
    expect(intent.filter.roles).toBeUndefined();
    expect(intent.boosts.finisher).toBeCloseTo(0.3);
  });

  it('falls back to the deck colours only when the ask names none', () => {
    expect(intentFromAnswers(answersFor({}), ['W', 'R'])).toMatchObject({
      filter: { colors: ['W', 'R'] },
      colorsFrom: 'deck',
    });
    expect(intentFromAnswers(answersFor({}, ['G']), ['W', 'R']).filter.colors).toEqual(['G']);
  });

  it('reads "a 5-drop" as both bounds, and drops a lower bound above the upper one', () => {
    expect(
      intentFromAnswers(answersFor({ minMana: ['5', 0.8], maxMana: ['5', 0.8] })).filter,
    ).toMatchObject({ minManaValue: 5, maxManaValue: 5 });
    const crossed = intentFromAnswers(answersFor({ minMana: ['6', 0.8], maxMana: ['2', 0.8] }));
    expect(crossed.filter).toMatchObject({ maxManaValue: 2 });
    expect(crossed.filter.minManaValue).toBeUndefined();
  });
});

describe('classifyAsk', () => {
  it('asks once with the deck beside the ask, then answers from the cache for free', async () => {
    const clef = stubClassifier(intentAnswers({ role: ['counterspell', 0.9] }));
    const first = await classifyAsk(clef, 'counterspells under 3', { deck: DECK, cacheDir });
    expect(first).toMatchObject({ cached: false, filter: { roles: ['counterspell'] } });
    expect(first.costUsd).toBeGreaterThan(0);
    expect(clef.states).toEqual([intentState('counterspells under 3', DECK)]);
    expect(clef.states[0]).toContain('colours WR');

    const again = await classifyAsk(clef, 'counterspells under 3', { deck: DECK, cacheDir });
    expect(again).toMatchObject({ cached: true, costUsd: 0, filter: first.filter });
    expect(clef.states).toHaveLength(1);
  });
});

describe('classifyCached', () => {
  it('asks again when a question changes', async () => {
    const clef = stubClassifier(() => ({ type: 'noul', noul: 0.5 }));
    const yes: Question = { type: 'noul', instructions: 'yes?' };
    await classifyCached(clef, 'text', { q: yes }, cacheDir);
    await classifyCached(clef, 'text', { q: yes }, cacheDir);
    await classifyCached(clef, 'text', { q: { ...yes, instructions: 'really?' } }, cacheDir);
    expect(clef.states).toHaveLength(2);
    expect(readdirSync(cacheDir)).toHaveLength(2);
  });
});

/** Search hits for these names, in this order, with made-up summaries. */
function hitsFor(names: readonly string[]): SearchHit[] {
  return names.map((name, index) => ({
    card: {
      oracleId: `oracle-${name}`,
      name,
      manaCost: '{1}',
      manaValue: 1,
      typeLine: 'Instant',
      oracleText: `${name} text`,
      colorIdentity: [],
      rarityBest: 'common',
      legalStandard: true,
      layout: 'normal',
      imageNormal: null,
      scryfallId: name,
      owned: 0,
    },
    score: 1 / (index + 1),
    owned: 0,
  }));
}

/** Rerank answers: each card's probability read off the name in its question. */
function rerankAnswers(fit: Readonly<Record<string, number>>) {
  return (_id: string, question: Question): Answer => {
    const name = /, (.+), what the ask/.exec(question.instructions)?.[1] ?? '';
    return { type: 'noul', noul: fit[name] ?? 0.1 };
  };
}

describe('rerank', () => {
  it('orders the hits by Clef’s probability, keeping the search order for ties', async () => {
    const clef = stubClassifier(rerankAnswers({ c: 0.9, a: 0.4, b: 0.4 }));
    const result = await rerank(clef, hitsFor(['a', 'b', 'c']), 'ask', { cacheDir });
    expect(result.hits.map((hit) => [hit.card.name, hit.explain])).toEqual([
      ['c', 0.9],
      ['a', 0.4],
      ['b', 0.4],
    ]);
    expect(result.calls).toBe(1);
  });

  it('batches thirty hits into three calls, each one numbering its own cards', async () => {
    const names = Array.from({ length: 35 }, (_, index) => `card${String(index)}`);
    const clef = stubClassifier(rerankAnswers({ card29: 0.99 }));
    const result = await rerank(clef, hitsFor(names), 'ask', {
      deck: DECK,
      batchSize: 10,
      cacheDir,
    });
    expect(result.calls).toBe(3);
    expect(result.hits).toHaveLength(30);
    expect(result.hits[0]?.card.name).toBe('card29');
    expect(clef.states[2]).toBe(rerankState('ask', DECK, hitsFor(names).slice(20, 30)));
    expect(clef.states[2]).toContain('#10 card29 {1} — Instant');

    const again = await rerank(clef, hitsFor(names), 'ask', { deck: DECK, cacheDir });
    expect(again).toMatchObject({ calls: 0, costUsd: 0 });
  });
});

describe('applyBoosts', () => {
  it('lifts a card tagged with a boosted role past its neighbour, not past the field', () => {
    const hits = hitsFor(['a', 'b', 'c']).map((hit, index) => ({
      ...hit,
      score: [0.033, 0.0325, 0.01][index] ?? 0,
    }));
    const tags = new Map([
      ['oracle-b', ['removal-creature']],
      ['oracle-c', ['removal-creature']],
    ]);
    const order = applyBoosts(hits, tags, { 'removal-creature': 0.8 }).map((hit) => hit.card.name);
    expect(order).toEqual(['b', 'a', 'c']);
  });
});

describe('retrieve', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = fixtureDb();
    db.prepare(
      `INSERT INTO card_tags (oracle_id, tag, source, confidence) VALUES (?, 'removal-creature', 'clef', 0.9)`,
    ).run(ref('Murder').oracleId);
  });

  afterEach(() => {
    db.close();
  });

  it('is the plain search, in the deck’s colours, with no classifier', async () => {
    const result = await retrieve(db, { query: 'angel', limit: 5, deck: DECK });
    expect(result).toMatchObject({
      mode: 'text',
      filter: { colors: ['W', 'R'] },
      intent: null,
      reranked: false,
      costUsd: 0,
      clefError: null,
    });
    expect(result.hits[0]?.card.name).toBe('Serra Angel');
  });

  it('searches with what the ask was read as, and fills a short list from a wider search', async () => {
    const clef = stubClassifier((id, question, state) =>
      state.startsWith('Ask:') && question.type === 'choice'
        ? intentAnswers({ role: ['removal-creature', 0.8] })(id, question)
        : { type: 'noul', noul: /Murder/.test(question.instructions) ? 0.95 : 0.2 },
    );
    const result = await retrieve(db, {
      query: 'murder shock',
      limit: 2,
      classifier: clef,
      intentCacheDir: join(cacheDir, 'intent'),
      rerankCacheDir: join(cacheDir, 'rerank'),
    });
    expect(result.filter.roles).toEqual(['removal-creature']);
    // Only Murder carries the role; Shock comes back from the wider search.
    expect(result.widened).toBe(true);
    expect(result.reranked).toBe(true);
    expect(result.hits.map((hit) => [hit.card.name, hit.explain])).toEqual([
      ['Murder', 0.95],
      ['Shock', 0.2],
    ]);
    expect(result.costUsd).toBeGreaterThan(0);
  });

  it('lets the builder’s own filter win over the ask, and skips rerank when told to', async () => {
    const clef = stubClassifier(intentAnswers({ maxMana: ['1', 0.9] }, ['B']));
    const result = await retrieve(db, {
      query: 'murder',
      limit: 5,
      filter: { colors: ['R'], maxManaValue: 3 },
      classifier: clef,
      rerank: false,
      intentCacheDir: cacheDir,
    });
    expect(result.filter).toMatchObject({ colors: ['R'], maxManaValue: 3 });
    expect(result.reranked).toBe(false);
    expect(clef.states).toHaveLength(1);
  });

  it('runs plain and says why when Clef cannot be made', async () => {
    const result = await retrieve(db, {
      query: 'shock',
      limit: 3,
      classifier: () => {
        throw new Error('Clef needs CLOUDFLARE_API_TOKEN');
      },
    });
    expect(result).toMatchObject({ intent: null, reranked: false });
    expect(result.clefError).toMatch(/CLOUDFLARE_API_TOKEN/);
    expect(result.hits[0]?.card.name).toBe('Shock');
  });
});

describe('synergy', () => {
  const tribes = new Map([['Elf', /\b(?:elves|elf(?:e?s)?)\b/]]);

  it('reads tribes, keywords and mechanics, leaving reminder text out', () => {
    const features = cardFeatures(
      {
        name: 'Elf Chief',
        typeLine: 'Creature — Elf',
        subtypes: ['Elf'],
        keywords: ['Lifelink'],
        oracleText:
          'Lifelink (Damage dealt by this creature also causes you to gain that much life.)\n' +
          'Other Elves you control get +1/+1.',
      },
      tribes,
    );
    expect([...features].sort()).toEqual(['Elf', 'kw:Lifelink', 'life gain']);
  });

  it('pairs cards by what they share, rarest first, in the colours allowed', () => {
    const db = poolDbOf([
      fixtureCard({
        name: 'Pridemate',
        typeLine: 'Creature — Cat',
        subtypes: ['Cat'],
        colorIdentity: ['W'],
        oracleText: 'Whenever you gain life, put a +1/+1 counter on this creature.',
      }),
      fixtureCard({
        name: 'Lifelinker',
        typeLine: 'Creature — Bird',
        subtypes: ['Bird'],
        keywords: ['Lifelink'],
        colorIdentity: ['W'],
      }),
      fixtureCard({
        name: 'Cat Friend',
        typeLine: 'Creature — Cat',
        subtypes: ['Cat'],
        colorIdentity: ['W'],
        oracleText: 'You gain 2 life.',
      }),
      fixtureCard({
        name: 'Black Leech',
        typeLine: 'Creature — Leech',
        subtypes: ['Leech'],
        colorIdentity: ['B'],
        oracleText: 'You gain 1 life.',
      }),
      fixtureCard({ name: 'Plain Bird', typeLine: 'Creature — Bird', subtypes: ['Bird'] }),
      ...Array.from({ length: 12 }, (_, index) =>
        fixtureCard({ name: `Filler ${'abcdefghijkl'[index] ?? ''}`, oracleText: 'Draw a card.' }),
      ),
    ]);
    try {
      const index = synergyIndex(db);
      expect(synergyIndex(db)).toBe(index);
      const pridemate = index.cards.find((card) => card.name === 'Pridemate');
      if (pridemate === undefined) throw new Error('no Pridemate');
      const pairs = pairsWellWith(index, pridemate.oracleId);
      expect(pairs.map((pair) => pair.name)).toEqual(['Cat Friend', 'Lifelinker']);
      expect(pairs[0]?.shared).toEqual(['Cat', 'life gain']);
      expect(pairsWellWith(index, pridemate.oracleId, { colors: [] }).map((p) => p.name)).toContain(
        'Black Leech',
      );
    } finally {
      db.close();
    }
  });
});
