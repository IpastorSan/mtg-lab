/**
 * The blunder review `arena annotate` writes beside a game
 * (`game-<i>.annotations.json`, `packages/arena/src/annotate.ts`), read for
 * the viewer and joined onto the game's decisions.
 *
 * The file is `{ game, model, promptVersion, annotations: [...] }`, one entry
 * per reviewed decision (`DecisionAnnotation` in `packages/pilots`): its index
 * in `decisions`, the seat, the turn and the request's kind, and a `verdict`
 * that is `null` for a sound decision, `{ severity, description, action_taken,
 * better_line }` for a blunder, and absent when the review failed.
 *
 * Like the game file it is read leniently and checked strictly: an entry whose
 * index, seat or kind does not match the decision at that index is dropped,
 * because it is a review of some other game (an older run, a file renamed
 * beside the wrong game) and a mark on the wrong decision is worse than none.
 */
import { isRecord, type GameFile } from './game-file';

/** How bad a blunder is, mildest first (`SEVERITIES` in `packages/pilots`). */
export const SEVERITIES = ['minor', 'major', 'game-losing'] as const;

export type Severity = (typeof SEVERITIES)[number];

export const SEVERITY_LABELS: Readonly<Record<Severity, string>> = {
  minor: 'Minor blunder',
  major: 'Major blunder',
  'game-losing': 'Game-losing blunder',
};

export interface Blunder {
  readonly severity: Severity;
  readonly description: string;
  readonly actionTaken: string;
  readonly betterLine: string;
}

/** What the reviewer said about one decision: `null` when it found nothing wrong. */
export interface Review {
  readonly decision: number;
  /** The seat that made the decision. */
  readonly seat: number;
  readonly blunder: Blunder | null;
}

/** A game's reviews, and who wrote them. */
export interface GameReview {
  readonly model: string;
  /** Reviews by decision index; only reviews with a verdict. */
  readonly byDecision: ReadonlyMap<number, Review>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function blunderOf(value: unknown): Blunder | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const severity = SEVERITIES.find((it) => it === value['severity']);
  if (severity === undefined) return undefined;
  return {
    severity,
    description: text(value['description']),
    actionTaken: text(value['action_taken']),
    betterLine: text(value['better_line']),
  };
}

/**
 * Read a parsed annotations file against the game it sits beside. Anything
 * that is not an annotations file, or matches nothing in this game, is an
 * empty review rather than an error: the replay plays the same without one.
 */
export function joinAnnotations(game: GameFile, value: unknown): GameReview {
  const byDecision = new Map<number, Review>();
  const file = isRecord(value) ? value : {};
  const entries = Array.isArray(file['annotations']) ? file['annotations'] : [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const index = entry['decision'];
    if (typeof index !== 'number' || !Number.isInteger(index)) continue;
    const recorded = game.decisions[index];
    if (recorded === undefined) continue;
    if (entry['player'] !== undefined && entry['player'] !== recorded.player) continue;
    if (entry['requestKind'] !== undefined && entry['requestKind'] !== recorded.decision.kind) {
      continue;
    }
    const blunder = blunderOf(entry['verdict']);
    if (blunder === undefined) continue; // A failed review says nothing either way.
    byDecision.set(index, { decision: index, seat: recorded.player, blunder });
  }
  return { model: text(file['model']) || 'unknown model', byDecision };
}

/** The worse of two severities; `undefined` is none so far. */
export function worse(a: Severity | undefined, b: Severity): Severity {
  return a !== undefined && SEVERITIES.indexOf(a) >= SEVERITIES.indexOf(b) ? a : b;
}

/** Every blunder in a review, in decision order. */
export function blundersOf(review: GameReview | null): (Review & { blunder: Blunder })[] {
  if (review === null) return [];
  return [...review.byDecision.values()]
    .filter((it): it is Review & { blunder: Blunder } => it.blunder !== null)
    .sort((a, b) => a.decision - b.decision);
}
