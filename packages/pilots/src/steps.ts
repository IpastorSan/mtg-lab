/**
 * What TypeScript is allowed to know about the turn.
 *
 * The engine owns the turn structure; the schema exports only the `Step` union,
 * not its order or which steps are combat. So the ordering has to be restated
 * here — and the one thing that matters is that it cannot go stale silently.
 * {@link STEP_ORDER} is a `Record<Step, number>`, so a step added or renamed in
 * Rust regenerates the union and breaks this file, rather than falling out of an
 * `indexOf` and quietly turning `yieldUntil` off.
 *
 * If this ever needs more than order and phase, the answer is to put the fact on
 * the wire — `TurnView` is where it would go — not to grow another table here.
 */
import type { Step } from '@mtg-lab/engine-client';

/** Every step, in the order they happen (CR 500s). */
export const STEP_ORDER: Record<Step, number> = {
  untap: 0,
  upkeep: 1,
  draw: 2,
  precombatMain: 3,
  beginningOfCombat: 4,
  declareAttackers: 5,
  declareBlockers: 6,
  firstStrikeDamage: 7,
  combatDamage: 8,
  endOfCombat: 9,
  postcombatMain: 10,
  endStep: 11,
  cleanup: 12,
};

/**
 * The steps a yield never survives.
 *
 * Combat is where games are won and lost in one decision, so a pilot is woken
 * for it whatever it asked to be woken for. `beginningOfCombat` and
 * `endOfCombat` are deliberately not here: nothing is attacking yet or any more,
 * and waking for them is the noise `yieldUntil` exists to remove.
 */
export const COMBAT_STEPS: ReadonlySet<Step> = new Set<Step>([
  'declareAttackers',
  'declareBlockers',
  'firstStrikeDamage',
  'combatDamage',
]);

/** The steps where a player may take a sorcery-speed action, given an empty stack. */
export const MAIN_STEPS: ReadonlySet<Step> = new Set<Step>(['precombatMain', 'postcombatMain']);

/** Whether `step` comes before `target` in a turn. */
export function stepPrecedes(step: Step, target: Step): boolean {
  return STEP_ORDER[step] < STEP_ORDER[target];
}
