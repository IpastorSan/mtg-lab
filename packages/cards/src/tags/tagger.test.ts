import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb } from '../db/schema.js';
import type { Answer, Classification, Classifier, Question } from './clef.js';
import { scoreRoles } from './labels.js';
import { ROLES, TAG_QUESTIONS, tagPool, tagsFromAnswers } from './tagger.js';

/** Answers every card the same way except for the roles its text names, and counts calls. */
function stubClassifier(): Classifier & { readonly states: string[] } {
  const states: string[] = [];
  return {
    states,
    classify(state: string, questions: Readonly<Record<string, Question>>) {
      states.push(state);
      const answers: Record<string, Answer> = {};
      for (const [id, question] of Object.entries(questions)) {
        if (question.type === 'noul') {
          answers[id] = {
            type: 'noul',
            noul: state.includes('Destroy') && id === 'removal-creature' ? 0.93 : 0.02,
          };
        } else {
          const choice = id === 'speed' ? 'instant' : 'control';
          answers[id] = {
            type: 'choice',
            choice,
            probabilities: { [choice]: 0.8 },
            confidence: 0.7,
          };
        }
      }
      const result: Classification = {
        answers,
        usage: { inputTokens: 1000, outputTokens: 0 },
        costUsd: 0.000038,
      };
      return Promise.resolve(result);
    },
  };
}

function insertCard(name: string, oracleText: string): void {
  db.prepare(
    `INSERT INTO cards (oracle_id, name, mana_cost, type_line, oracle_text, scryfall_id)
     VALUES (?, ?, '{1}{B}', 'Instant', ?, ?)`,
  ).run(`id-${name}`, name, oracleText, `scry-${name}`);
}

function tagsOf(name: string): Record<string, number> {
  return Object.fromEntries(
    db
      .prepare(
        `SELECT tag, confidence FROM card_tags WHERE oracle_id = ? AND source = 'clef' ORDER BY tag`,
      )
      .all(`id-${name}`)
      .map((row) => [String(row['tag']), Number(row['confidence'])]),
  );
}

let db: DatabaseSync;
let cacheDir: string;

beforeEach(() => {
  db = openPoolDb(':memory:');
  migrate(db);
  insertCard('Murder', 'Destroy target creature.');
  insertCard('Opt', 'Scry 1. Draw a card.');
  insertCard('Zap', 'Zap deals 1 damage to any target.');
  cacheDir = mkdtempSync(join(tmpdir(), 'mtg-tags-'));
});

afterEach(() => {
  db.close();
});

describe('TAG_QUESTIONS', () => {
  it('asks one yes/no per role and a choice for speed and archetype, within Clef’s 64', () => {
    const ids = Object.keys(TAG_QUESTIONS);
    expect(ids).toEqual([...ROLES, 'speed', 'archetype']);
    expect(ids.length).toBeLessThanOrEqual(64);
    expect(TAG_QUESTIONS['speed']?.type).toBe('choice');
  });
});

describe('tagsFromAnswers', () => {
  it('keeps roles at or above one half, with their probability, and the two choices', () => {
    const tags = tagsFromAnswers({
      sweeper: { type: 'noul', noul: 0.5 },
      ramp: { type: 'noul', noul: 0.49 },
      speed: {
        type: 'choice',
        choice: 'sorcery',
        probabilities: { sorcery: 0.9, instant: 0.1 },
        confidence: 0.8,
      },
    });
    expect(tags).toEqual([
      { tag: 'sweeper', confidence: 0.5 },
      { tag: 'speed:sorcery', confidence: 0.9 },
    ]);
  });
});

describe('tagPool', () => {
  it('asks once per card with its text, stores the tags, and prices the run', async () => {
    const clef = stubClassifier();
    const result = await tagPool(db, { classifier: clef, cacheDir });

    expect(clef.states).toHaveLength(3);
    expect(clef.states).toContain('Murder. Instant. {1}{B}. Destroy target creature.');
    expect(tagsOf('Murder')).toEqual({
      'archetype:control': 0.8,
      'removal-creature': 0.93,
      'speed:instant': 0.8,
    });
    expect(tagsOf('Opt')).not.toHaveProperty('removal-creature');
    expect(result).toMatchObject({ cards: 3, asked: 3, cached: 0 });
    expect(result.usage.inputTokens).toBe(3000);
    expect(result.costUsd).toBeCloseTo(0.000114);
    expect(result.tagCounts).toMatchObject({ 'removal-creature': 1, 'speed:instant': 3 });
    expect(readFileSync(join(cacheDir, 'cost.log'), 'utf8')).toMatch(/"asked":3/);
  });

  it('answers a rerun from the cache without asking or needing credentials', async () => {
    await tagPool(db, { classifier: stubClassifier(), cacheDir });
    db.exec('DELETE FROM card_tags'); // what a `cards build` does to them

    const result = await tagPool(db, {
      classifier: () => {
        throw new Error('no credentials');
      },
      cacheDir,
    });
    expect(result).toMatchObject({ asked: 0, cached: 3, costUsd: 0 });
    expect(tagsOf('Murder')).toHaveProperty('removal-creature');
  });

  it('asks again when forced, and only the first N cards by name with a limit', async () => {
    await tagPool(db, { classifier: stubClassifier(), cacheDir });
    const clef = stubClassifier();
    const result = await tagPool(db, { classifier: clef, cacheDir, force: true, limit: 2 });
    expect(result).toMatchObject({ cards: 2, asked: 2 });
    expect(clef.states.map((state) => state.split('.')[0]).sort()).toEqual(['Murder', 'Opt']);
  });

  it('replaces a card’s earlier clef tags and leaves other sources alone', async () => {
    db.prepare(
      "INSERT INTO card_tags (oracle_id, tag, source) VALUES ('id-Opt', 'sweeper', 'clef')",
    ).run();
    db.prepare(
      "INSERT INTO card_tags (oracle_id, tag, source) VALUES ('id-Opt', 'cantrip', 'human')",
    ).run();
    await tagPool(db, { classifier: stubClassifier(), cacheDir });
    expect(tagsOf('Opt')).not.toHaveProperty('sweeper');
    const human = db.prepare("SELECT tag FROM card_tags WHERE source = 'human'").all();
    expect(human).toEqual([{ tag: 'cantrip' }]);
  });
});

describe('scoreRoles', () => {
  it('scores precision and recall per role and names the false positives', () => {
    const predicted = new Map([
      ['Murder', new Set(['removal-creature'])],
      ['Opt', new Set(['removal-creature', 'card-advantage'])],
    ]);
    const scores = scoreRoles(predicted, {
      Murder: ['removal-creature'],
      Opt: [],
      Negate: ['counterspell'],
    });
    expect(scores.find((score) => score.role === 'removal-creature')).toMatchObject({
      predicted: 2,
      correct: 1,
      labelled: 1,
      precision: 0.5,
      recall: 1,
      falsePositives: ['Opt'],
    });
    expect(scores.find((score) => score.role === 'counterspell')).toMatchObject({
      precision: null,
      recall: 0,
    });
  });
});
