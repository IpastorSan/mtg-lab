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

import { FEW_SHOT_LIMIT } from './bundle.js';
import { FAST_PATH_VERSION, HANDWRITTEN_VERSION } from './carddef.js';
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

/**
 * The routes whose cards may lend a line back to the same card: a person's
 * translation, and the fast path's own (which only ever re-derives itself).
 */
const SELF_LENDING: ReadonlySet<string> = new Set([FAST_PATH_VERSION, HANDWRITTEN_VERSION]);

/** How much a candidate neighbour is worth, per kind of thing it shares. */
const SCORES = { abilityId: 4, abilityText: 4, keyword: 2, type: 1 } as const;

/**
 * Compiled cards, with the indexes the compiler consults.
 *
 * Construction reads the cards it is given and, when a source is given, makes
 * one lookup per card to recover the MTGA ability ids its lines were printed
 * with. That is what makes "cards sharing an MTGA ability id" answerable at all:
 * a `CardDef` carries the oracle text of each ability but not MTGA's id for it.
 *
 * It is **mutable**, and that is the point. A run adds every card it compiles so
 * the next card can take the fast path on a line this one taught it, and
 * {@link add} indexes exactly that one card. Rebuilding the corpus per card
 * instead would re-derive both maps and re-query the pool for every card already
 * in it — over the 3,479-card pool that is six million lookups and twenty
 * minutes, to learn nothing that was not already known.
 */
export class CompiledCorpus {
  readonly #cards: CardDef[];
  /** Normalised ability text → the compiled ability; first writer wins. */
  readonly #byAbilityText = new Map<string, KnownAbility>();
  /** MTGA ability id → the cards that print that line. */
  readonly #byMtgaAbility = new Map<number, CardDef[]>();

  constructor(cards: readonly CardDef[], source: CardSource | null = null) {
    this.#cards = [];
    for (const card of cards) this.add(card, source?.get(card.key) ?? null);
  }

  /** Every compiled card, in the order they were added. */
  get cards(): readonly CardDef[] {
    return this.#cards;
  }

  /**
   * Index one more card.
   *
   * `input` is what the card was compiled from, and is only read for its MTGA
   * ability ids — the caller of a run already has it in hand, which is why this
   * needs no lookup of its own. `null` means "index the text, we do not know the
   * ids", which is what a corpus built with no card source gets.
   */
  add(card: CardDef, input: CompileInput | null): void {
    this.#cards.push(card);
    for (const ability of card.abilities) {
      // `unsupported` is a record of a gap, not a translation worth reusing.
      if (ability.kind === 'unsupported') continue;
      const key = normaliseAbilityText(ability.text, card.name);
      if (key !== '' && !this.#byAbilityText.has(key)) {
        this.#byAbilityText.set(key, { ability, card });
      }
    }
    for (const line of input?.mtga ?? []) {
      const known = this.#byMtgaAbility.get(line.abilityId) ?? [];
      known.push(card);
      this.#byMtgaAbility.set(line.abilityId, known);
    }
  }

  /**
   * The translation of an oracle line that some other card already has, or
   * `null`. `cardName` is the name to fold out of `text` before comparing.
   *
   * `exceptKey` is the card being compiled. Once a model or an agent has
   * compiled it, its own abilities are in the corpus, and lending them back
   * would turn it into a "fast-path" card on the next run — rewritten under the
   * fast path's key, losing the route and the prompt version that decide when
   * it is stale. A hand-written copy of the same card (the engine's examples)
   * or an earlier fast-path compile still lends: that is the fast path working.
   */
  abilityFor(text: string, cardName: string, exceptKey?: string): KnownAbility | null {
    const known = this.#byAbilityText.get(normaliseAbilityText(text, cardName)) ?? null;
    if (known === null) return null;
    const own = known.card.key === exceptKey;
    return own && !SELF_LENDING.has(known.card.meta.compilerVersion) ? null : known;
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
  neighbours(input: CompileInput, limit: number = FEW_SHOT_LIMIT): CardDef[] {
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
