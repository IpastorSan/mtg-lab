/**
 * `cards gaps` — the vocabulary the DSL is missing, deduplicated into issues.
 *
 * An `unsupported` ability is one line of one card the compiler could not
 * express, and each carries a `proposal` naming the verb it would have needed.
 * Two hundred cards missing `exile` is one thing to build and two hundred things
 * to read, so the gap report folds them by the proposal's name and writes one
 * file per verb into `data/cards/gaps/`, plus a README that is the list a person
 * reads before writing the M4 issue.
 *
 * Committed, because it is the input to a decision rather than a build product:
 * "ward is missing and 43 copies of the Standard starters want it" is a fact
 * about the vocabulary, and a fact worth a diff when it changes.
 *
 * What it is *not* is a count of what to build next. The same verb can be one
 * line of a card nobody plays or the reason a tier-1 deck cannot be played, and
 * the only thing in the repository that knows which is `support.json` — which is
 * why every gap file carries the cards that want it, by name, and why the README
 * sorts by how many copies of the starter decks are waiting on it.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import { COMPILED_DIR, SUPPORT_PATH, readSupport } from '../compile/cache.js';
import { loadCorpus } from '../compile/corpus.js';
import { distinctCards, readDeck } from '../compile/decks.js';
import type { Ability } from '../compile/carddef.js';
import { slugify } from '../compile/text.js';
import { listStarterDecks } from './starters.js';
import { type CliCommand } from './command.js';
import { table } from './render.js';

/** Where the gap reports are committed, relative to the repository root. */
export const GAPS_DIR = 'data/cards/gaps';

const OPTIONS = {
  'dry-run': { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
} as const;

/** One card that wants a piece of vocabulary. */
export interface GapCard {
  readonly name: string;
  readonly key: string;
  /** The oracle line that could not be compiled. */
  readonly text: string;
}

/** One piece of vocabulary the DSL is missing. */
export interface Gap {
  /** The proposal's name — `exile`, `ward` — or the reason when there is none. */
  readonly name: string;
  readonly description: string;
  readonly exampleParams: Record<string, unknown>;
  /** Every oracle line that wanted it, deduplicated, in name order. */
  readonly cards: readonly GapCard[];
  /** The reasons recorded for it, for a gap a model could not name a verb for. */
  readonly reasons: readonly string[];
}

/** The name a gap is filed under: the proposal's, or the reason's own words. */
export function gapName(ability: Ability): string | null {
  if (ability.kind !== 'unsupported') return null;
  const proposal = ability.proposal ?? null;
  if (proposal !== null && proposal.name.trim() !== '') return proposal.name.trim();
  const reason = ability.reason.trim();
  return reason === '' ? null : reason;
}

/** Fold every unsupported ability in these cards into one gap per verb. */
export function collectGaps(cards: readonly CardDef[]): Gap[] {
  const gaps = new Map<
    string,
    {
      description: string;
      exampleParams: Record<string, unknown>;
      cards: Map<string, GapCard>;
      reasons: Set<string>;
    }
  >();

  for (const card of cards) {
    for (const ability of card.abilities) {
      if (ability.kind !== 'unsupported') continue;
      const name = gapName(ability);
      if (name === null) continue;
      const gap = gaps.get(name) ?? {
        description: ability.proposal?.description ?? '',
        exampleParams: ability.proposal?.exampleParams ?? {},
        cards: new Map<string, GapCard>(),
        reasons: new Set<string>(),
      };
      // First description wins: the same proposal from twenty cards reads the
      // same way, and picking one makes the file stable between runs.
      if (gap.description === '' && ability.proposal != null) {
        gap.description = ability.proposal.description;
      }
      if (Object.keys(gap.exampleParams).length === 0 && ability.proposal != null) {
        gap.exampleParams = ability.proposal.exampleParams;
      }
      gap.reasons.add(ability.reason);
      gap.cards.set(`${card.key}:${ability.text}`, {
        name: card.name,
        key: card.key,
        text: ability.text,
      });
      gaps.set(name, gap);
    }
  }

  return [...gaps]
    .map(([name, gap]) => ({
      name,
      description: gap.description,
      exampleParams: gap.exampleParams,
      cards: [...gap.cards.values()].sort((left, right) => left.name.localeCompare(right.name)),
      reasons: [...gap.reasons].sort(),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** How many copies of the starter decks are waiting on each gap. */
export function copiesWaiting(gaps: readonly Gap[], root: string): Map<string, number> {
  const support = readSupport(join(root, SUPPORT_PATH));
  const byName = new Map(Object.values(support).map((entry) => [entry.name, entry] as const));
  const waiting = new Map<string, number>();

  for (const path of listStarterDecks()) {
    for (const card of distinctCards(readDeck(path))) {
      const entry = byName.get(card.name);
      if (entry === undefined || entry.status !== 'partial') continue;
      for (const gap of gaps) {
        if (gap.cards.some((it) => it.name === card.name)) {
          waiting.set(gap.name, (waiting.get(gap.name) ?? 0) + card.copies);
        }
      }
    }
  }
  return waiting;
}

export const gapsCommand: CliCommand = {
  name: 'gaps',
  describe: 'fold every unsupported ability into one file per missing verb [--dry-run] [--json]',

  run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const root = repoRoot();
    const cards = loadCorpus([join(root, COMPILED_DIR)]).cards;
    const gaps = collectGaps(cards);
    const waiting = copiesWaiting(gaps, root);

    const lines = [
      table([
        ['cards compiled', String(cards.length)],
        ['gaps', String(gaps.length)],
      ]),
    ];
    if (gaps.length > 0) {
      lines.push(
        '',
        '  waiting  cards  gap',
        ...[...gaps]
          .sort(
            (left, right) =>
              (waiting.get(right.name) ?? 0) - (waiting.get(left.name) ?? 0) ||
              left.name.localeCompare(right.name),
          )
          .map(
            (gap) =>
              `  ${String(waiting.get(gap.name) ?? 0).padStart(7)}  ${String(gap.cards.length).padStart(5)}  ${gap.name}`,
          ),
      );
    }

    if (values.json) {
      console.log(JSON.stringify(gaps, null, 2));
      return;
    }
    if (values['dry-run']) {
      console.log(lines.join('\n'));
      return;
    }

    const dir = join(root, GAPS_DIR);
    mkdirSync(dir, { recursive: true });
    for (const gap of gaps) {
      writeFileSync(
        join(dir, `${slugify(gap.name)}.json`),
        `${JSON.stringify({ kind: 'vocabulary-gap', ...gap }, null, 2)}\n`,
      );
    }
    for (const stale of staleReports(dir, gaps)) rmSync(stale, { force: true });
    writeFileSync(join(dir, 'README.md'), gapReadme(gaps, waiting));

    lines.push('', `  wrote ${String(gaps.length)} gap file(s) to ${GAPS_DIR}/`);
    console.log(lines.join('\n'));
  },
};

/** Gap files on disk that no gap claims any more, so a fixed verb stops being listed. */
function staleReports(dir: string, gaps: readonly Gap[]): string[] {
  const wanted = new Set(gaps.map((gap) => `${slugify(gap.name)}.json`));
  return gapFiles(dir)
    .filter((name) => !wanted.has(name))
    .map((name) => join(dir, name));
}

function gapFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
}

/** The list a person reads before writing the issue. */
export function gapReadme(gaps: readonly Gap[], waiting: ReadonlyMap<string, number>): string {
  const lines = [
    '# Vocabulary gaps',
    '',
    'One file per verb the DSL does not have, folded out of every `unsupported` ability in',
    '`data/cards/compiled/` by `cards gaps`. The count is how many *copies* of the fifteen',
    'starter decks are waiting on it, which is the only measure of how much it matters:',
    'the same verb can be one line of a card nobody plays or the reason a tier-1 deck cannot',
    'be played.',
    '',
    '| Waiting | Cards | Gap | What it would do |',
    '| --- | --- | --- | --- |',
  ];
  const sorted = [...gaps].sort(
    (left, right) =>
      (waiting.get(right.name) ?? 0) - (waiting.get(left.name) ?? 0) ||
      left.name.localeCompare(right.name),
  );
  for (const gap of sorted) {
    lines.push(
      `| ${String(waiting.get(gap.name) ?? 0)} | ${String(gap.cards.length)} | \`${gap.name}\` | ${
        gap.description.replaceAll('|', '\\|') || gap.reasons.join('; ')
      } |`,
    );
  }
  if (gaps.length === 0) {
    lines.push('| — | — | — | every line of every compiled card is expressible |');
  }
  lines.push('');
  return lines.join('\n');
}

/** Read one committed gap file, for a test or a report that wants it as data. */
export function readGap(path: string): Gap & { readonly kind: string } {
  return JSON.parse(readFileSync(path, 'utf8')) as Gap & { readonly kind: string };
}
