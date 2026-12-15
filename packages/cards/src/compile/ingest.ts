/**
 * The agent route's ingest half: take the `card.json` files a subagent wrote
 * next to its bundles, and hold them to exactly what the API route holds a
 * model's answer to.
 *
 * 1. `ajv` on the file as written, so its fields can be read at all.
 * 2. The card is the bundle's card: `key`, `name`, `printed` and `meta` equal
 *    what the card source and the export say they are. This is the one check
 *    the API route never needs, because there the model only ever writes
 *    `abilities`; here the subagent writes the whole file, so the halves it was
 *    told to copy are compared rather than trusted.
 * 3. The card is re-assembled from the source around the subagent's abilities
 *    and put through `cardViolations` — the API route's own `ajv`,
 *    `text ⊂ oracle` and `validate_card`, in its order.
 *
 * A card that passes is written to `data/cards/compiled/` and then goes through
 * the review session (`tests/session.ts`) with no compiler attached: the same
 * baseline generator, the same `run_scenario`, the same four-way classification,
 * the same `data/cards/tests/` and `data/cards/review/` files. A repair is the
 * subagent's next pass, not a model call, which is why what failed is appended
 * to the card's bundle rather than sent anywhere.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';

import { cardDefViolations, type CardDef, type Violation } from '@mtg-lab/engine-client';

import {
  BUNDLE_FILE,
  CARD_FILE,
  agentMetaOptions,
  bundleDirName,
  recordFailures,
} from './agent-bundles.js';
import { sourceHash } from './bundle.js';
import { COMPILED_DIR, compiledPath, writeCompiled } from './cache.js';
import { assembleCard, metaFrom, printedFrom } from './carddef.js';
import { cardViolations, inventedKinds, violationBullets, type CardValidator } from './compiler.js';
import type { CardSource, CompileInput } from './source.js';
import type { CardReview, ScenarioRunner } from './tests/review.js';
import { TestRun } from './tests/session.js';

/** What ingest made of one card. `rejected` means it never reached the tests. */
export const INGEST_STATUSES = ['supported', 'partial', 'needs-review', 'rejected'] as const;
type IngestStatus = (typeof INGEST_STATUSES)[number];

export interface IngestedCard {
  /** The card's directory name in the batch, `<slug>--<id8>`. */
  readonly dir: string;
  readonly status: IngestStatus;
  /** Why it was rejected; empty when it was not. */
  readonly violations: readonly Violation[];
  /** The test run, when there was one. */
  readonly review: CardReview | null;
}

export interface IngestOptions {
  /** The repository root, absolute: where `data/cards/` is written. */
  readonly root: string;
  readonly source: CardSource;
  readonly schemaVersion: number;
  /** The bridge's `validate_card`. `null` only in a unit test. */
  readonly validator: CardValidator | null;
  /**
   * The scenario runner, asked for only once the accepted cards are on disk —
   * the bridge has to load them before it can play them.
   */
  readonly openRunner: () => Promise<ScenarioRunner>;
  /** Only these card directories; every one with a `card.json` when absent. */
  readonly only?: readonly string[];
  readonly log?: (message: string) => void;
}

/** The card directories of a batch that hold a `card.json`, sorted. */
function pendingCards(dir: string, only?: readonly string[]): string[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .filter((name) => existsSync(join(dir, name, CARD_FILE)))
    .filter((name) => only === undefined || only.length === 0 || only.includes(name))
    .sort();
}

/**
 * Ingest every `card.json` of a batch directory, in directory order.
 *
 * Never throws for one card: a card that does not parse, does not validate or
 * does not pass its tests is a row in the result with its reasons, and those
 * reasons are written into its bundle.
 *
 * @throws if the engine fails its own fixture canary — then no test result in
 *   the run means anything about a card
 */
export async function ingestDir(dir: string, options: IngestOptions): Promise<IngestedCard[]> {
  const names = pendingCards(dir, options.only);
  const results = new Map<string, IngestedCard>();
  const accepted: { dir: string; card: CardDef }[] = [];

  for (const name of names) {
    const { card, violations } = await admit(dir, name, options);
    if (card === null) {
      results.set(name, { dir: name, status: 'rejected', violations, review: null });
      recordFailures(join(dir, name, BUNDLE_FILE), [
        'Rejected before the tests ran. Every problem found, not just the first:',
        '',
        ...violationBullets(violations),
      ]);
      continue;
    }
    writeCompiled(compiledPath(join(options.root, COMPILED_DIR), card.name, card.key), card);
    accepted.push({ dir: name, card });
  }

  if (accepted.length > 0) {
    const tests = await TestRun.open({
      root: options.root,
      source: options.source,
      write: true,
      runner: await options.openRunner(),
      compile: null,
      ...(options.log === undefined ? {} : { log: options.log }),
    });
    try {
      if (tests.engineBroken !== null) {
        throw new Error(`${tests.engineBroken}; the cards were written but not tested`);
      }
      const tested = [];
      for (const { dir: name, card } of accepted) {
        const outcome = await tests.test(card);
        tested.push(outcome);
        const status = outcome.review.status;
        results.set(name, { dir: name, status, violations: [], review: outcome.review });
        recordFailures(
          join(dir, name, BUNDLE_FILE),
          status === 'needs-review' ? [TEST_FAILURE_PREAMBLE, '', outcome.review.markdown] : [],
        );
      }
      tests.writeSupport(tested);
    } finally {
      await tests.close();
    }
  }

  return names.flatMap((name) => results.get(name) ?? []);
}

/** What a failing test run tells the next pass, above the review report itself. */
const TEST_FAILURE_PREAMBLE = [
  'It validated, but its generated tests do not hold. The tests are claims the printed card',
  'makes, so find the ability that is wrong; do not change the oracle text. The review report:',
].join('\n');

/** Parse, find, and check one card: everything short of the tests. */
async function admit(
  dir: string,
  name: string,
  options: IngestOptions,
): Promise<{ card: CardDef | null; violations: readonly Violation[] }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, name, CARD_FILE), 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { card: null, violations: [{ path: '', message: `not JSON: ${reason}` }] };
  }

  const shape = cardDefViolations(parsed);
  if (shape.length > 0) return { card: null, violations: [...inventedKinds(parsed), ...shape] };
  const written = parsed as CardDef;

  const input = options.source.get(written.key) ?? options.source.get(written.name);
  if (input === null || bundleDirName(input.name, input.oracleId) !== name) {
    const message = `does not name the card this directory (${name}) was exported for`;
    return { card: null, violations: [{ path: 'key', message }] };
  }

  // Every problem in one pass, as the API route reports them; the bridge only
  // once the copied fields are right, since it would be judging the wrong card.
  const copied = copyViolations(written, input, options.schemaVersion);
  const card = assembleCard(input, written.abilities, written.meta);
  const violations = [
    ...copied,
    ...(await cardViolations(
      card,
      input.oracleText,
      copied.length === 0 ? options.validator : null,
    )),
  ];
  return violations.length > 0 ? { card: null, violations } : { card, violations: [] };
}

/** The fields the subagent was told to copy, compared with what they must be. */
function copyViolations(written: CardDef, input: CompileInput, schemaVersion: number): Violation[] {
  const meta = metaFrom(agentMetaOptions(sourceHash(input), schemaVersion));
  const violations: Violation[] = [];
  if (written.key !== input.oracleId) {
    violations.push({ path: 'key', message: `must be ${JSON.stringify(input.oracleId)}` });
  }
  if (written.name !== input.name) {
    violations.push({ path: 'name', message: `must be ${JSON.stringify(input.name)}` });
  }
  if (!isDeepStrictEqual(written.printed, printedFrom(input))) {
    violations.push({ path: 'printed', message: 'differs from the bundle; copy it unchanged' });
  }
  if (!isDeepStrictEqual(written.meta, meta)) {
    const stale =
      written.meta.sourceHash !== meta.sourceHash || written.meta.schemaVersion !== schemaVersion;
    violations.push({
      path: 'meta',
      message: stale
        ? 'the bundle is stale (the card or the schema changed since it was exported); re-export it'
        : `must be ${JSON.stringify(meta)}; copy it unchanged`,
    });
  }
  return violations;
}

/** The cards that keep a batch open: rejected, or tested and found wrong. */
export function failed(results: readonly IngestedCard[]): IngestedCard[] {
  return results.filter(
    (result) => result.status === 'rejected' || result.status === 'needs-review',
  );
}
