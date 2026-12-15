/**
 * What a deck builder's ask means as a search filter, read by Clef in one call.
 *
 * "cheap black removal" is three filters and a few words: a role
 * (`removal-creature`), a colour (B) and a cost (≤ 2). The hybrid search
 * already understands all three, so the ask is classified into them rather
 * than rewritten into hypothetical card text (HyDE, which needs a model that
 * writes): one `choice` for the role the card should play, one each for the
 * highest and lowest mana value, one for the card type, a yes/no per colour
 * and one for "only cards I own". The open deck's summary rides along in the
 * text, so an ask that names no colour can still be read against the deck.
 *
 * A choice is only taken when Clef is sure enough of it (`CHOICE_FLOOR`); a
 * role it is less sure of still counts, as a boost — a nudge in the order —
 * rather than a filter that would hide every card it got wrong.
 */
import { join } from 'node:path';

import type { Answer, Classifier, Question } from '@mtg-lab/cards/clef';
import type { CardFilter } from '@mtg-lab/cards/search';
import { ROLES, type Role } from '@mtg-lab/cards/tags';

import { COLORS, type Color } from '../deck.js';
import { classifyCached, RETRIEVAL_CACHE_ROOT } from './cache.js';
import type { DeckContext } from './deck.js';

export const DEFAULT_INTENT_CACHE_DIR = join(RETRIEVAL_CACHE_ROOT, 'intent');

/** The probability a choice needs before it becomes a filter. */
export const CHOICE_FLOOR = 0.35;
/** The probability a colour needs before the ask is read as naming it. */
export const COLOR_FLOOR = 0.5;
/** The probability a role needs to count as a boost. */
export const BOOST_FLOOR = 0.1;

const COLOR_NAMES: Readonly<Record<Color, string>> = {
  W: 'white',
  U: 'blue',
  B: 'black',
  R: 'red',
  G: 'green',
};

/** What each role means to someone typing an ask, as a choice's criteria. */
const ROLE_CRITERIA: Readonly<Record<Role | 'none', string>> = {
  'removal-creature': 'removal or burn: kill, destroy, exile or damage an opposing creature',
  'removal-noncreature': 'answer an opposing artifact, enchantment or planeswalker',
  sweeper: 'a board wipe that destroys or damages every creature',
  counterspell: 'a counterspell that counters a spell',
  ramp: 'ramp: mana dorks, mana rocks, extra mana or extra lands',
  'card-advantage': 'card draw or card advantage: draw extra cards',
  threat: 'a creature that attacks and must be answered',
  finisher: 'a finisher: a big threat or effect that ends the game',
  'lifegain-payoff': 'a payoff that rewards gaining life',
  'token-maker': 'makes creature tokens',
  anthem: 'pumps the whole team: an anthem or +1/+1 counters on every creature',
  'utility-land': 'a land with an extra ability',
  'combat-trick': 'a combat trick: pump or protect a creature in a fight',
  protection: 'protects my own creatures from removal',
  none: 'no particular job is named',
};

const MAX_MANA = ['1', '2', '3', '4', '5', '6'] as const;
const MIN_MANA = ['3', '4', '5', '6'] as const;
const TYPES = ['Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Planeswalker', 'Land'];

/** Every question asked of an ask, keyed by the id its answer comes back under. */
export const INTENT_QUESTIONS: Readonly<Record<string, Question>> = {
  role: {
    type: 'choice',
    instructions: 'Which job should the card the ask is looking for do in the deck?',
    criteria: ROLE_CRITERIA,
  },
  maxMana: {
    type: 'choice',
    instructions:
      'The highest mana value the ask allows. "a one-drop" means 1, "cheap" means 2, "under 3" means 2, ' +
      '"a 5-drop" means 5.',
    criteria: {
      any: 'the ask sets no upper limit on cost',
      ...Object.fromEntries(MAX_MANA.map((n) => [n, `${n} mana or less`])),
    },
  },
  minMana: {
    type: 'choice',
    instructions:
      'The lowest mana value the ask wants. Most asks set none; "a 5-drop" means 5, "big", ' +
      '"expensive" or "the top of the curve" means 5.',
    criteria: {
      any: 'the ask sets no lower limit on cost',
      ...Object.fromEntries(MIN_MANA.map((n) => [n, `${n} mana or more`])),
    },
  },
  type: {
    type: 'choice',
    instructions: 'Which card type does the ask name?',
    criteria: {
      any: 'no card type is named',
      ...Object.fromEntries(TYPES.map((type) => [type, `${type.toLowerCase()}s`])),
    },
  },
  ...Object.fromEntries(
    COLORS.map((color) => [
      `color${color}`,
      {
        type: 'noul',
        instructions: `Does the ask itself name the colour ${COLOR_NAMES[color]} (or mono-${COLOR_NAMES[color]}, or a guild that includes it)?`,
      },
    ]),
  ),
  owned: {
    type: 'noul',
    instructions: 'Does the ask want only cards the user already owns?',
  },
};

export interface Intent {
  /** The filter the ask means. */
  readonly filter: CardFilter;
  /** Roles worth a nudge in the order, with how sure Clef is of each. */
  readonly boosts: Readonly<Partial<Record<Role, number>>>;
  /** Whether the colours came from the ask (`ask`), the deck (`deck`), or neither. */
  readonly colorsFrom: 'ask' | 'deck' | null;
}

export interface ClassifiedAsk extends Intent {
  readonly costUsd: number;
  readonly cached: boolean;
}

/** The text Clef reads: the ask, then the deck when there is one. */
export function intentState(ask: string, deck: DeckContext | null): string {
  return [`Ask: ${ask.trim()}`, ...(deck === null ? [] : ['', deck.summary])].join('\n');
}

/** A choice's pick, when Clef is sure enough of it and it is not `any`/`none`. */
function picked(answer: Answer | undefined): string | null {
  if (answer?.type !== 'choice') return null;
  const choice = answer.choice;
  if (choice === 'any' || choice === 'none') return null;
  return (answer.probabilities[choice] ?? 0) >= CHOICE_FLOOR ? choice : null;
}

/** What Clef's answers mean, with the deck's colours for an ask that names none. */
export function intentFromAnswers(
  answers: Readonly<Record<string, Answer>>,
  deckColors: readonly Color[] = [],
): Intent {
  const role = picked(answers['role']);
  const maxMana = picked(answers['maxMana']);
  const minMana = picked(answers['minMana']);
  const type = picked(answers['type']);
  const askColors = COLORS.filter((color) => {
    const answer = answers[`color${color}`];
    return answer?.type === 'noul' && answer.noul >= COLOR_FLOOR;
  });
  const colors = askColors.length > 0 ? askColors : deckColors;
  const owned = answers['owned'];

  let min = minMana === null ? undefined : Number(minMana);
  const max = maxMana === null ? undefined : Number(maxMana);
  if (min !== undefined && max !== undefined && min > max) min = undefined;

  const boosts: Partial<Record<Role, number>> = {};
  const roleAnswer = answers['role'];
  if (roleAnswer?.type === 'choice') {
    for (const name of ROLES) {
      const p = roleAnswer.probabilities[name] ?? 0;
      if (p >= BOOST_FLOOR) boosts[name] = p;
    }
  }

  return {
    filter: {
      ...(role === null ? {} : { roles: [role] }),
      ...(colors.length > 0 ? { colors } : {}),
      ...(min === undefined ? {} : { minManaValue: min }),
      ...(max === undefined ? {} : { maxManaValue: max }),
      ...(type === null ? {} : { types: [type] }),
      ...(owned?.type === 'noul' && owned.noul >= COLOR_FLOOR ? { ownedOnly: true } : {}),
    },
    boosts,
    colorsFrom: askColors.length > 0 ? 'ask' : deckColors.length > 0 ? 'deck' : null,
  };
}

export interface ClassifyAskOptions {
  readonly deck?: DeckContext | null;
  readonly cacheDir?: string;
}

/** Read an ask into a filter and boosts: one Clef call, or none when it is cached. */
export async function classifyAsk(
  classifier: Classifier,
  ask: string,
  options: ClassifyAskOptions = {},
): Promise<ClassifiedAsk> {
  const deck = options.deck ?? null;
  const result = await classifyCached(
    classifier,
    intentState(ask, deck),
    INTENT_QUESTIONS,
    options.cacheDir ?? DEFAULT_INTENT_CACHE_DIR,
  );
  return {
    ...intentFromAnswers(result.answers, deck?.colors ?? []),
    costUsd: result.costUsd,
    cached: result.cached,
  };
}
