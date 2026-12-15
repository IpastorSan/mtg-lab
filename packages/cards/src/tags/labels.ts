/**
 * A small human-labelled set to measure the tagger against: obvious Standard
 * cards, each with *every* role it plays by the definitions in `ROLE_QUESTIONS`
 * — a card listed with no roles plays none of them. Precision per role is then
 * "of the cards the tagger gave this role, how many a human would have".
 */

import type { DatabaseSync } from 'node:sqlite';

import { str } from '../db/rows.js';
import { placeholders } from '../pool/queries.js';
import { ROLES, TAG_SOURCE, type Role } from './tagger.js';

export const LABELLED: Readonly<Record<string, readonly Role[]>> = {
  Murder: ['removal-creature'],
  'Long Goodbye': ['removal-creature', 'removal-noncreature'],
  Stab: ['removal-creature'],
  'Feed the Swarm': ['removal-creature', 'removal-noncreature'],
  Shock: ['removal-creature', 'removal-noncreature'],
  'Lightning Strike': ['removal-creature', 'removal-noncreature'],
  'Burst Lightning': ['removal-creature', 'removal-noncreature'],
  'Torch the Tower': ['removal-creature', 'removal-noncreature'],
  'Fiery Annihilation': ['removal-creature'],
  Abrade: ['removal-creature', 'removal-noncreature'],
  "Elspeth's Smite": ['removal-creature'],
  Pacifism: ['removal-creature'],
  'Witness Protection': ['removal-creature'],
  'Banishing Light': ['removal-creature', 'removal-noncreature'],
  Disenchant: ['removal-noncreature'],
  'Valorous Stance': ['removal-creature', 'combat-trick', 'protection'],
  'Day of Judgment': ['removal-creature', 'sweeper'],
  Fumigate: ['removal-creature', 'sweeper'],
  Pyroclasm: ['removal-creature', 'sweeper'],
  Negate: ['counterspell'],
  'Essence Scatter': ['counterspell'],
  'Spell Pierce': ['counterspell'],
  'Three Steps Ahead': ['counterspell', 'token-maker'],
  Unsummon: [],
  Opt: [],
  'Think Twice': ['card-advantage'],
  'Quick Study': ['card-advantage'],
  Duress: [],
  'Llanowar Elves': ['ramp'],
  'Elvish Archdruid': ['ramp', 'anthem'],
  'Evolving Wilds': ['utility-land'],
  'Demolition Field': ['utility-land', 'removal-noncreature'],
  'Restless Anchorage': ['utility-land'],
  'Serra Angel': ['threat', 'finisher'],
  'Shivan Dragon': ['threat', 'finisher'],
  'Lyra Dawnbringer': ['threat', 'finisher', 'anthem'],
  Gigantosaurus: ['threat', 'finisher'],
  'Ghalta, Primal Hunger': ['threat', 'finisher'],
  'Vampire Nighthawk': ['threat'],
  'Savannah Lions': ['threat'],
  'Crusader of Odric': ['threat'],
  "Ajani's Pridemate": ['threat', 'lifegain-payoff'],
  "Healer's Hawk": [],
  'Dragon Fodder': ['token-maker'],
  'Felidar Retreat': ['threat', 'token-maker', 'anthem'],
  Overrun: ['anthem', 'finisher'],
  'Giant Growth': ['combat-trick'],
  "Mabel's Mettle": ['combat-trick'],
  'Dive Down': ['combat-trick', 'protection'],
  'Snakeskin Veil': ['combat-trick', 'protection'],
};

export interface RoleScore {
  readonly role: Role;
  /** Labelled cards the tagger gave the role. */
  readonly predicted: number;
  /** ... of which a human gave it too. */
  readonly correct: number;
  /** Labelled cards a human gave the role. */
  readonly labelled: number;
  /** `correct / predicted`; `null` when nothing was predicted. */
  readonly precision: number | null;
  /** `correct / labelled`; `null` when nothing is labelled with it. */
  readonly recall: number | null;
  /** Cards the tagger gave the role that a human did not. */
  readonly falsePositives: readonly string[];
}

/** Precision and recall per role, from predicted roles by card name. */
export function scoreRoles(
  predicted: ReadonlyMap<string, ReadonlySet<string>>,
  labels: Readonly<Record<string, readonly Role[]>> = LABELLED,
): RoleScore[] {
  return ROLES.map((role) => {
    let correct = 0;
    let labelled = 0;
    const falsePositives: string[] = [];
    for (const [name, roles] of Object.entries(labels)) {
      const human = roles.includes(role);
      const machine = predicted.get(name)?.has(role) ?? false;
      if (human) labelled += 1;
      if (machine && human) correct += 1;
      if (machine && !human) falsePositives.push(name);
    }
    const count = correct + falsePositives.length;
    return {
      role,
      predicted: count,
      correct,
      labelled,
      precision: count === 0 ? null : correct / count,
      recall: labelled === 0 ? null : correct / labelled,
      falsePositives,
    };
  });
}

/** The `clef` tags the pool holds for the labelled cards, by name. */
export function labelledPredictions(db: DatabaseSync): Map<string, Set<string>> {
  const names = Object.keys(LABELLED);
  const rows = db
    .prepare(
      `SELECT c.name, t.tag FROM cards c JOIN card_tags t ON t.oracle_id = c.oracle_id
       WHERE t.source = ? AND c.name IN (${placeholders(names.length)})`,
    )
    .all(TAG_SOURCE, ...names);
  const predicted = new Map<string, Set<string>>();
  for (const row of rows) {
    const name = str(row, 'name');
    const tags = predicted.get(name) ?? new Set<string>();
    tags.add(str(row, 'tag'));
    predicted.set(name, tags);
  }
  return predicted;
}
