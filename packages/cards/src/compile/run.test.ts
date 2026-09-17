/**
 * The run loop: which route each card takes, and what a dry run reports.
 *
 * The deck is a real starter deck file read off disk, because that format is
 * what `cards compile --deck` is pointed at and a hand-rolled fixture would not
 * catch it changing. The *cards* are the fixture pool, so the classification
 * does not depend on which Standard is current or on whether this machine has
 * ever run `cards build`.
 */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { repoRoot, schemaBundle } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import { compiledPath, readCompiled } from './cache.js';
import { CompiledCorpus } from './corpus.js';
import { distinctCards, readDeck } from './decks.js';
import { PLAINS, seedPool } from './compile.fixtures.js';
import { runCompile, totalsOf, type Target } from './run.js';
import { PoolCardSource } from './source.js';

const SCHEMA_VERSION = schemaBundle().schemaVersion;

/** One of the fifteen decks the benchmark plays. */
const STARTER = join(repoRoot(), 'data/decks/starters/keep-the-peace.json');

describe('readDeck', () => {
  it('reads a real starter deck into counts and names', () => {
    const deck = readDeck(STARTER);
    expect(deck.name).toBe('Keep The Peace');
    expect(deck.entries).toContainEqual({ copies: 25, name: 'Plains' });
    expect(deck.entries.reduce((sum, entry) => sum + entry.copies, 0)).toBe(60);
  });

  it('folds a deck to its distinct cards, keeping the copies', () => {
    const distinct = distinctCards(readDeck(STARTER));
    expect(distinct).toHaveLength(18);
    expect(distinct.reduce((sum, entry) => sum + entry.copies, 0)).toBe(60);
  });

  it('refuses a line it cannot read rather than compiling a short deck', () => {
    expect(() => readDeck(join(repoRoot(), 'data/decks/starters/README.md'))).toThrow();
  });
});

describe('runCompile', () => {
  let db: DatabaseSync;
  let source: PoolCardSource;
  let dir: string;

  const targets: Target[] = [
    { name: 'Plains', copies: 25 },
    { name: 'Serra Angel', copies: 1 },
    { name: 'Grizzly Bears', copies: 4 },
    { name: 'Llanowar Elves', copies: 4 },
    { name: 'Cloudkin Seer', copies: 4 },
    { name: 'Black Lotus', copies: 1 },
  ];

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
    source = new PoolCardSource(db);
    dir = mkdtempSync(join(tmpdir(), 'mtg-lab-run-'));
  });

  afterEach(() => {
    db.close();
  });

  function options(over: Record<string, unknown> = {}) {
    return {
      source,
      corpus: new CompiledCorpus([]),
      compiledDir: dir,
      schemaVersion: SCHEMA_VERSION,
      ...over,
    };
  }

  it('classifies a dry run without writing anything', async () => {
    const outcomes = await runCompile(targets, options({ dryRun: true }));

    expect(outcomes.map((outcome) => outcome.route)).toEqual([
      'would-fastpath',
      'would-fastpath',
      'would-fastpath',
      'would-fastpath',
      'would-ask',
      'unknown',
    ]);
    expect(readCompiled(compiledPath(dir, 'Plains', PLAINS.oracleId))).toBeNull();
  });

  it('counts the fast path by card and by copy, because a deck plays 25 Plains', async () => {
    const totals = totalsOf(await runCompile(targets, options({ dryRun: true })));
    expect(totals.fastPath).toBe(4);
    expect(totals.fastPathCopies).toBe(34);
    expect(totals.copies).toBe(39);
  });

  it('says which line kept a card off the fast path, and how big its turn is', async () => {
    const [seer] = await runCompile(
      [{ name: 'Cloudkin Seer', copies: 1 }],
      options({ dryRun: true }),
    );
    expect(seer?.blockers).toEqual(['When this creature enters, draw a card.']);
    expect(seer?.promptTokens).toBeGreaterThan(0);
  });

  it('names a card no source knows rather than dropping it', async () => {
    const [lotus] = await runCompile([{ name: 'Black Lotus', copies: 1 }], options());
    expect(lotus?.route).toBe('unknown');
    expect(lotus?.error).toContain('Black Lotus');
  });

  it('writes what the fast path takes, and skips it on the next run', async () => {
    const first = await runCompile(targets, options());
    expect(totalsOf(first).fastPath).toBe(4);
    const serra = first.find((outcome) => outcome.name === 'Serra Angel')?.card;
    expect(readCompiled(compiledPath(dir, 'Serra Angel', serra?.key ?? ''))).toEqual(serra);

    const second = await runCompile(targets, options());
    expect(totalsOf(second).cached).toBe(4);
    expect(totalsOf(second).fastPath).toBe(0);
  });

  it('recompiles under --force even when the file matches', async () => {
    await runCompile(targets, options());
    const forced = await runCompile(targets, options({ force: true }));
    expect(totalsOf(forced).fastPath).toBe(4);
    expect(totalsOf(forced).cached).toBe(0);
  });

  it('lets one card teach the next: the corpus grows as the run goes', async () => {
    // Nothing can compile the Seer's trigger on its own. Hand the run a card
    // that has already had that very line translated, and the Seer is free.
    const corpus = new CompiledCorpus([
      {
        key: 'oracle-owlbear',
        name: 'Owlbear',
        printed: {
          manaValue: 3,
          typeLine: 'Creature — Bird Bear',
          types: ['creature'],
          oracleText: 'When Owlbear enters, draw a card.',
        },
        abilities: [
          {
            kind: 'triggered',
            text: 'When Owlbear enters, draw a card.',
            on: { kind: 'entersBattlefield', object: { types: ['creature'] } },
            effects: [
              {
                kind: 'draw',
                player: { kind: 'controller' },
                amount: { kind: 'const', value: 1 },
              },
            ],
          },
        ],
        support: { status: 'supported' },
        meta: { compilerVersion: 'handwritten', schemaVersion: SCHEMA_VERSION, sourceHash: '' },
      },
    ]);

    const [seer] = await runCompile([{ name: 'Cloudkin Seer', copies: 1 }], options({ corpus }));
    expect(seer?.route).toBe('fastpath');
    expect(seer?.card?.abilities).toHaveLength(2);
  });

  it('reports a card that needs the model as still to do when there is no client', async () => {
    const [seer] = await runCompile([{ name: 'Cloudkin Seer', copies: 1 }], options());
    expect(seer?.route).toBe('would-ask');
    // Not an error: the card is simply still to do, which is what a machine
    // with no credentials should be told.
    expect(seer?.error).toBeNull();
  });
});
