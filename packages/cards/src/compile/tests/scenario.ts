/**
 * The scenario DSL, as TypeScript sees it, and where a card's tests live on disk.
 *
 * A test in this repository is **plain data**, not a function: `carddsl::Scenario`
 * in Rust, run by `engine::testing::run_scenario`, reachable from here over the
 * bridge's `run_scenario` method or from the shell as `mtg-engine test-cards`.
 * That is what makes a test something the compiler can write, a human can read
 * in a diff, and the engine can refuse when it is malformed.
 *
 * The types below are hand-written, and they are the one payload in the
 * workspace that is: `mtg-engine schema` exports the four schemas the contract
 * is versioned on, and the scenario one is not among them, so there is nothing
 * to generate from yet. `scenario.test.ts` keeps them honest against the Rust
 * source by reading `engine/crates/carddsl/src/scenario.rs` and checking that
 * every `kind` this file can spell is one that file declares — the same trick
 * the prompt test plays on the vocabulary.
 *
 * # One scenario per file, and the file name says who wrote it
 *
 * `mtg-engine test-cards` reads a directory of `*.test.json`, one `Scenario` per
 * file, and its serde type denies unknown fields — so a `source` key inside the
 * file would make the engine refuse its own tests. Provenance therefore rides in
 * the name, `<slug>--<oracleId8>.<source>[<n>].test.json`, where it costs
 * nothing: `data/cards/tests/serra-angel--4b7ac066.baseline.test.json` is a
 * scenario the baseline generator wrote, `.llm` one a model wrote and `.human`
 * one a person did. A card with three model-written scenarios has three files,
 * and each of them is a scenario `test-cards` can run and this package can
 * diff.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { compiledFileName } from '../cache.js';

/** Where per-card scenarios are committed, relative to the repository root. */
export const TESTS_DIR = 'data/cards/tests';

/** Where the failure reports the review loop writes are committed. */
export const REVIEW_DIR = 'data/cards/review';

/** Who wrote a scenario. `human` is the only one nobody overwrites. */
export type ScenarioSource = 'baseline' | 'llm' | 'human';

/** The sources a generator may write; `human` is not one of them. */
export type GeneratedSource = Exclude<ScenarioSource, 'human'>;

/** One card placed somewhere before the game starts. */
export interface CardPlacement {
  /** The card key, e.g. an oracle id or `token:food`. */
  readonly card: string;
  /** A name the steps and expectations refer to it by. */
  readonly label?: string;
  readonly tapped?: boolean;
  readonly summoningSick?: boolean;
  readonly token?: boolean;
  readonly counters?: readonly CounterPlacement[];
  readonly attachedTo?: string;
}

/** Counters a placed card starts with. */
export interface CounterPlacement {
  readonly counter: string;
  readonly count: number;
}

/** One player's half of the board. */
export interface PlayerSetup {
  readonly life?: number;
  readonly hand?: readonly CardPlacement[];
  readonly battlefield?: readonly CardPlacement[];
  readonly graveyard?: readonly CardPlacement[];
  readonly library?: readonly CardPlacement[];
}

/** The steps of a turn a scenario can name. */
export type Phase =
  | 'untap'
  | 'upkeep'
  | 'draw'
  | 'precombatMain'
  | 'beginningOfCombat'
  | 'declareAttackers'
  | 'declareBlockers'
  | 'firstStrikeDamage'
  | 'combatDamage'
  | 'endOfCombat'
  | 'postcombatMain'
  | 'endStep'
  | 'cleanup';

/** The board a scenario starts from. */
export interface Setup {
  readonly turn?: number;
  readonly active?: number;
  readonly phase?: Phase;
  readonly players: readonly PlayerSetup[];
}

/** Cast a spell from hand, letting the auto-tapper pay for it. */
export interface CastStep {
  readonly kind: 'cast';
  readonly card: string;
  /** For a modal spell, the modes to choose, counting from 0. */
  readonly modes?: readonly number[];
  readonly targets?: readonly string[];
  readonly x?: number;
  readonly kicked?: boolean;
}

/** Activate an ability of a permanent. */
export interface ActivateStep {
  readonly kind: 'activate';
  readonly card: string;
  /** Which of the card's abilities, counting from 0. */
  readonly ability: number;
  /** For a modal ability, the modes to choose, counting from 0. */
  readonly modes?: readonly number[];
  readonly targets?: readonly string[];
}

/** One share of a divided damage assignment. */
export interface DamageShare {
  readonly object: string;
  readonly amount: number;
}

/** One move a scenario makes. */
export type Step =
  | CastStep
  | ActivateStep
  | { readonly kind: 'playLand'; readonly card: string }
  | { readonly kind: 'pass' }
  | { readonly kind: 'passUntil'; readonly phase: Phase }
  | {
      readonly kind: 'attack';
      readonly attackers?: readonly { readonly attacker: string; readonly defender: number }[];
    }
  | {
      readonly kind: 'block';
      readonly blocks?: readonly { readonly blocker: string; readonly attacker: string }[];
    }
  | {
      readonly kind: 'decide';
      readonly decision: string;
      readonly ids?: readonly string[];
      readonly option?: string;
      readonly yes?: boolean;
      readonly value?: number;
      readonly assign?: readonly DamageShare[];
    }
  | { readonly kind: 'resolveStack' }
  | { readonly kind: 'endTurn' };

/** Something that should be true once the steps have run. */
export type Expectation =
  | { readonly kind: 'zone'; readonly card: string; readonly zone?: string }
  | { readonly kind: 'life'; readonly player: number; readonly value: number }
  | {
      readonly kind: 'pt';
      readonly card: string;
      readonly power: number;
      readonly toughness: number;
    }
  | {
      readonly kind: 'counters';
      readonly card: string;
      readonly counter: string;
      readonly count: number;
    }
  | { readonly kind: 'tapped'; readonly card: string; readonly tapped: boolean }
  | {
      readonly kind: 'hasKeyword';
      readonly card: string;
      readonly keyword: { readonly kind: string } & Record<string, unknown>;
      readonly has?: boolean;
    }
  | {
      readonly kind: 'tokens';
      readonly player: number;
      readonly token?: string;
      readonly count: number;
    }
  | { readonly kind: 'handSize'; readonly player: number; readonly count: number }
  | { readonly kind: 'stackEmpty' }
  | { readonly kind: 'winner'; readonly player?: number }
  | { readonly kind: 'canAttack'; readonly card: string; readonly can: boolean }
  | {
      readonly kind: 'canBlock';
      readonly card: string;
      readonly attacker: string;
      readonly can: boolean;
    }
  | { readonly kind: 'legalTargets'; readonly targets: readonly string[] };

/** One test: a board, the moves played on it, and what should then be true. */
export interface Scenario {
  readonly name: string;
  /** The key of the card under test; absent for a rules test. */
  readonly card?: string;
  readonly setup: Setup;
  readonly steps?: readonly Step[];
  readonly expect?: readonly Expectation[];
}

/** One thing that went wrong, and where. */
export interface ScenarioFailure {
  /** `setup`, `steps[2] (cast)` or `expect[0] (life)`. */
  readonly at: string;
  readonly message: string;
}

/** What running one scenario came to. */
export interface ScenarioResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly ScenarioFailure[];
}

/** A scenario and who wrote it. */
export interface SourcedScenario {
  readonly source: ScenarioSource;
  readonly index: number;
  readonly scenario: Scenario;
}

/** The three parts a test file name carries. */
interface TestName {
  /** The slug of the card's name, as `compiledFileName` writes it. */
  readonly slug: string;
  /** The first eight characters of the oracle id. */
  readonly id: string;
  readonly source: ScenarioSource;
  /** 1 for the first scenario of a card from this source. */
  readonly index: number;
}

/** The suffix every scenario file carries, as the engine's own `test-cards` wants. */
const SUFFIX = '.test.json';

const SOURCES: readonly ScenarioSource[] = ['baseline', 'llm', 'human'];

/**
 * `<slug>--<oracleId8>.<source>[<n>].test.json`.
 *
 * The first part is exactly the compiled card's own file name, minus `.json`,
 * so a card and its tests sort next to each other; `n` is left off the first
 * scenario of a source so the common case has no number in it.
 */
export function testFileName(
  name: string,
  oracleId: string,
  source: ScenarioSource,
  index = 1,
): string {
  const stem = compiledFileName(name, oracleId).replace(/\.json$/, '');
  const nth = index <= 1 ? '' : `-${String(index)}`;
  return `${stem}.${source}${nth}${SUFFIX}`;
}

/** Where one scenario file belongs, under `dir`. */
export function testPath(
  dir: string,
  name: string,
  oracleId: string,
  source: ScenarioSource,
  index = 1,
): string {
  return join(dir, testFileName(name, oracleId, source, index));
}

/** The three parts of a test file name, or `null` when it is not one. */
export function parseTestFileName(fileName: string): TestName | null {
  if (!fileName.endsWith(SUFFIX)) return null;
  const [stem, ...rest] = fileName.slice(0, -SUFFIX.length).split('.');
  if (stem === undefined || rest.length !== 1) return null;
  const [slug = '', id = ''] = stem.split('--');
  if (slug === '' || id === '') return null;

  // `llm-2` is the second model-written scenario; the source is what is left
  // when the ordinal comes off, and an unrecognised one is not a generated file.
  const [word = '', ordinal] = (rest[0] ?? '').split('-');
  if (!SOURCES.includes(word as ScenarioSource)) return null;
  return {
    slug,
    id,
    source: word as ScenarioSource,
    index: ordinal === undefined ? 1 : Number(ordinal),
  };
}

/** A test file on disk, and what reading it came to. */
export interface TestFile {
  readonly path: string;
  readonly name: TestName;
  /** Set when the file is not a readable scenario; `scenario` is then absent. */
  readonly error?: string;
  readonly source?: SourcedScenario;
}

/**
 * Read one scenario file.
 *
 * A file that will not parse is returned as an error rather than thrown on: the
 * review loop's job is to report on every card in a deck, and one unreadable
 * file in `data/cards/tests/` should not stop it.
 */
export function readTestFile(path: string, fileName: string): TestFile {
  const name = parseTestFileName(fileName);
  if (name === null) {
    return {
      path,
      name: { slug: '', id: '', source: 'human', index: 1 },
      error: 'not a test file name',
    };
  }
  try {
    const scenario = JSON.parse(readFileSync(path, 'utf8')) as Scenario;
    return { path, name, source: { source: name.source, index: name.index, scenario } };
  } catch (error) {
    return { path, name, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Every scenario file in a directory, in name order. */
export function listTestFiles(dir: string): TestFile[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => parseTestFileName(name) !== null);
  } catch {
    return [];
  }
  names.sort();
  return names.map((name) => readTestFile(join(dir, name), name));
}

/** Two-space JSON with a trailing newline, as every committed file here is. */
export function writeScenario(path: string, scenario: Scenario): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(scenario, null, 2)}\n`);
}

/**
 * Every generated file for one card, and nothing hand-written.
 *
 * The generator's half of "append, never overwrite a human test": a file whose
 * name marks it `human` is not in this list and cannot be reached by a rewrite.
 */
export function generatedTestPaths(
  dir: string,
  name: string,
  oracleId: string,
  source: GeneratedSource,
  count: number,
): string[] {
  return Array.from({ length: count }, (_unused, index) =>
    testPath(dir, name, oracleId, source, index + 1),
  );
}

/**
 * Delete the generated files of one card beyond `keep`, and say how many went.
 *
 * Generated tests are derived data: a compile that no longer produces the third
 * scenario must not leave the old third scenario behind to fail forever. Only
 * files this package wrote are ever removed, which is why the source has to be
 * a {@link GeneratedSource}.
 */
export function pruneTests(
  dir: string,
  name: string,
  oracleId: string,
  source: GeneratedSource,
  keep: number,
): number {
  let removed = 0;
  for (let index = keep + 1; index <= keep + 64; index += 1) {
    const path = testPath(dir, name, oracleId, source, index);
    try {
      rmSync(path);
      removed += 1;
    } catch {
      break;
    }
  }
  return removed;
}

/** The compiled card's own file name for the same card, for the review report. */
export function compiledSibling(name: string, oracleId: string): string {
  return compiledFileName(name, oracleId);
}
