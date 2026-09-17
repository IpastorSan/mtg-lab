/**
 * The keywords the engine implements itself, and how an oracle line names them.
 *
 * This table is the fast path's whole vocabulary, so it is deliberately the
 * *parameterless* keywords only: `enchant`, `equip`, `kicker` and `ward` all
 * carry a cost or a selector that has to be read out of the line, which is a
 * translation and therefore the model's job.
 *
 * It must stay a subset of the DSL's `Keyword` enum — `mtg-engine schema
 * --vocabulary` § Keyword is the original — and {@link SimpleKeywordKind} is
 * checked against the generated type below, so a keyword renamed in Rust fails
 * `tsc` here rather than producing cards the bridge rejects one at a time. A
 * keyword the engine grows later is one line here, and every vanilla creature
 * carrying it stops needing an API call the moment it is added.
 */

import type { CardDef } from '@mtg-lab/engine-client';

type Ability = CardDef['abilities'][number];
type KeywordAbility = Extract<Ability, { kind: 'keyword' }>;
type Keyword = KeywordAbility['keyword'];

/** The keyword variants that are a flag and nothing else. */
export type SimpleKeywordKind =
  | 'flying'
  | 'reach'
  | 'menace'
  | 'defender'
  | 'vigilance'
  | 'haste'
  | 'trample'
  | 'firstStrike'
  | 'doubleStrike'
  | 'deathtouch'
  | 'lifelink'
  | 'indestructible'
  | 'hexproof'
  | 'flash';

/**
 * Proof that every name above is one the DSL still knows. Unused at runtime;
 * `tsc` fails here if Rust renames a keyword out from under the table.
 */
export type SimpleKeywordsAreRealKeywords = SimpleKeywordKind extends Keyword['kind']
  ? true
  : never;

/** Scryfall's spelling of a keyword → the DSL's `Keyword.kind` for it. */
export const ENGINE_KEYWORDS: ReadonlyMap<string, SimpleKeywordKind> = new Map([
  ['flying', 'flying'],
  ['reach', 'reach'],
  ['menace', 'menace'],
  ['defender', 'defender'],
  ['vigilance', 'vigilance'],
  ['haste', 'haste'],
  ['trample', 'trample'],
  ['first strike', 'firstStrike'],
  ['double strike', 'doubleStrike'],
  ['deathtouch', 'deathtouch'],
  ['lifelink', 'lifelink'],
  ['indestructible', 'indestructible'],
  ['hexproof', 'hexproof'],
  ['flash', 'flash'],
] as const);

/**
 * The DSL kind for a word as an oracle line spells it, or `null`.
 *
 * Case and trailing punctuation are ignored, because a keyword is printed
 * capitalised on its own line ("Flying"), lowercase inside a list ("Flying,
 * vigilance"), and with a full stop after it when the line ends there.
 */
export function engineKeyword(word: string): SimpleKeywordKind | null {
  return (
    ENGINE_KEYWORDS.get(
      word
        .trim()
        .replace(/[.,]+$/, '')
        .toLowerCase(),
    ) ?? null
  );
}

/**
 * One keyword ability.
 *
 * The cast is the one place a `SimpleKeywordKind` becomes a `Keyword`: the
 * generated type is a union of object types, so a variable holding the union of
 * their `kind`s is not assignable to it however true that is. `tsc` has already
 * checked the names above are real; this is the assignment it cannot see.
 */
export function keywordAbility(text: string, kind: SimpleKeywordKind): KeywordAbility {
  return { kind: 'keyword', text, keyword: { kind } as Keyword };
}
