/**
 * The fast path, checked against the real schema.
 *
 * Every card it claims to have compiled is put through `cardDefViolations` — the
 * committed JSON Schema the engine exported — because a fast path that writes a
 * card the engine cannot load is worse than no fast path at all: it is a wrong
 * card with `"status": "supported"` on it.
 */

import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { cardDefViolations, schemaBundle, type CardDef } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import { buildBundle } from './bundle.js';
import { CompiledCorpus } from './corpus.js';
import { compileFastPath } from './fastpath.js';
import { seedPool } from './compile.fixtures.js';
import { PoolCardSource } from './source.js';

const SCHEMA_VERSION = schemaBundle().schemaVersion;

describe('compileFastPath', () => {
  let db: DatabaseSync;
  let source: PoolCardSource;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
    source = new PoolCardSource(db);
  });

  afterEach(() => {
    db.close();
  });

  function compile(name: string, corpus: CompiledCorpus | null = null): CardDef | null {
    const input = source.get(name);
    if (input === null) throw new Error(`fixture ${name} is missing`);
    const result = compileFastPath(buildBundle(input, corpus), corpus, SCHEMA_VERSION);
    if (result.card !== null) expect(cardDefViolations(result.card)).toEqual([]);
    return result.card;
  }

  it('compiles Serra Angel out of its two keyword lines', () => {
    const card = compile('Serra Angel');
    expect(card?.abilities).toEqual([
      { kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } },
      { kind: 'keyword', text: 'Vigilance', keyword: { kind: 'vigilance' } },
    ]);
    expect(card?.support.status).toBe('supported');
    expect(card?.meta.compilerVersion).toBe('fastpath');
    // The fast path is not a model, so it names none.
    expect(card?.meta.model).toBeUndefined();
  });

  it('copies the printed half across untouched', () => {
    expect(compile('Serra Angel')?.printed).toMatchObject({
      manaCost: '{3}{W}{W}',
      manaValue: 5,
      power: '4',
      toughness: '4',
      types: ['creature'],
      subtypes: ['Angel'],
    });
  });

  it('gives a basic land no abilities, because the engine grants its own', () => {
    const plains = compile('Plains');
    expect(plains?.abilities).toEqual([]);
    expect(plains?.support.status).toBe('supported');
  });

  it('compiles a vanilla creature', () => {
    expect(compile('Grizzly Bears')?.abilities).toEqual([]);
  });

  it('compiles a bare mana ability', () => {
    expect(compile('Llanowar Elves')?.abilities).toEqual([
      {
        kind: 'activated',
        text: '{T}: Add {G}.',
        costs: [{ kind: 'tap' }],
        effects: [{ kind: 'addMana', mana: '{G}', player: { kind: 'controller' } }],
        isManaAbility: true,
      },
    ]);
  });

  it('refuses a card whose lines it cannot all take', () => {
    const input = source.get('Cloudkin Seer');
    const result = compileFastPath(buildBundle(input!), null, SCHEMA_VERSION);
    expect(result.card).toBeNull();
    // The keyword line was taken and the trigger was not, and the report names
    // the line that stopped it rather than just the card.
    expect(result.blockers).toEqual(['When this creature enters, draw a card.']);
    expect(result.lines.map((line) => line.rule)).toEqual(['keyword', 'none']);
  });

  it('reuses a translation another card already has for the same line', () => {
    const corpus = new CompiledCorpus([seerLike()]);
    const card = compile('Cloudkin Seer', corpus);
    expect(card?.abilities[1]).toMatchObject({ kind: 'triggered', effects: [{ kind: 'draw' }] });
  });

  it('does not lend a card its own translation back', () => {
    // Once a model or an agent has compiled a card, its abilities are in the
    // corpus; taking them back as "known text" would rewrite it as fast path.
    const own = seerLike();
    const key = source.get('Cloudkin Seer')!.oracleId;
    const agent = { ...own.meta, compilerVersion: 'agent-p1-0000' };
    expect(compile('Cloudkin Seer', new CompiledCorpus([{ ...own, key, meta: agent }]))).toBeNull();
    // A hand-written copy of the same card is a translation worth taking.
    expect(compile('Cloudkin Seer', new CompiledCorpus([{ ...own, key }]))).not.toBeNull();
  });

  it('folds the other card out of its own name before matching the text', () => {
    // The corpus card says "Owlbear enters"; the fixture says "this creature
    // enters". They are the same line once each card's name is folded out.
    const corpus = new CompiledCorpus([seerLike('Owlbear', 'When Owlbear enters, draw a card.')]);
    expect(compile('Cloudkin Seer', corpus)?.abilities).toHaveLength(2);
  });
});

/** A compiled enters-the-battlefield draw trigger, for the corpus to lend. */
function seerLike(
  name = 'Card Draw Bird',
  text = 'When this creature enters, draw a card.',
): CardDef {
  return {
    key: `oracle-${name}`,
    name,
    printed: {
      manaValue: 3,
      typeLine: 'Creature — Bird',
      types: ['creature'],
      oracleText: text,
    },
    abilities: [
      {
        kind: 'triggered',
        text,
        on: { kind: 'entersBattlefield', object: { types: ['creature'] } },
        effects: [
          { kind: 'draw', player: { kind: 'controller' }, amount: { kind: 'const', value: 1 } },
        ],
      },
    ],
    support: { status: 'supported' },
    meta: { compilerVersion: 'handwritten', schemaVersion: SCHEMA_VERSION, sourceHash: '' },
  };
}
