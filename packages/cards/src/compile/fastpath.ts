/**
 * Compiling a card without asking anybody.
 *
 * Two cards in five of a starter deck say nothing the engine does not already
 * know how to read: a basic land, a bear, a 4/4 flier with vigilance, an Elf
 * that taps for green. Sending those to a model would cost money to be told what
 * a lookup table already says, and — worse — would put a probabilistic step in
 * front of the least ambiguous cards in the format.
 *
 * So three rules, and a card qualifies only when **every** one of its oracle
 * lines matches one of them:
 *
 * 1. a line that is nothing but engine keywords (`Flying`, `Flying, vigilance`);
 * 2. a line that is exactly a mana ability (`{T}: Add {G}.`);
 * 3. a line some other compiled card has already had translated, character for
 *    character once its own name and reminder text are folded out.
 *
 * Anything else — one clause, one trigger, one "when this dies" — and the whole
 * card goes to the model, because the alternative is a fast path that compiles
 * three quarters of a card and silently drops the interesting quarter.
 *
 * A basic land and a vanilla creature fall out of this rather than being special
 * cases: reminder text is stripped before the lines are counted, so a Plains has
 * no lines at all, and no lines means nothing to fail rule 3 on. The engine gives
 * a basic land its mana ability intrinsically (CR 305.6), which is why an empty
 * `abilities` is the *right* answer for one and not a missing one.
 *
 * Rule 3 is what makes this grow: every card the model compiles adds its lines
 * to the corpus, so the next Pacifism, the next "Enchant creature", the next
 * "Whenever this creature attacks, you gain 1 life" is free.
 */

import type { CardDef } from '@mtg-lab/engine-client';

import type { CompileBundle } from './bundle.js';
import { FAST_PATH_VERSION, assembleCard, metaFrom, type Ability } from './carddef.js';
import type { CompiledCorpus } from './corpus.js';
import { engineKeyword, keywordAbility } from './keywords.js';
import type { CompileInput } from './source.js';

/**
 * `{T}: Add {G}.`, and the two-symbol form a land that taps for two prints.
 *
 * Anchored at both ends and deliberately narrow: `{T}: Add {C}{C}` is fine,
 * `{T}: Add one mana of any color` is not — that is a choice, and a choice is a
 * translation. A line with a condition or a second sentence fails the anchor.
 */
const MANA_ABILITY = /^\{T\}: Add ((?:\{[^{}]+\})+)\.?$/;

/** How a line qualified — for the dry run's report, and for nothing else. */
export type FastPathRule = 'keyword' | 'mana' | 'known-text' | 'none';

export interface FastPathLine {
  readonly text: string;
  readonly rule: FastPathRule;
  /** Empty when `rule` is `none`. */
  readonly abilities: readonly Ability[];
}

export interface FastPathResult {
  /** The compiled card, or `null` when at least one line needs the model. */
  readonly card: CardDef | null;
  readonly lines: readonly FastPathLine[];
  /** The lines that stopped it, for the dry run. */
  readonly blockers: readonly string[];
}

/**
 * Try to compile a bundle with no API call.
 *
 * `schemaVersion` is passed in rather than read here, so that this module has no
 * reason to touch the bridge at all and a test can compile against a fixture
 * schema.
 */
export function compileFastPath(
  bundle: CompileBundle,
  corpus: CompiledCorpus | null,
  schemaVersion: number,
): FastPathResult {
  const lines = bundle.lines.map((line) => classify(line, bundle.input, corpus));
  const blockers = lines.filter((line) => line.rule === 'none').map((line) => line.text);
  if (blockers.length > 0) return { card: null, lines, blockers };

  const abilities = lines.flatMap((line) => line.abilities);
  const card = assembleCard(
    bundle.input,
    abilities,
    metaFrom({
      compilerVersion: FAST_PATH_VERSION,
      schemaVersion,
      sourceHash: bundle.sourceHash,
    }),
  );
  return { card, lines, blockers: [] };
}

function classify(
  line: string,
  input: CompileInput,
  corpus: CompiledCorpus | null,
): FastPathLine {
  const keywords = asKeywords(line);
  if (keywords !== null) return { text: line, rule: 'keyword', abilities: keywords };

  const mana = asManaAbility(line);
  if (mana !== null) return { text: line, rule: 'mana', abilities: [mana] };

  const known = corpus?.abilityFor(line, input.name, input.oracleId) ?? null;
  if (known !== null) {
    // The translation is reused; its `text` becomes this card's own line, so the
    // file still reads as a translation of what this card prints.
    return { text: line, rule: 'known-text', abilities: [{ ...known.ability, text: line }] };
  }

  return { text: line, rule: 'none', abilities: [] };
}

/**
 * A line that is a list of engine keywords, as one ability each.
 *
 * Each ability's `text` is the keyword's own span of the line rather than the
 * whole line, so that "Flying, vigilance" becomes two abilities whose texts are
 * both still part of the printed oracle text — which is the check `compiler.ts`
 * makes on everything the model writes, and which what the fast path writes has
 * no business failing.
 */
function asKeywords(line: string): Ability[] | null {
  const words = line.split(',').map((word) => word.trim());
  const abilities: Ability[] = [];
  for (const word of words) {
    const kind = engineKeyword(word);
    if (kind === null) return null;
    abilities.push(keywordAbility(word.replace(/[.,]+$/, ''), kind));
  }
  return abilities.length === 0 ? null : abilities;
}

/** `{T}: Add {G}.` as an activated mana ability, or `null`. */
function asManaAbility(line: string): Ability | null {
  const mana = MANA_ABILITY.exec(line)?.[1];
  if (mana === undefined) return null;
  return {
    kind: 'activated',
    text: line,
    costs: [{ kind: 'tap' }],
    effects: [{ kind: 'addMana', mana, player: { kind: 'controller' } }],
    isManaAbility: true,
  };
}
