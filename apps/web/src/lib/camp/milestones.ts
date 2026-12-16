/**
 * The milestones: the three moments the app spends its one big effect on
 * (game-ui-plan.md § What the research says — juice only at milestones).
 *
 * - **A run finished**: a finished run (no shortfall) this browser has not seen
 *   finished before. Several at once are one milestone ("3 runs finished").
 * - **A new top pilot**: the ladder's leader is not the one this browser saw
 *   lead last time.
 * - **A deck reached sixty**: the open deck's count, as the server saved it,
 *   moved to exactly sixty from anything else. Once per deck: swapping a card
 *   out and back in (59, then 60 again) is tuning, not a milestone.
 *
 * What the browser has seen of the Arena is one record under
 * {@link MILESTONES_KEY}; with none at all, the first look only writes one, as
 * what was on disk before this browser ever looked is not news. The decks that
 * reached sixty are a list of slugs under {@link SIXTY_KEY}, apart, so a deck
 * finished before the first Arena look cannot pass for that first look. Pure:
 * the storage, the effect and the reduced-motion check are the callers'.
 */

export const MILESTONES_KEY = 'mtg-lab.milestones';
export const SIXTY_KEY = 'mtg-lab.milestones.sixty';

/** Finished runs remembered at most; the oldest are forgotten first. */
const MAX_REMEMBERED = 500;

export interface Milestone {
  readonly kind: 'run' | 'leader' | 'sixty';
  /** What the banner and the announcement say. */
  readonly title: string;
  readonly detail: string;
}

/** What this browser has already seen of the Arena. */
export interface Seen {
  /** Finished runs, by {@link FinishedRun.key}. */
  readonly runs: readonly string[];
  /** The ladder's leader, by pilot id; `null` when it has not seen one. */
  readonly leader: string | null;
}

/** A run with nothing left to play. */
export interface FinishedRun {
  /** `<source>:<name>`, e.g. `benchmarks:2026-12-15-pilots`. */
  readonly key: string;
  readonly title: string;
}

/** What the server read: the finished runs and the ladder's leader. */
export interface ArenaFacts {
  readonly finished: readonly FinishedRun[];
  readonly leader: { readonly id: string; readonly title: string } | null;
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((it) => typeof it === 'string') ? value : null;
}

function parse(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** The stored record, or `null` for none (or one that cannot be read, which is the same). */
export function parseSeen(raw: string | null): Seen | null {
  const value = parse(raw);
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const runs = strings(record['runs']);
  const leader = record['leader'];
  if (runs === null || (leader !== null && typeof leader !== 'string')) return null;
  return { runs, leader };
}

/** The decks that have reached sixty here; nothing readable is none. */
export function parseSixty(raw: string | null): string[] {
  return strings(parse(raw)) ?? [];
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** A banner's worth of names: the first three, and how many more. */
function namesOf(titles: readonly string[]): string {
  const shown = titles.slice(0, 3).join(' · ');
  return titles.length > 3 ? `${shown} and ${String(titles.length - 3)} more` : shown;
}

/** The newest `MAX_REMEMBERED` of `old` then `added`, without repeats. */
function remember(old: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...old, ...added])].slice(-MAX_REMEMBERED);
}

/**
 * The milestones the Arena's facts hold for a browser that has seen `seen`,
 * and what it has seen once they are shown.
 */
export function arenaMilestones(
  seen: Seen | null,
  facts: ArenaFacts,
): { milestones: Milestone[]; next: Seen } {
  const keys = facts.finished.map((run) => run.key);
  const leader = facts.leader?.id ?? null;
  if (seen === null) {
    return { milestones: [], next: { runs: remember([], keys), leader } };
  }

  const milestones: Milestone[] = [];
  const known = new Set(seen.runs);
  const fresh = facts.finished.filter((run) => !known.has(run.key));
  if (fresh.length > 0) {
    milestones.push({
      kind: 'run',
      title:
        fresh.length === 1 ? 'A run finished' : `${plural(fresh.length, 'run', 'runs')} finished`,
      detail: namesOf(fresh.map((run) => run.title)),
    });
  }
  if (facts.leader !== null && seen.leader !== null && seen.leader !== facts.leader.id) {
    milestones.push({
      kind: 'leader',
      title: 'A new pilot tops the ladder',
      detail: facts.leader.title,
    });
  }
  return {
    milestones,
    next: { runs: remember(seen.runs, keys), leader: leader ?? seen.leader },
  };
}

/**
 * The sixty milestone, when the open deck went from `before` cards to `after`
 * (both as saved) and that is its first time at `size` in this browser.
 */
export function sixtyMilestone(
  reached: readonly string[],
  deck: { readonly slug: string; readonly name: string },
  before: number,
  after: number,
  size: number,
): { milestone: Milestone; next: string[] } | null {
  if (before === size || after !== size || reached.includes(deck.slug)) return null;
  return {
    milestone: {
      kind: 'sixty',
      title: `The deck is ${String(size)} cards`,
      detail: deck.name,
    },
    next: remember(reached, [deck.slug]),
  };
}
