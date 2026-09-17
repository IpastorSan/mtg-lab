/**
 * The committed tests, played by the real engine.
 *
 * `data/cards/tests/` is checked in, and until this suite existed nothing played
 * it: `mtg-engine test-cards` can, but only a person running it by hand, and a
 * test that is never run is a claim rather than a check. So this builds the
 * engine — the slow part, the same `cargo build` the prompt test pays for — and
 * plays every committed scenario through the bridge's `run_scenario`, which is
 * the same code path `cards test` and the review loop use.
 *
 * The canary runs first, because it is what makes a failure here meaningful: a
 * scenario cannot fail for a reason the fixtures do not share without the card
 * being involved.
 */

import { join } from 'node:path';

import { beforeAll, afterAll, describe, expect, it } from 'vitest';

import { buildEngineBinary, repoRoot } from '@mtg-lab/engine-client';

import { COMPILED_DIR } from '../cache.js';
import { BridgeRunner, FIXTURE_DIR } from './bridge.js';
import { fixtureCanary, runCanary } from './review.js';
import { TESTS_DIR, listTestFiles } from './scenario.js';

/** A cold `cargo build` is minutes; a warm one is a moment. */
const BUILD_TIMEOUT_MS = 900_000;

const root = repoRoot();

describe('the committed tests', () => {
  let runner: BridgeRunner;

  beforeAll(async () => {
    buildEngineBinary(root);
    runner = await BridgeRunner.start([COMPILED_DIR], [FIXTURE_DIR]);
  }, BUILD_TIMEOUT_MS);

  afterAll(async () => {
    await runner.stop();
  });

  it('are scenarios the engine will read', () => {
    const files = listTestFiles(join(root, TESTS_DIR));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file.error, `${file.path} did not parse`).toBeUndefined();
      expect(file.source?.scenario.card, `${file.path} names no card`).toBeTruthy();
    }
  });

  it('hold on the engine as it is today', async () => {
    const files = listTestFiles(join(root, TESTS_DIR));
    const failures: string[] = [];
    for (const file of files) {
      const scenario = file.source?.scenario;
      if (scenario === undefined) continue;
      const result = await runner.runScenario(scenario);
      if (!result.passed) {
        failures.push(
          `${file.path}: ${result.failures.map((it) => `${it.at} ${it.message}`).join('; ')}`,
        );
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('come with a canary that passes, so a failure here would mean something', async () => {
    expect(await runCanary(runner)).toBeNull();
    expect(fixtureCanary().length).toBeGreaterThan(1);
  }, 60_000);
});
