/**
 * Role, speed and archetype tags for every pool card, asked of a classifier.
 *
 * One call per card: the card's text is the `state`, and the questions are one
 * yes/no per role in `ROLES` plus a choice for its speed and one for the
 * archetype it fits best. A role whose probability is at least
 * `ROLE_THRESHOLD` becomes a `card_tags` row with `source = 'clef'` and the
 * probability as its confidence; the speed and archetype choices are stored as
 * `speed:<choice>` and `archetype:<choice>` the same way.
 *
 * Answers are cached one file per card under `~/.cache/mtg-lab/tags/`, keyed by
 * a hash of the card's text *and* the questions, so a rerun — or a run after
 * `cards build`, which drops every tag with its card — costs nothing, and
 * rewording a question re-asks only what it changed.
 */

import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { str } from '../db/rows.js';
import { inTransaction } from '../search/build.js';
import { cardDocument } from '../search/embed.js';
import type { Answer, Classifier, Question, Usage } from './clef.js';

/** The `card_tags.source` these tags are written under. */
export const TAG_SOURCE = 'clef';

/** The lowest probability at which a role is kept. */
export const ROLE_THRESHOLD = 0.5;

export const DEFAULT_TAG_CACHE_DIR = join(homedir(), '.cache', 'mtg-lab', 'tags');

/** What each role means, put to the classifier as a yes/no question. */
export const ROLE_QUESTIONS = {
  'removal-creature':
    "Does this card kill, exile, or permanently neutralise an opponent's creature " +
    '(destroy, exile, damage, -X/-X, or stop it attacking and blocking)?',
  'removal-noncreature':
    "Does this card destroy, exile or damage an opponent's artifact, enchantment, " +
    'planeswalker, battle or land?',
  sweeper: 'Does this card destroy, damage or shrink all or each creature at once?',
  counterspell: 'Does this card counter a spell?',
  ramp:
    'Does this card add mana, or put extra lands onto the battlefield, so its controller ' +
    'can cast spells sooner than one land a turn allows?',
  'card-advantage':
    'Does this card draw more than one card over its life, or otherwise give its ' +
    'controller extra cards to play?',
  threat:
    'Is this card a creature or permanent that pressures the opponent and must be ' +
    'answered quickly, or it will win the game?',
  finisher:
    'Is this card a big, expensive top-end threat or effect that ends the game once it ' +
    'resolves?',
  'lifegain-payoff': 'Does this card reward its controller for gaining life?',
  'token-maker': 'Does this card create creature tokens?',
  anthem:
    'Does this card give the creatures its controller controls, as a group, +N/+N or ' +
    'counters, for a turn or for good?',
  'utility-land':
    'Is this card a land with an ability beyond tapping for mana (fetching, becoming a ' +
    'creature, destroying, drawing)?',
  'combat-trick':
    'Is this card an instant-speed effect meant to win a combat: a pump, a first strike, ' +
    'an indestructible or a surprise blocker?',
  protection:
    'Does this card protect its controller’s own creatures or permanents from removal ' +
    '(hexproof, indestructible, ward, protection, or a counter for spells that target them)?',
} as const;

export type Role = keyof typeof ROLE_QUESTIONS;

export const ROLES = Object.keys(ROLE_QUESTIONS) as Role[];

export function isRole(value: string): value is Role {
  return Object.hasOwn(ROLE_QUESTIONS, value);
}

const SPEED_QUESTION: Question = {
  type: 'choice',
  instructions: 'How is this card played?',
  criteria: {
    instant: 'an instant, or a card with flash: it can be played on the opponent’s turn',
    sorcery: 'a sorcery: cast in its controller’s main phase, then gone',
    permanent: 'a creature, artifact, enchantment, planeswalker, battle or land that stays',
  },
};

const ARCHETYPE_QUESTION: Question = {
  type: 'choice',
  instructions: 'Which kind of Standard deck does this card fit best?',
  criteria: {
    aggro: 'aggro: cheap creatures and burn that win fast',
    midrange: 'midrange: efficient threats and answers, wins in the middle turns',
    control: 'control: answers, sweepers and card draw, wins late',
    tempo: 'tempo: cheap evasive threats protected by counters and bounce',
    combo: 'combo: pieces of a synergy that wins out of nowhere',
  },
};

/** Every question asked of every card, keyed by the id its answer comes back under. */
export const TAG_QUESTIONS: Readonly<Record<string, Question>> = {
  ...Object.fromEntries(
    ROLES.map((role) => [role, { type: 'noul', instructions: ROLE_QUESTIONS[role] }]),
  ),
  speed: SPEED_QUESTION,
  archetype: ARCHETYPE_QUESTION,
};

/** One stored tag. */
export interface CardTag {
  readonly tag: string;
  readonly confidence: number;
}

/** The tags a classifier's answers mean, roles first in `ROLES` order. */
export function tagsFromAnswers(answers: Readonly<Record<string, Answer>>): CardTag[] {
  const tags: CardTag[] = [];
  for (const role of ROLES) {
    const answer = answers[role];
    if (answer?.type === 'noul' && answer.noul >= ROLE_THRESHOLD) {
      tags.push({ tag: role, confidence: answer.noul });
    }
  }
  for (const id of ['speed', 'archetype']) {
    const answer = answers[id];
    if (answer?.type === 'choice') {
      tags.push({
        tag: `${id}:${answer.choice}`,
        confidence: answer.probabilities[answer.choice] ?? 0,
      });
    }
  }
  return tags;
}

/** What one cache file holds. */
interface CachedAnswers {
  readonly state: string;
  readonly answers: Readonly<Record<string, Answer>>;
  readonly usage: Usage;
}

export interface TagPoolOptions {
  /**
   * Who answers the questions. A function is called only once a card misses
   * the cache, so a rerun needs no credentials.
   */
  readonly classifier: Classifier | (() => Classifier);
  /** Tag only the first N cards, by name. */
  readonly limit?: number;
  /** Ask again even when the cache has the answer. */
  readonly force?: boolean;
  readonly cacheDir?: string;
  /** Calls in flight at once; the client's own pacing still caps the rate. */
  readonly concurrency?: number;
  /** Progress milestones. Silent by default. */
  readonly log?: (message: string) => void;
}

export interface TagPoolResult {
  readonly cards: number;
  /** Cards the classifier was asked about by this run. */
  readonly asked: number;
  /** Cards answered from the cache. */
  readonly cached: number;
  readonly usage: Usage;
  readonly costUsd: number;
  readonly durationMs: number;
  /** How many cards carry each tag after the run, most common first. */
  readonly tagCounts: Readonly<Record<string, number>>;
}

interface PoolCard {
  readonly oracleId: string;
  readonly state: string;
}

/** Tag the pool's cards, from the cache where it can. */
export async function tagPool(db: DatabaseSync, options: TagPoolOptions): Promise<TagPoolResult> {
  const startedAt = Date.now();
  const cacheDir = options.cacheDir ?? DEFAULT_TAG_CACHE_DIR;
  const log = options.log ?? (() => undefined);
  const questionsHash = sha256(JSON.stringify(TAG_QUESTIONS));

  const source = options.classifier;
  let made: Classifier | undefined;
  const connect = (): Classifier => (typeof source === 'function' ? (made ??= source()) : source);

  const cards = poolCards(db, options.limit);
  const answered = new Map<string, Readonly<Record<string, Answer>>>();
  let asked = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  await mkdir(cacheDir, { recursive: true });
  let next = 0;
  const worker = async () => {
    while (next < cards.length) {
      const card = cards[next++];
      if (card === undefined) break;
      const path = join(cacheDir, `${sha256(`${questionsHash}\n${card.state}`)}.json`);
      const cached = options.force === true ? null : await readCache(path);
      if (cached !== null) {
        answered.set(card.oracleId, cached.answers);
        continue;
      }
      const result = await connect().classify(card.state, TAG_QUESTIONS);
      const entry: CachedAnswers = {
        state: card.state,
        answers: result.answers,
        usage: result.usage,
      };
      await writeFile(path, JSON.stringify(entry));
      answered.set(card.oracleId, result.answers);
      asked += 1;
      inputTokens += result.usage.inputTokens;
      outputTokens += result.usage.outputTokens;
      costUsd += result.costUsd;
      if (asked % 250 === 0) {
        log(`  asked ${String(asked)} · $${costUsd.toFixed(4)} so far`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 8) }, worker));

  writeTags(db, answered);

  const result: TagPoolResult = {
    cards: cards.length,
    asked,
    cached: cards.length - asked,
    usage: { inputTokens, outputTokens },
    costUsd,
    durationMs: Date.now() - startedAt,
    tagCounts: tagCounts(db),
  };
  await appendFile(
    join(cacheDir, 'cost.log'),
    `${JSON.stringify({ at: new Date().toISOString(), ...result, tagCounts: undefined })}\n`,
  );
  return result;
}

/** The cards to tag, by name, each with the text the classifier reads. */
function poolCards(db: DatabaseSync, limit: number | undefined): PoolCard[] {
  const rows = db
    .prepare(
      `SELECT oracle_id, name, type_line, mana_cost, oracle_text FROM cards ORDER BY name
       ${limit === undefined ? '' : 'LIMIT ?'}`,
    )
    .all(...(limit === undefined ? [] : [limit]));
  return rows.map((row) => ({
    oracleId: str(row, 'oracle_id'),
    state: cardDocument({
      name: str(row, 'name'),
      typeLine: str(row, 'type_line'),
      manaCost: str(row, 'mana_cost'),
      oracleText: str(row, 'oracle_text'),
    }),
  }));
}

/** Replace each answered card's `clef` tags with what its answers mean. */
function writeTags(
  db: DatabaseSync,
  answered: ReadonlyMap<string, Readonly<Record<string, Answer>>>,
) {
  const clear = db.prepare('DELETE FROM card_tags WHERE oracle_id = ? AND source = ?');
  const insert = db.prepare(
    'INSERT INTO card_tags (oracle_id, tag, source, confidence) VALUES (?, ?, ?, ?)',
  );
  inTransaction(db, () => {
    for (const [oracleId, answers] of answered) {
      clear.run(oracleId, TAG_SOURCE);
      for (const { tag, confidence } of tagsFromAnswers(answers)) {
        insert.run(oracleId, tag, TAG_SOURCE, confidence);
      }
    }
  });
}

function tagCounts(db: DatabaseSync): Record<string, number> {
  return Object.fromEntries(
    db
      .prepare(
        `SELECT tag, COUNT(*) AS n FROM card_tags WHERE source = ?
         GROUP BY tag ORDER BY n DESC, tag`,
      )
      .all(TAG_SOURCE)
      .map((row) => [str(row, 'tag'), Number(row['n'])]),
  );
}

async function readCache(path: string): Promise<CachedAnswers | null> {
  const body = await readFile(path, 'utf8').catch(() => null);
  if (body === null) return null;
  try {
    return JSON.parse(body) as CachedAnswers;
  } catch {
    return null; // A half-written file is worth asking again, not crashing over.
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
