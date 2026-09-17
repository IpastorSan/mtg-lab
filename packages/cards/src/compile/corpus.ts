/**
 * The cards that are already compiled, indexed for the two things the compiler
 * asks of them: "has this exact line been translated before?" and "show me five
 * cards like this one".
 *
 * Both questions are answered off the same corpus — `data/cards/compiled/` plus
 * the hand-written examples in `engine/crates/carddsl/examples/`, which are the
 * seed the very first run has to work from. The corpus grows as the compiler
 * runs, so a deck compiles cheaper the further into it you get, and the
 * hand-written cards keep steering it long after they stop being the majority.
 *
 * An exact-text hit is a *fast path*, so it must be exact: the normalisation
 * folds only a card's own name, reminder text, case and whitespace, and never
 * anything that could change what the ability does.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CardDef } from '@mtg-lab/engine-client';

import { engineKeyword } from './keywords.js';
import type { CardSource, CompileInput } from './source.js';
import { normaliseAbilityText } from './text.js';

/** An ability of a card that has already been compiled, with its provenance. */
export interface KnownAbility {
  /** The ability itself, ready to be copied onto another card. */
  readonly ability: CardDef['abilities'][number];
  /** The card it came from, for the report and for the prompt. */
  readonly card: CardDef;
}

/** How much a candidate neighbour is worth, per kind of thing it shares. */
const SCORES = { abilityId: 4, abilityText: 4, keyword: 2, type: 1 } as const;

/**
 * Compiled cards, with the indexes the compiler consults.
 *
 * Construction reads files and, when a source is given, one query per card to
 * recover the MTGA ability ids its lines were printed with. That is what makes
 * "cards sharing an MTGA ability id" answerable at all: a `CardDef` carries the
 * oracle text of each ability but not MTGA's id for it.
 */
export class CompiledCorpus {
  readonly #cards: readonly CardDef[];
  /** Normalised ability text → the compiled ability; first writer wins. */
  readonly #byAbilityText = new Map<string, KnownAbility>();
  /** MTGA ability id → the cards that print that line. */
  readonly #byMtgaAbility = new Map<number, CardDef[]>();

  constructor(cards: readonly CardDef[], source: CardSource | null = null) {
    this.#cards = cards;
    for (const card of cards) {
      for (const ability of card.abilities) {
        // `unsupported` is a record of a gap, not a translation worth reusing.
        if (ability.kind === 'unsupported') continue;
        const key = normaliseAbilityText(ability.text, card.name);
        if (key !== '' && !this.#byAbilityText.has(key)) {
          this.#byAbilityText.set(key, { ability, card });
        }
      }
      for (const line of source?.get(card.key)?.mtga ?? []) {
        const known = this.#byMtgaAbility.get(line.abilityId) ?? [];
        known.push(card);
        this.#byMtgaAbility.set(line.abilityId, known);
      }
    }
  }

  /** Every compiled card, in the order they were read. */
  get cards(): readonly CardDef[] {
    return this.#cards;
  }

  /**
   * The translation of an oracle line that some other card already has, or
   * `null`. `cardName` is the name to fold out of `text` before comparing.
   */
  abilityFor(text: string, cardName: string): KnownAbility | null {
    return this.#byAbilityText.get(normaliseAbilityText(text, cardName)) ?? null;
  }

  /**
   * Up to `limit` compiled cards worth showing the model alongside this one.
   *
   * Scored rather than filtered, because the strongest signal — another card
   * that prints one of these very lines — is also the rarest, and a card with no
   * such neighbour should still get four Auras rather than nothing at all. Ties
   * break on name so the same card always gets the same neighbours; the
   * neighbours are deliberately *not* part of the cache key, so this ordering
   * changing as the corpus grows must not be able to invalidate anything.
   */
  neighbours(input: CompileInput, limit = 5): CardDef[] {
    const scores = new Map<CardDef, number>();
    const add = (card: CardDef, score: number): void => {
      if (card.key === input.oracleId) return;
      scores.set(card, (scores.get(card) ?? 0) + score);
    };

    for (const line of input.mtga) {
      for (const card of this.#byMtgaAbility.get(line.abilityId) ?? []) {
        add(card, SCORES.abilityId);
      }
      const known = this.#byAbilityText.get(normaliseAbilityText(line.text, input.name));
      if (known !== undefined) add(known.card, SCORES.abilityText);
    }

    const keywords = new Set<string>(
      input.keywords.map((keyword) => engineKeyword(keyword)).filter((kind) => kind !== null),
    );
    const types = new Set(input.types);
    for (const card of this.#cards) {
      for (const ability of card.abilities) {
        if (ability.kind === 'keyword' && keywords.has(ability.keyword.kind)) {
          add(card, SCORES.keyword);
        }
      }
      if ((card.printed.types ?? []).some((type) => types.has(type))) add(card, SCORES.type);
    }

    return [...scores]
      .sort(([left, leftScore], [right, rightScore]) =>
        leftScore === rightScore ? left.name.localeCompare(right.name) : rightScore - leftScore,
      )
      .slice(0, limit)
      .map(([card]) => card);
  }
}

/**
 * Read every `*.json` in each directory as a card, skipping directories that do
 * not exist — `data/cards/compiled/` is empty before the first run, and the
 * engine's example directory is absent from a published package.
 */
export function loadCorpus(
  dirs: readonly string[],
  source: CardSource | null = null,
): CompiledCorpus {
  const cards: CardDef[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (isCardDefShaped(parsed)) cards.push(parsed);
    }
  }
  return new CompiledCorpus(cards, source);
}

/**
 * Enough of a check to keep a scenario file or a token catalogue entry from
 * being read as a card. The schema is checked where it matters — on what the
 * compiler *writes* — and not on every file it reads for inspiration.
 */
function isCardDefShaped(value: unknown): value is CardDef {
  if (value === null || typeof value !== 'object') return false;
  const card = value as Partial<CardDef>;
  return (
    typeof card.key === 'string' &&
    typeof card.name === 'string' &&
    Array.isArray(card.abilities) &&
    typeof card.printed === 'object'
  );
}
