/**
 * The naming scheme, which is the one thing about a test file the engine
 * depends on: `mtg-engine test-cards` reads every `*.test.json` in a directory
 * as one scenario, so provenance has to live where a scenario cannot see it.
 * The name is that place, and these are the three things that makes it: a name
 * parses back to what wrote it, a human file is never in the reach of a
 * rewrite, and the prune removes only what this package wrote.
 */

import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  generatedTestPaths,
  parseTestFileName,
  pruneTests,
  testFileName,
  testPath,
  writeScenario,
} from './scenario.js';

const ID = '4b7ac066-e5c7-43e6-9e7e-2739b24a905d';

describe('testFileName', () => {
  it('names a test after the card file it belongs to', () => {
    expect(testFileName('Serra Angel', ID, 'baseline')).toBe(
      'serra-angel--4b7ac066.baseline.test.json',
    );
  });

  it('numbers everything after the first scenario of a source', () => {
    expect(testFileName('Serra Angel', ID, 'llm', 2)).toBe('serra-angel--4b7ac066.llm-2.test.json');
    expect(testFileName('Serra Angel', ID, 'llm', 1)).toBe('serra-angel--4b7ac066.llm.test.json');
  });

  it('is readable back as what wrote it', () => {
    expect(parseTestFileName('serra-angel--4b7ac066.human.test.json')).toEqual({
      slug: 'serra-angel',
      id: '4b7ac066',
      source: 'human',
      index: 1,
    });
    expect(parseTestFileName('shock--a9d288b8.baseline-3.test.json')).toEqual({
      slug: 'shock',
      id: 'a9d288b8',
      source: 'baseline',
      index: 3,
    });
  });

  it('refuses a name that is not one of ours, so a stray file is not a test', () => {
    for (const name of ['notes.json', 'shock.test.json', 'shock--a9d288b8.weird.test.json']) {
      expect(parseTestFileName(name)).toBeNull();
    }
  });
});

describe('writing and pruning', () => {
  it('leaves a human file alone however many times the generator runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-tests-'));
    const human = testPath(dir, 'Serra Angel', ID, 'human');
    writeFileSync(human, '{}\n');

    // Two scenarios from the generator, and then one: the second file goes, and
    // the human one was never a candidate for either write or prune.
    const first = generatedTestPaths(dir, 'Serra Angel', ID, 'baseline', 2);
    for (const path of first) writeScenario(path, { name: path, setup: { players: [{}, {}] } });
    expect(readdirSync(dir).sort()).toHaveLength(3);

    expect(pruneTests(dir, 'Serra Angel', ID, 'baseline', 1)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual([
      'serra-angel--4b7ac066.baseline.test.json',
      'serra-angel--4b7ac066.human.test.json',
    ]);
  });

  it('rewrites a generated scenario byte for byte the same way twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mtg-tests-'));
    const path = testPath(dir, 'Shock', ID, 'baseline');
    const scenario = { name: 'Shock resolves', setup: { players: [{}, {}] } };
    writeScenario(path, scenario);
    const first = readdirSync(dir);
    writeScenario(path, scenario);
    expect(readdirSync(dir)).toEqual(first);
  });
});
