/**
 * The agent route's ingest half: take the `card.json` files a subagent wrote
 * next to its bundles, and hold them to exactly what the API route holds a
 * model's answer to.
 *
 * Every check is the API route's own function, called in the same order:
 *
 * 1. `ajv` against the committed schema (`cardDefViolations`) — an unknown
 *    `kind` stops here.
 * 2. The card is the bundle's card: `key`, `name`, `printed` and `meta` equal
 *    what the card source and the export say they are. This is the one check
 *    the API route never needs, because there the model only ever writes
 *    `abilities`; here the subagent writes the whole file, so the halves it was
 *    told to copy are compared rather than trusted. The card that is written is
 *    re-assembled from the source either way.
 * 3. `text ⊂ oracle` (`oracleTextViolations`).
 * 4. The engine's `validate_card`, over the bridge.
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
import { join, relative } from 'node:path';

import {
  cardDefViolations,
  schemaBundle,
  type CardDef,
  type Violation,
} from '@mtg-lab/engine-client';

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
import { oracleTextViolations, type CardValidator } from './compiler.js';
import type { CardSource, CompileInput } from './source.js';
import type { CardReview, ScenarioRunner } from './tests/review.js';
import { TestRun, supportVerdict } from './tests/session.js';

/** What ingest made of one card. `rejected` means it never reached the tests. */
export type IngestStatus = 'supported' | 'partial' | 'needs-review' | 'rejected';

export interface IngestedCard {
  /** The card's directory name in the batch, `<slug>--<id8>`. */
  readonly dir: string;
  readonly name: string;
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
export function pendingCards(dir: string, only?: readonly string[]): string[] {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory())
    .filter((name) => existsSync(join(dir, name, CARD_FILE)))
    .filter((name) => only === undefined || only.length === 0 || only.includes(name))
    .sort();
}

/** A checked card, or everything wrong with it. */
export type Checked =
  | { readonly card: CardDef; readonly violations: readonly [] }
  | { readonly card: null; readonly violations: readonly Violation[] };

/**
 * Everything the in-process checks find wrong with one agent-written card.
 *
 * On success the card returned is re-assembled from `input` — the subagent's
 * `abilities`, the source's `printed`, the route's `meta`, and a `support`
 * computed rather than copied — so nothing but the abilities is ever the
 * subagent's word.
 */
export function checkAgentCard(
  parsed: unknown,
  input: CompileInput,
  schemaVersion: number,
): Checked {
  const shape = cardDefViolations(parsed);
  if (shape.length > 0) return { card: null, violations: [...inventedKinds(parsed), ...shape] };
  const written = parsed as CardDef;

  const meta = metaFrom(agentMetaOptions(sourceHash(input), schemaVersion));
  const copied: Violation[] = [];
  if (written.key !== input.oracleId) {
    copied.push({ path: 'key', message: `must be ${JSON.stringify(input.oracleId)}` });
  }
  if (written.name !== input.name) {
    copied.push({ path: 'name', message: `must be ${JSON.stringify(input.name)}` });
  }
  if (!isDeepStrictEqual(written.printed, printedFrom(input))) {
    copied.push({ path: 'printed', message: 'differs from the bundle; copy it unchanged' });
  }
  if (!isDeepStrictEqual(written.meta, meta)) {
    copied.push({
      path: 'meta',
      message:
        written.meta.sourceHash === meta.sourceHash && written.meta.schemaVersion === schemaVersion
          ? `must be ${JSON.stringify(meta)}; copy it unchanged`
          : 'the bundle is stale (the card or the schema changed since it was exported); re-export it',
    });
  }
  const violations = [...copied, ...oracleTextViolations(written.abilities, input.oracleText)];
  if (violations.length > 0) return { card: null, violations };
  return { card: assembleCard(input, written.abilities, meta), violations: [] };
}

/** Every `kind` the schema spells anywhere, for naming an invented one. */
let knownKinds: ReadonlySet<string> | undefined;

/**
 * The `kind`s in a card that the vocabulary has never heard of, by path.
 *
 * `ajv` does report them, but as a `oneOf` miss against every variant at once —
 * a dozen lines per bad `kind`, none of which says "this word is made up". This
 * goes first so the line that names the problem is the one that is read.
 */
export function inventedKinds(value: unknown, path = ''): Violation[] {
  knownKinds ??= new Set(
    [...JSON.stringify(schemaBundle().cardDef).matchAll(/"kind":\{[^{}]*"const":"([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    ),
  );
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => inventedKinds(item, `${path}[${String(index)}]`));
  }
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    const at = path === '' ? key : `${path}.${key}`;
    if (key === 'kind' && typeof inner === 'string' && !knownKinds?.has(inner)) {
      return [{ path: at, message: `${JSON.stringify(inner)} is not a kind in the vocabulary` }];
    }
    return inventedKinds(inner, at);
  });
}

/**
 * Ingest every `card.json` of a batch directory.
 *
 * Never throws for one card: a card that does not parse, does not validate or
 * does not pass its tests is a row in the result with its reasons, and those
 * reasons are written into its bundle.
 *
 * @throws if the engine fails its own fixture canary — then no test result in
 *   the run means anything about a card
 */
export async function ingestDir(dir: string, options: IngestOptions): Promise<IngestedCard[]> {
  const log = options.log ?? ((): void => undefined);
  const results = new Map<string, IngestedCard>();
  const accepted: { dir: string; card: CardDef }[] = [];
  const names = pendingCards(dir, options.only);

  for (const name of names) {
    const { card, violations, label } = await admit(dir, name, options);
    if (card === null) {
      results.set(name, { dir: name, name: label, status: 'rejected', violations, review: null });
      recordFailures(join(dir, name, BUNDLE_FILE), violationLines(violations));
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
      log,
    });
    try {
      if (tests.engineBroken !== null) {
        throw new Error(`${tests.engineBroken}; the cards were written but not tested`);
      }
      const tested = [];
      for (const { dir: name, card } of accepted) {
        const outcome = await tests.test(card);
        tested.push(outcome);
        const status = supportVerdict(outcome.card, outcome.review);
        results.set(name, {
          dir: name,
          name: card.name,
          status,
          violations: [],
          review: outcome.review,
        });
        recordFailures(
          join(dir, name, BUNDLE_FILE),
          status === 'needs-review'
            ? failureLines(
                outcome.review,
                outcome.report === null ? null : relative(options.root, outcome.report),
              )
            : [],
        );
      }
      tests.writeSupport(tested);
    } finally {
      await tests.close();
    }
  }

  return names.flatMap((name) => {
    const result = results.get(name);
    return result === undefined ? [] : [result];
  });
}

/** Parse, find, and check one card: everything short of the tests. */
async function admit(
  dir: string,
  name: string,
  options: IngestOptions,
): Promise<{ card: CardDef | null; violations: readonly Violation[]; label: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, name, CARD_FILE), 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { card: null, violations: [{ path: '', message: `not JSON: ${reason}` }], label: name };
  }

  const claimed = parsed as Partial<CardDef> | null;
  const input =
    (typeof claimed?.key === 'string' ? options.source.get(claimed.key) : null) ??
    (typeof claimed?.name === 'string' ? options.source.get(claimed.name) : null);
  if (input === null || bundleDirName(input.name, input.oracleId) !== name) {
    return {
      card: null,
      violations: [
        {
          path: 'key',
          message: `does not name the card this directory (${name}) was exported for`,
        },
      ],
      label: name,
    };
  }

  const checked = checkAgentCard(parsed, input, options.schemaVersion);
  if (checked.card === null) {
    return { card: null, violations: checked.violations, label: input.name };
  }
  const engine = await options.validator?.validateCard(checked.card);
  if (engine !== undefined && !engine.valid) {
    return { card: null, violations: engine.violations, label: input.name };
  }
  return { card: checked.card, violations: [], label: input.name };
}

function violationLines(violations: readonly Violation[]): string[] {
  return [
    'Rejected before the tests ran. Every problem found, not just the first:',
    '',
    ...violations.map((violation) =>
      violation.path === ''
        ? `- ${violation.message}`
        : `- \`${violation.path}\`: ${violation.message}`,
    ),
  ];
}

/**
 * What a failing test run tells the next pass: each failing scenario, whose
 * fault it was taken to be, what the engine said, and the scenario itself.
 */
function failureLines(review: CardReview, report: string | null): string[] {
  const lines = [
    'It validated, but its generated tests do not hold. The tests are claims the printed card',
    'makes, so find the ability that is wrong; do not change the oracle text.',
    '',
  ];
  for (const failure of review.failures) {
    lines.push(`- **${failure.test}** (\`${failure.kind}\`)`);
    for (const one of failure.failures) lines.push(`  - \`${one.at}\`: ${one.message}`);
    const scenario = review.scenarios.find((tested) => tested.scenario.name === failure.test);
    if (scenario !== undefined) {
      lines.push('', '```json', JSON.stringify(scenario.scenario, null, 2), '```', '');
    }
  }
  if (report !== null) lines.push(`The full report is \`${report}\`.`);
  return lines;
}

/** The cards that keep a batch open: rejected, or tested and found wrong. */
export function failed(results: readonly IngestedCard[]): IngestedCard[] {
  return results.filter(
    (result) => result.status === 'rejected' || result.status === 'needs-review',
  );
}
