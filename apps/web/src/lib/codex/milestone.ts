/**
 * The milestone stage's store: what is being celebrated now, what waits its
 * turn, and the last line the live region announced. Anything that detects a
 * milestone calls {@link celebrate}; the one `MilestoneStage` in the shell
 * draws it (`components/codex/milestone.tsx`).
 *
 * Restraint is the point. One effect at a time, each once: the queue drops a
 * milestone it already holds, and the callers record every milestone as seen
 * before they celebrate it. Under `prefers-reduced-motion` nothing is queued —
 * the milestone is only announced, so a screen reader still hears it and
 * nothing moves. Like the land picker's theme it is a store outside React,
 * read with `useSyncExternalStore`.
 */

import type { Milestone } from '../camp/milestones';

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** How long one milestone holds the stage, flourish to fade, in ms. */
export const MILESTONE_MS = 3200;

export interface StageState {
  /** On stage now; `null` when the stage is empty. */
  readonly current: Milestone | null;
  readonly waiting: readonly Milestone[];
  /** The last thing said through the live region. */
  readonly announcement: string;
  /** Counts every milestone put on stage, so the same words twice still redraw. */
  readonly serial: number;
}

const EMPTY: StageState = { current: null, waiting: [], announcement: '', serial: 0 };

let state: StageState = EMPTY;
const listeners = new Set<() => void>();

function set(next: StageState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribeToStage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStage(): StageState {
  return state;
}

export function getServerStage(): StageState {
  return EMPTY;
}

export function announcementOf(milestone: Milestone): string {
  return `${milestone.title}: ${milestone.detail}`;
}

function same(a: Milestone, b: Milestone): boolean {
  return a.kind === b.kind && a.title === b.title && a.detail === b.detail;
}

/**
 * The stage after `milestone` arrives: announced and nothing more under reduced
 * motion, on stage when the stage is free, queued behind the current one
 * otherwise, and dropped when it is already there.
 */
export function arrive(stage: StageState, milestone: Milestone, reduced: boolean): StageState {
  if (reduced) return { ...stage, announcement: announcementOf(milestone) };
  const held = [stage.current, ...stage.waiting].some((it) => it !== null && same(it, milestone));
  if (held) return stage;
  if (stage.current !== null) return { ...stage, waiting: [...stage.waiting, milestone] };
  return {
    ...stage,
    current: milestone,
    announcement: announcementOf(milestone),
    serial: stage.serial + 1,
  };
}

/** The stage once the current milestone has had its turn: the next one on, or empty. */
export function leave(stage: StageState): StageState {
  const [next, ...rest] = stage.waiting;
  if (next === undefined) return { ...stage, current: null };
  return {
    ...stage,
    current: next,
    waiting: rest,
    announcement: announcementOf(next),
    serial: stage.serial + 1,
  };
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(REDUCED_MOTION).matches;
}

/** Put a milestone on the stage (see {@link arrive}). */
export function celebrate(milestone: Milestone): void {
  set(arrive(state, milestone, reducedMotion()));
}

/** The current milestone is done: the next one, if any, takes the stage. */
export function finishCurrent(): void {
  set(leave(state));
}

// --- Remembering what was seen ---------------------------------------------------

/** The stored record, or `null` when storage is refused or empty. */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write a record; storage being refused only means it may be shown again. */
export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do: a browser that keeps nothing sees the first look again.
  }
}
