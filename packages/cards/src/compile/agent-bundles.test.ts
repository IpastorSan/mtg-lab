/**
 * The agent route's export: what a bundle says, that it says it the same way
 * twice, and which cards a run would export.
 *
 * The cards are the fixture pool and the corpus is the engine's own examples,
 * so nothing here depends on `data/cards.sqlite` or on what has been compiled.
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { repoRoot, schemaBundle } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import {
  BUNDLE_FILE,
  CARD_FILE,
  EXAMPLES_FILE,
  FAILURES_HEADING,
  README_FILE,
  TOKENS_FILE,
  VOCABULARY_FILE,
  agentBundleItems,
  exportFiles,
  recordFailures,
  writeAgentBundles,
  type AgentBundleItem,
} from './agent-bundles.js';
import { sourceHash } from './bundle.js';
import { loadCorpus } from './corpus.js';
import { seedPool } from './compile.fixtures.js';
import { PROMPT_DIR, EXAMPLE_DIR, promptVersion } from './prompt.js';
import { runCompile } from './run.js';
import { PoolCardSource } from './source.js';

const SCHEMA_VERSION = schemaBundle().schemaVersion;
const SEER_DIR = 'cloudkin-seer--c4e1f3aa';

describe('the agent bundle export', () => {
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

  /**
   * What a dry run of the fixture deck leaves for the agent route. A fresh
   * corpus each time, because a run grows the one it is given.
   */
  async function items(): Promise<AgentBundleItem[]> {
    const corpus = loadCorpus([join(repoRoot(), EXAMPLE_DIR)], source);
    const outcomes = await runCompile(
      ['Plains', 'Serra Angel', 'Grizzly Bears', 'Llanowar Elves', 'Cloudkin Seer'].map((name) => ({
        name,
        copies: 1,
      })),
      {
        source,
        corpus,
        compiledDir: mkdtempSync(join(tmpdir(), 'mtg-lab-agent-')),
        schemaVersion: SCHEMA_VERSION,
        dryRun: true,
      },
    );
    return agentBundleItems(outcomes, source, corpus);
  }

  it('lists only the cards the fast path cannot take, which is what a dry run prints', async () => {
    const listed = [...exportFiles(await items(), SCHEMA_VERSION, '/batch').keys()];
    expect(listed).toEqual([
      README_FILE,
      VOCABULARY_FILE,
      EXAMPLES_FILE,
      TOKENS_FILE,
      join(SEER_DIR, BUNDLE_FILE),
    ]);
  });

  it('writes the same bytes twice', async () => {
    const first = exportFiles(await items(), SCHEMA_VERSION, '/batch');
    const second = exportFiles(await items(), SCHEMA_VERSION, '/batch');
    expect([...second]).toEqual([...first]);
  });

  it('carries everything the API request carries about the card', async () => {
    const [seer] = await items();
    if (seer === undefined) throw new Error('Cloudkin Seer was not exported');
    const bundle = exportFiles([seer], SCHEMA_VERSION, '/batch').get(join(SEER_DIR, BUNDLE_FILE));

    // The oracle data block, the lines numbered, and MTGA's reading of them.
    expect(bundle).toContain('- mana cost: {2}{U}');
    expect(bundle).toContain('- power/toughness: 2/1');
    expect(bundle).toContain('1. Flying\n2. When this creature enters, draw a card.');
    expect(bundle).toContain('`triggered` (sub 0) — When this creature enters, draw a card.');
    expect(bundle).toContain('- When this creature enters, draw a card.'); // the blocker
    // The shared contract and the agent's own rules.
    expect(bundle).toContain('**Compose, never invent.**');
    expect(bundle).toContain('Always give the `proposal`');
    // The neighbours, as full JSON, and the same ones the API route would pick.
    const shown = seer.bundle.fewShots.map((card) => card.name);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    for (const name of shown) expect(bundle).toContain(`### ${name} — `);
    // The exact file to write, with the meta that is its cache key.
    expect(bundle).toContain(`## Output: \`${SEER_DIR}/${CARD_FILE}\``);
    expect(bundle).toContain(`"compilerVersion": "agent-p${promptVersion()}"`);
    expect(bundle).toContain(`"sourceHash": "${sourceHash(seer.bundle.input)}"`);
    expect(bundle).toContain(`"schemaVersion": ${String(SCHEMA_VERSION)}`);
    expect(bundle).toContain(`pnpm cards ingest /batch --card ${SEER_DIR}`);
  });

  it('writes the vocabulary, the examples and the token catalogue once per directory', async () => {
    const files = exportFiles(await items(), SCHEMA_VERSION, '/batch');
    expect(files.get(VOCABULARY_FILE)).toBe(
      readFileSync(join(PROMPT_DIR, 'vocabulary.md'), 'utf8'),
    );
    expect(files.get(EXAMPLES_FILE)).toContain('## Bake into a Pie');
    expect(files.get(TOKENS_FILE)).toContain(
      '| `token:goblin` | Token Creature — Goblin | R | 1/1 |',
    );
    expect(files.get(README_FILE)).toContain(`- \`${SEER_DIR}/\``);
  });

  it('leaves a card.json alone when a batch is exported again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-lab-batch-'));
    writeAgentBundles(dir, await items(), SCHEMA_VERSION);
    writeFileSync(join(dir, SEER_DIR, CARD_FILE), '{"work": "in progress"}');
    writeAgentBundles(dir, await items(), SCHEMA_VERSION);
    expect(readFileSync(join(dir, SEER_DIR, CARD_FILE), 'utf8')).toBe('{"work": "in progress"}');
    expect(existsSync(join(dir, SEER_DIR, BUNDLE_FILE))).toBe(true);
  });
});

describe('recordFailures', () => {
  it('replaces the last failures rather than piling them up, and drops them when fixed', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'mtg-lab-failures-')), BUNDLE_FILE);
    writeFileSync(path, '# Compile: X\n\nbody\n');

    recordFailures(path, ['- first']);
    recordFailures(path, ['- second']);
    expect(readFileSync(path, 'utf8')).toBe(
      `# Compile: X\n\nbody\n\n${FAILURES_HEADING}\n\n- second\n`,
    );

    recordFailures(path, []);
    expect(readFileSync(path, 'utf8')).toBe('# Compile: X\n\nbody\n');
  });
});
