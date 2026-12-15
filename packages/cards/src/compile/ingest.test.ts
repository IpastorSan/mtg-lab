/**
 * The agent route's ingest, against a scripted runner.
 *
 * Each test builds a throwaway repository root holding the committed compiled
 * cards — the baseline generator needs their basics to pay for anything — and
 * exports a real batch into it, so what is checked is the file a subagent would
 * actually be handed and the one it would write back.
 */

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { repoRoot, schemaBundle, type CardDef } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import {
  BUNDLE_FILE,
  CARD_FILE,
  FAILURES_HEADING,
  cardSkeleton,
  writeAgentBundles,
} from './agent-bundles.js';
import { buildBundle, sourceHash } from './bundle.js';
import { COMPILED_DIR, SUPPORT_PATH, readCompiled, readSupport } from './cache.js';
import type { Ability } from './carddef.js';
import { seedPool } from './compile.fixtures.js';
import { loadCorpus } from './corpus.js';
import { failed, ingestDir, type IngestOptions } from './ingest.js';
import { inventedKinds } from './compiler.js';
import { EXAMPLE_DIR } from './prompt.js';
import { PoolCardSource, type CompileInput } from './source.js';
import { FIXTURE_DIR, TOKEN_DIR } from './tests/bridge.js';
import type { ScenarioRunner } from './tests/review.js';
import type { Scenario, ScenarioResult } from './tests/scenario.js';

const SCHEMA_VERSION = schemaBundle().schemaVersion;
const SEER_DIR = 'cloudkin-seer--c4e1f3aa';
const FAILURES = new RegExp(`^${FAILURES_HEADING}$`, 'm');
const SEER_TRIGGER = 'When this creature enters, draw a card.';

/** Passes the canary, and answers every card scenario the way the test says. */
function runner(cardScenario: (scenario: Scenario) => ScenarioResult): ScenarioRunner {
  return {
    runScenario: (scenario) =>
      Promise.resolve(
        scenario.name.startsWith('canary:')
          ? { name: scenario.name, passed: true, failures: [] }
          : cardScenario(scenario),
      ),
  };
}

const allPass = runner((scenario) => ({ name: scenario.name, passed: true, failures: [] }));

const FLYING: Ability = { kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } };

describe('ingestDir', () => {
  let db: DatabaseSync;
  let source: PoolCardSource;
  let root: string;
  let batch: string;
  let seer: CompileInput;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
    source = new PoolCardSource(db);
    root = mkdtempSync(join(tmpdir(), 'mtg-lab-ingest-'));
    cpSync(join(repoRoot(), COMPILED_DIR), join(root, COMPILED_DIR), { recursive: true });
    batch = join(root, 'batch');
    const found = source.get('Cloudkin Seer');
    if (found === null) throw new Error('fixture Cloudkin Seer is missing');
    seer = found;
    writeAgentBundles(
      batch,
      [{ bundle: buildBundle(seer), dirName: SEER_DIR, blockers: [SEER_TRIGGER] }],
      SCHEMA_VERSION,
    );
  });

  afterEach(() => {
    db.close();
  });

  function options(scenarios: ScenarioRunner = allPass): IngestOptions {
    return {
      root,
      source,
      schemaVersion: SCHEMA_VERSION,
      validator: null,
      openRunner: () => Promise.resolve(scenarios),
    };
  }

  /** The skeleton the bundle hands out, with these abilities written in. */
  function write(abilities: readonly unknown[], over: Partial<CardDef> = {}): void {
    const card = { ...cardSkeleton(seer, sourceHash(seer), SCHEMA_VERSION), ...over, abilities };
    writeFileSync(join(batch, SEER_DIR, CARD_FILE), JSON.stringify(card, null, 2));
  }

  const bundleText = (): string => readFileSync(join(batch, SEER_DIR, BUNDLE_FILE), 'utf8');
  const compiled = (): CardDef | null => readCompiled(join(root, COMPILED_DIR, `${SEER_DIR}.json`));

  it('accepts a hand-written card, writes it, its tests and its verdict', async () => {
    // The honest translation: the vocabulary has no way to say "this creature"
    // as the object of a trigger, so that line is a gap with a proposal.
    write([
      FLYING,
      {
        kind: 'unsupported',
        text: SEER_TRIGGER,
        reason: 'no selector for the source itself as the object of a trigger',
        proposal: {
          name: 'self',
          description: 'ObjectSelector field: the source',
          exampleParams: {},
        },
      },
    ]);

    const [result] = await ingestDir(batch, options());

    expect(result?.status).toBe('partial');
    expect(compiled()?.abilities).toHaveLength(2);
    expect(compiled()?.meta.compilerVersion).toMatch(/^agent-p/);
    expect(readSupport(join(root, SUPPORT_PATH))[seer.oracleId]?.status).toBe('partial');
    expect(existsSync(join(root, 'data/cards/tests', `${SEER_DIR}.baseline.test.json`))).toBe(true);
    expect(bundleText()).not.toMatch(FAILURES);
  });

  it('rejects an unknown kind before anything is written, and says so in the bundle', async () => {
    write([FLYING, { kind: 'drawACard', text: SEER_TRIGGER }]);

    const results = await ingestDir(batch, options());

    expect(results[0]?.status).toBe('rejected');
    expect(failed(results)).toHaveLength(1);
    expect(compiled()).toBeNull();
    expect(bundleText()).toContain(`${FAILURES_HEADING}\n\nRejected before the tests ran.`);
    expect(bundleText()).toContain(
      '- `abilities[1].kind`: "drawACard" is not a kind in the vocabulary',
    );
  });

  it('rejects a card whose printed half was edited, or whose text is not on the card', async () => {
    write([{ ...FLYING, text: 'Flying, vigilance' }], {
      printed: { ...cardSkeleton(seer, '', 1).printed, power: '3' },
    });

    const [result] = await ingestDir(batch, options());

    expect(result?.status).toBe('rejected');
    expect(result?.violations.map((violation) => violation.path)).toEqual([
      'printed',
      'abilities[0].text',
    ]);
  });

  it('marks a card whose baseline fails needs-review and appends the failure', async () => {
    // A translation that validates and is wrong: `{}` watches every permanent
    // entering, not this one. The scripted engine says the claim did not hold.
    write([
      FLYING,
      {
        kind: 'triggered',
        text: SEER_TRIGGER,
        on: { kind: 'entersBattlefield', object: {} },
        effects: [
          { kind: 'draw', player: { kind: 'controller' }, amount: { kind: 'const', value: 1 } },
        ],
      },
    ]);
    const engine = runner((scenario) => ({
      name: scenario.name,
      passed: false,
      failures: [{ at: 'expect[0] (handSize)', message: 'expected 1 card in hand, got 3' }],
    }));

    const results = await ingestDir(batch, options(engine));

    expect(results[0]?.status).toBe('needs-review');
    expect(failed(results)).toHaveLength(1);
    expect(readSupport(join(root, SUPPORT_PATH))[seer.oracleId]?.status).toBe('needs-review');
    expect(bundleText()).toMatch(FAILURES);
    expect(bundleText()).toContain('expected 1 card in hand, got 3');
    expect(bundleText()).toContain('classified as: `card-compile-wrong`');

    // Fixed on the next pass: the section goes away again.
    const [again] = await ingestDir(batch, options());
    expect(again?.status).toBe('supported');
    expect(bundleText()).not.toMatch(FAILURES);
  });
});

describe('inventedKinds', () => {
  it('knows every kind the committed cards, examples, fixtures and tokens use', () => {
    const { cards } = loadCorpus(
      [COMPILED_DIR, EXAMPLE_DIR, FIXTURE_DIR, TOKEN_DIR].map((dir) => join(repoRoot(), dir)),
    );
    expect(cards.length).toBeGreaterThan(40);
    expect(cards.flatMap((card) => inventedKinds(card))).toEqual([]);
  });

  it('leaves a proposal alone, because its example is the verb the vocabulary lacks', () => {
    const ability = {
      kind: 'unsupported',
      text: 'Flashback {4}{R}{R}',
      proposal: { name: 'flashback', description: '…', exampleParams: { kind: 'flashback' } },
    };
    expect(inventedKinds({ abilities: [ability] })).toEqual([]);
    expect(inventedKinds({ abilities: [{ kind: 'flashbck' }] })).toHaveLength(1);
  });
});
