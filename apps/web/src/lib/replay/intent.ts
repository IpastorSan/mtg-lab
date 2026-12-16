/**
 * Every decision as one of six intents, the way Slay the Spire telegraphs what
 * an enemy is about to do: attack, block, cast, activate, pass, mulligan. The
 * chronicle log and the decision panel draw the intent's icon beside the
 * answer, so a turn reads at a glance before a word of it is read.
 *
 * | Decision                                                      | Intent     |
 * | ------------------------------------------------------------- | ---------- |
 * | `priority` → `cast:` or `land:` (a spell cast, a land played) | `cast`     |
 * | `priority` → `activate:`                                      | `activate` |
 * | `priority` → `pass`                                           | `pass`     |
 * | `declareAttackers` with attackers, `assignCombatDamage`       | `attack`   |
 * | `declareBlockers` with blocks                                 | `block`    |
 * | `declareAttackers` or `declareBlockers` with nobody           | `pass`     |
 * | `chooseTargets`, `chooseMode`, `chooseX`, `payMana`,          | `cast`     |
 * | `payAdditional` (the questions a spell asks while it is cast) |            |
 * | `chooseCards`, `arrangeCards`, `yesNo`, `orderTriggers` (the  | `activate` |
 * | questions an ability asks while it resolves)                  |            |
 * | `mulligan`, `bottomCards`                                     | `mulligan` |
 *
 * An empty attack or block is a pass on purpose: the seat was asked and chose
 * to do nothing, which is what the pass icon says.
 */
import type { Decision } from './game-file';

export const INTENTS = ['attack', 'block', 'cast', 'activate', 'pass', 'mulligan'] as const;

export type Intent = (typeof INTENTS)[number];

/**
 * Each intent's name, and the glyph its fallback token carries until the
 * painted icon (`/art/codex/intent-<intent>.svg`) is in the art manifest. The
 * name is always printed or read out beside it; the glyph is decoration.
 */
export const INTENT_INFO: Readonly<Record<Intent, { label: string; glyph: string }>> = {
  attack: { label: 'Attack', glyph: 'A' },
  block: { label: 'Block', glyph: 'B' },
  cast: { label: 'Cast', glyph: 'C' },
  activate: { label: 'Activate', glyph: 'X' },
  pass: { label: 'Pass', glyph: 'P' },
  mulligan: { label: 'Mulligan', glyph: 'M' },
};

export function intentOf(decision: Decision): Intent {
  switch (decision.kind) {
    case 'priority': {
      const [prefix] = decision.option.split(':', 1);
      if (prefix === 'cast' || prefix === 'land') return 'cast';
      if (prefix === 'activate') return 'activate';
      return 'pass';
    }
    case 'declareAttackers':
      return decision.attackers.length === 0 ? 'pass' : 'attack';
    case 'assignCombatDamage':
      return 'attack';
    case 'declareBlockers':
      return decision.blocks.length === 0 ? 'pass' : 'block';
    case 'chooseTargets':
    case 'chooseMode':
    case 'chooseX':
    case 'payMana':
    case 'payAdditional':
      return 'cast';
    case 'chooseCards':
    case 'arrangeCards':
    case 'yesNo':
    case 'orderTriggers':
      return 'activate';
    case 'mulligan':
    case 'bottomCards':
      return 'mulligan';
  }
}

/** The manifest's file stem for an intent's painted icon. */
export function intentArtStem(intent: Intent): string {
  return `intent-${intent}`;
}
