/**
 * recall@10 of the deck builder's retrieval on `retrieval.json`, for the plain
 * hybrid search against the Clef steps, with what Clef cost and how long a
 * search took. Run it with `pnpm -C packages/deckbuilder eval`.
 *
 * It needs the real pool (`pnpm cards build --embed`, then `cards tag`) and
 * Clef's credentials (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, in the
 * environment or the repo's `.env`), and is skipped without either. Answers
 * are cached in a fresh directory each run, so the timings are real calls and
 * every run costs the same — a fraction of a cent.
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { cardTags, hasCardTags } from '@mtg-lab/cards';
import { clefFromEnv, type Classifier } from '@mtg-lab/cards/clef';
import { openVecDb } from '@mtg-lab/cards/search';
import { describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from '../src/deck.js';
import { openPool, type CardPool } from '../src/pool.js';
import { deckContext, type DeckContext } from '../src/retrieval/deck.js';
import { retrieve, type RetrieveOptions } from '../src/retrieval/retrieve.js';
import { poolDbPath } from '../src/tools/context.js';
import { deckStats } from '../src/tools/stats.js';

interface Case {
  readonly ask: string;
  readonly expected: readonly string[];
  readonly deck?: { readonly name: string; readonly strategy: string; readonly cards: string[] };
}

const CASES = (
  JSON.parse(readFileSync(join(import.meta.dirname, 'retrieval.json'), 'utf8')) as {
    cases: Case[];
  }
).cases;

const K = 10;

/** Each configuration compared, by what it switches on. */
const CONFIGS: readonly {
  readonly name: string;
  readonly options: Partial<RetrieveOptions>;
  readonly clef: boolean;
}[] = [
  { name: 'plain hybrid', options: {}, clef: false },
  { name: 'intent filter', options: { rerank: false }, clef: true },
  { name: 'rerank only (batch 10)', options: { intent: false, batchSize: 10 }, clef: true },
  { name: 'intent + rerank (batch 10)', options: { batchSize: 10 }, clef: true },
  { name: 'intent + rerank (batch 30)', options: { batchSize: 30 }, clef: true },
];

function tryOrNull<T>(make: () => T): T | null {
  try {
    return make();
  } catch {
    return null;
  }
}

const clef = tryOrNull(() => clefFromEnv());
const dbPath = tryOrNull(() => poolDbPath(process.cwd()));

function buildDeck(pool: CardPool, spec: NonNullable<Case['deck']>): Deck {
  let deck = createDeck(spec.name, { strategy: spec.strategy });
  for (const line of spec.cards) {
    const [, count, name] = /^(\d+) (.+)$/.exec(line) ?? [];
    const card = name === undefined ? undefined : pool.byName(name);
    if (card === undefined) throw new Error(`deck card not in the pool: ${line}`);
    deck = addCard(deck, card, Number(count));
  }
  return deck;
}

describe.skipIf(clef === null || dbPath === null)('retrieval eval', () => {
  it('reports recall@10 per configuration', { timeout: 600_000 }, async () => {
    if (clef === null || dbPath === null) return;
    const db = openVecDb(dbPath, { readOnly: true });
    const pool = openPool(db);
    const cacheRoot = mkdtempSync(join(tmpdir(), 'mtg-lab-eval-'));
    // Count Clef's calls and tokens as they go by.
    let calls = 0;
    let inputTokens = 0;
    const counted: Classifier = {
      async classify(state, questions) {
        const result = await clef.classify(state, questions);
        calls += 1;
        inputTokens += result.usage.inputTokens;
        return result;
      },
    };
    try {
      for (const { expected } of CASES) {
        const missing = expected.filter((name) => pool.byName(name) === undefined);
        expect(missing, 'every expected card is in the pool').toEqual([]);
      }
      const contexts = new Map<string, DeckContext>();
      for (const item of CASES) {
        if (item.deck === undefined) continue;
        const deck = buildDeck(pool, item.deck);
        const ids = deck.main.flatMap((entry) => (entry.oracleId === null ? [] : [entry.oracleId]));
        const tags = hasCardTags(db) ? cardTags(db, ids) : null;
        contexts.set(item.ask, deckContext(deckStats(deck, pool, tags), deck.strategy));
      }

      const lines: string[] = [];
      const table: string[] = [
        '| configuration | recall@10 | Clef cost | calls | mean ms | max ms |',
        '| --- | --- | --- | --- | --- | --- |',
      ];
      for (const [index, config] of CONFIGS.entries()) {
        let recallSum = 0;
        let costUsd = 0;
        const callsBefore = calls;
        const times: number[] = [];
        const perCase: string[] = [];
        for (const item of CASES) {
          const started = performance.now();
          const result = await retrieve(db, {
            query: item.ask,
            limit: K,
            deck: config.clef ? (contexts.get(item.ask) ?? null) : null,
            classifier: config.clef ? counted : null,
            intentCacheDir: join(cacheRoot, String(index), 'intent'),
            rerankCacheDir: join(cacheRoot, String(index), 'rerank'),
            ...config.options,
          });
          times.push(performance.now() - started);
          if (result.clefError !== null) throw new Error(result.clefError);
          costUsd += result.costUsd;
          const top = new Set(result.hits.map((hit) => pool.byId(hit.card.oracleId)?.name));
          const found = item.expected.filter((name) => top.has(name)).length;
          const recall = found / Math.min(K, item.expected.length);
          recallSum += recall;
          perCase.push(`  ${recall.toFixed(2)}  ${item.ask}`);
        }
        const mean = times.reduce((a, b) => a + b, 0) / times.length;
        table.push(
          `| ${config.name} | ${(recallSum / CASES.length).toFixed(3)} | $${costUsd.toFixed(5)} | ` +
            `${String(calls - callsBefore)} | ${mean.toFixed(0)} | ${Math.max(...times).toFixed(0)} |`,
        );
        lines.push(`${config.name}:`, ...perCase);
      }
      console.log(
        [
          ...table,
          '',
          `Clef: ${String(calls)} calls, ${String(inputTokens)} input tokens in all.`,
          '',
          ...lines,
        ].join('\n'),
      );
    } finally {
      db.close();
      rmSync(cacheRoot, { recursive: true, force: true });
    }
  });
});
