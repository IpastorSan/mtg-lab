/**
 * `cards coverage` — how much of a deck the engine can actually play.
 *
 * The question the compiler leaves open: a run says which cards it compiled, and
 * this says what that is worth to a *deck*. Counted by card and by copy, because
 * the two disagree by design — a deck plays four copies of a card it cannot play
 * and one of the card it is built around — and by the four verdicts
 * `docs/plan.md` names, because they mean different things:
 *
 * - `supported`: the engine can play it.
 * - `partial`: it loads and it plays, and at least one line of it does nothing.
 * - `needs-review`: it compiled, and its own generated tests say it does not
 *   behave. This is the one that must not read as playable.
 * - nothing on file: the compiler has never seen it.
 *
 * The per-ability breakdown at the end is what `cards gaps` is built from: every
 * reason a card came out `partial`, weighted by copies, so the deck's own worst
 * vocabulary gap is the first line of the report.
 */

import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { readSupport, type SupportEntry } from '../compile/cache.js';
import { SUPPORT_PATH } from '../compile/cache.js';
import { distinctCards, readDeck, type DeckEntry } from '../compile/decks.js';
import { repoRoot } from '@mtg-lab/engine-client';

import { listStandardStarters, listStarterDecks } from './starters.js';
import { type CliCommand } from './command.js';
import { percent, preview, table } from './render.js';

const OPTIONS = {
  deck: { type: 'string', multiple: true },
  starters: { type: 'boolean', default: false },
  standard: { type: 'boolean', default: false },
  json: { type: 'boolean', default: false },
  detail: { type: 'boolean', default: false },
} as const;

const VERDICT_NOTE =
  'A card is supported, partial, needs-review or absent; only supported and partial play.';

/** What one deck came to. */
interface DeckCoverage {
  readonly deck: string;
  readonly cards: number;
  readonly copies: number;
  readonly supported: number;
  readonly partial: number;
  readonly needsReview: number;
  readonly missing: number;
  /** Copies of cards the engine can play at all (supported or partial). */
  readonly playableCopies: number;
  /** Copies of cards nothing is wrong with. */
  readonly supportedCopies: number;
  readonly partialCards: readonly DeckEntry[];
  readonly reviewCards: readonly DeckEntry[];
  readonly missingCards: readonly DeckEntry[];
  /** Reason → how many copies of the deck carry it. */
  readonly reasons: readonly { readonly reason: string; readonly copies: number }[];
}

export const coverageCommand: CliCommand = {
  name: 'coverage',
  describe:
    'how much of a deck the engine can play [--deck <file> …] [--starters] [--detail] [--json]',

  run(argv) {
    const { values } = parseArgs({ args: [...argv], options: OPTIONS });
    const paths = values.standard
      ? listStandardStarters()
      : values.starters
        ? listStarterDecks()
        : (values.deck ?? []);
    if (paths.length === 0) throw new Error('give --deck <file>, --standard or --starters');

    const support = readSupport(join(repoRoot(), SUPPORT_PATH));
    const byName = new Map<string, SupportEntry>(
      Object.values(support).map((entry) => [entry.name, entry]),
    );
    const reports = paths.map((path) => cover(path, byName));

    if (values.json) {
      console.log(JSON.stringify(reports, null, 2));
      return;
    }

    const lines: string[] = [];
    for (const report of reports) {
      lines.push(`# ${report.deck}`, '', ...deckLines(report));
      if (values.detail || reports.length === 1) lines.push('', ...detailLines(report));
    }
    if (values.detail || reports.length === 1) lines.push('', VERDICT_NOTE);
    console.log(lines.join('\n'));
  },
};

/** The two numbers a deck is judged on, and the breakdown behind them. */
function deckLines(report: DeckCoverage): string[] {
  const rows: [string, string][] = [
    [
      'copies playable',
      `${String(report.playableCopies)}/${String(report.copies)} (${percent(report.playableCopies, report.copies)})`,
    ],
    [
      'copies fully supported',
      `${String(report.supportedCopies)}/${String(report.copies)} (${percent(report.supportedCopies, report.copies)})`,
    ],
    [
      'cards supported',
      `${String(report.supported)}/${String(report.cards)} (${percent(report.supported, report.cards)})`,
    ],
    ['partial', String(report.partial)],
    ['needs review', String(report.needsReview)],
    ['not compiled', String(report.missing)],
  ];
  return [table(rows)];
}

/** What a reader does next: the cards, grouped by what is wrong with them. */
function detailLines(report: DeckCoverage): string[] {
  const lines: string[] = [];
  if (report.needsReview > 0) {
    lines.push(
      '',
      preview(
        'Needs review (compiled, but its own tests fail)',
        report.reviewCards.map((card) => `${card.name} ×${String(card.copies)}`),
      ),
    );
  }
  if (report.partialCards.length > 0) {
    lines.push(
      '',
      preview(
        'Partial (loads and plays, with lines the DSL cannot express)',
        report.partialCards.map((card) => `${card.name} ×${String(card.copies)}`),
      ),
    );
  }
  if (report.reasons.length > 0) {
    lines.push(
      '',
      preview(
        'Missing vocabulary, by copies in the deck',
        report.reasons.map((reason) => `${reason.reason} (${String(reason.copies)})`),
      ),
    );
  }
  if (report.missingCards.length > 0) {
    lines.push(
      '',
      preview(
        'Not compiled yet',
        report.missingCards.map((card) => `${card.name} ×${String(card.copies)}`),
      ),
    );
  }
  return lines;
}

/** Count one deck against the support index. */
export function cover(path: string, byName: ReadonlyMap<string, SupportEntry>): DeckCoverage {
  const deck = readDeck(path);
  const cards = distinctCards(deck);
  const copies = cards.reduce((sum, card) => sum + card.copies, 0);

  const verdict = (card: DeckEntry): SupportEntry | undefined => byName.get(card.name);
  const sum = (filter: (entry: SupportEntry | undefined) => boolean): number =>
    cards.filter((card) => filter(verdict(card))).reduce((total, card) => total + card.copies, 0);

  const reasons = new Map<string, number>();
  for (const card of cards) {
    for (const reason of verdict(card)?.reasons ?? []) {
      reasons.set(reason, (reasons.get(reason) ?? 0) + card.copies);
    }
  }

  return {
    deck: deck.name,
    cards: cards.length,
    copies,
    supported: cards.filter((card) => verdict(card)?.status === 'supported').length,
    partial: cards.filter((card) => verdict(card)?.status === 'partial').length,
    needsReview: cards.filter((card) => verdict(card)?.status === 'needs-review').length,
    missing: cards.filter((card) => verdict(card) === undefined).length,
    playableCopies: sum(
      (entry) =>
        entry !== undefined && (entry.status === 'supported' || entry.status === 'partial'),
    ),
    supportedCopies: sum((entry) => entry?.status === 'supported'),
    partialCards: cards.filter((card) => verdict(card)?.status === 'partial'),
    reviewCards: cards.filter((card) => verdict(card)?.status === 'needs-review'),
    missingCards: cards.filter((card) => verdict(card) === undefined),
    reasons: [...reasons]
      .map(([reason, count]) => ({ reason, copies: count }))
      .sort((left, right) => right.copies - left.copies || left.reason.localeCompare(right.reason)),
  };
}
