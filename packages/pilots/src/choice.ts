/**
 * The answer sheet a model is allowed to fill in.
 *
 * One zod schema per decision, built from *that* decision's legal ids, so the
 * structured-output grammar refuses an illegal answer before it is ever
 * generated. mage-bench's error statistics are mostly answers in the shape of a
 * different question — an id that was not on offer, a `yes` to a keep-or-
 * mulligan — and an enum built per request makes the whole category impossible
 * rather than merely detectable.
 *
 * Three fields are the exception, and it is a deliberate one. `attackers`,
 * `blocks` and `amounts` pair two objects at a time, and a schema *could*
 * express that as an array of two-field objects — but `docs/plan.md` settles it
 * the other way ("flat-string answers, never nested JSON"), on mage-bench's
 * published error statistics, so they stay the `a:b,c:d` strings the renderer's
 * `Respond:` line already asks for and are validated below. They are therefore
 * the only three fields an answer can get wrong, which is why the one retry
 * exists. If that trade ever stops paying, the change is here and in
 * `render.ts`, together.
 *
 * Every field is named exactly as the `Respond:` line names it: the prompt the
 * model reads and the schema it fills in are then the same document, and
 * `choice.test.ts` holds the two to each other for every request kind.
 *
 * Nothing here knows any Magic. Bounds, permutations and sums are checked
 * because the protocol states them; whether a block is legal against menace is
 * the engine's to say, and TypeScript does not implement rules.
 */
import { z } from 'zod';

import type { Choice, Decision, DecisionRequest, ObjectRef } from '@mtg-lab/engine-client';

/** How long a model's account of its own decision may be. */
export const REASONING_LIMIT = 600;

/** An answer the pilot will not send to the engine, and why. */
export class IllegalAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IllegalAnswerError';
  }
}

/** The schema for one decision, and the reader that turns an answer into one. */
export interface ChoiceSchema {
  /** What the model fills in; the grammar the structured output is generated against. */
  readonly schema: z.ZodType;
  /**
   * The answer, as a {@link Decision}.
   *
   * Validates against {@link schema} first, so what a reader sees has already
   * been through the same check the API's grammar enforces and the only thing
   * left to say no to is a rule the schema cannot express. Throws
   * {@link IllegalAnswerError} either way.
   */
  read(output: unknown): Decision;
}

/**
 * The schema for a request, or `undefined` when there is nothing to ask.
 *
 * A request that offers no ids — nothing to target, no mana ability to
 * activate — has exactly one answer, and an empty `z.enum` is not a schema. The
 * caller answers those itself rather than paying for a round trip to be told so.
 */
export function choiceSchema(request: DecisionRequest): ChoiceSchema | undefined {
  switch (request.kind) {
    case 'priority':
      return option(request.options, (id) => ({ kind: 'priority', option: id }));

    case 'mulligan':
      return option(request.options, (id) => ({ kind: 'mulligan', option: id }));

    case 'yesNo':
      return build({ yes: z.boolean().describe('true for yes, false for no') }, (output) => ({
        kind: 'yesNo',
        yes: output.yes,
      }));

    case 'chooseX':
      return build(
        {
          value: z
            .number()
            .int()
            .min(request.min)
            .max(request.max)
            .describe(
              `the value of {X}, between ${String(request.min)} and ${String(request.max)}`,
            ),
        },
        (output) => ({ kind: 'chooseX', value: output.value }),
      );

    case 'bottomCards':
      return idList(request.choices, request.count, request.count, (ids) => ({
        kind: 'bottomCards',
        ids,
      }));

    case 'chooseTargets':
      return idList(request.legal, request.min, request.max, (ids) => ({
        kind: 'chooseTargets',
        ids,
      }));

    case 'chooseMode':
      return idList(request.options, request.min, request.max, (ids) => ({
        kind: 'chooseMode',
        ids,
      }));

    case 'chooseCards':
      return idList(request.choices, request.min, request.max, (ids) => ({
        kind: 'chooseCards',
        ids,
      }));

    case 'payAdditional':
      return idList(request.options, 0, request.options.length, (ids) => ({
        kind: 'payAdditional',
        ids,
      }));

    case 'payMana':
      return idList(request.options, 1, request.options.length, (ids) => ({
        kind: 'payMana',
        ids,
      }));

    case 'orderTriggers':
      return idList(request.triggers, request.triggers.length, request.triggers.length, (ids) => ({
        kind: 'orderTriggers',
        ids,
      }));

    case 'arrangeCards':
      return arrangement(request.cards);

    case 'declareAttackers':
      return pairs(
        'attackers',
        '<creature>:<defender>, e.g. "12:1,13:1"; empty to attack with nobody',
        (entries) => ({
          kind: 'declareAttackers',
          attackers: entries.map(([attacker, defender]) => ({
            attacker: within(attacker, refIds(request.candidates), 'attacking creature'),
            defender: within(defender, request.defenders.map(String), 'defender'),
          })),
        }),
      );

    case 'declareBlockers':
      return pairs(
        'blocks',
        '<blocker>:<attacker>, e.g. "21:12"; empty to block with nobody',
        (entries) => ({
          kind: 'declareBlockers',
          blocks: entries.map(([blocker, attacker]) => ({
            blocker: within(blocker, refIds(request.candidates), 'blocking creature'),
            attacker: within(attacker, refIds(request.attackers), 'attacker'),
          })),
        }),
      );

    case 'assignCombatDamage':
      return pairs(
        'amounts',
        `<blocker>:<amount>, one per blocker, summing to ${String(request.amount)}`,
        (entries) => ({
          kind: 'assignCombatDamage',
          assignments: damage(entries, refIds(request.blockers), request.amount),
        }),
      );
  }
}

/** A single id out of the ones a request offered. */
function option(
  options: readonly Choice[],
  decide: (id: string) => Decision,
): ChoiceSchema | undefined {
  const ids = options.map((it) => it.id);
  if (ids.length === 0) return undefined;
  return build({ choice: enumOf(ids, 'the id of the option taken') }, (output) =>
    decide(output.choice),
  );
}

/** Some of the ids a request offered, in the order they were chosen. */
function idList(
  choices: readonly Choice[],
  min: number,
  max: number,
  decide: (ids: string[]) => Decision,
): ChoiceSchema | undefined {
  const ids = choices.map((it) => it.id);
  if (ids.length === 0) return undefined;
  return build(
    {
      ids: z
        .array(enumOf(ids, 'an id from the Choices line'))
        .min(min)
        .max(max)
        .describe(`${howMany(min, max)} ids, in the order they were chosen`),
    },
    (output) => decide(distinct(output.ids)),
  );
}

/** Every card in exactly one of two lists. */
function arrangement(cards: readonly Choice[]): ChoiceSchema | undefined {
  const ids = cards.map((it) => it.id);
  if (ids.length === 0) return undefined;
  const id = (what: string): z.ZodArray<z.ZodType<string>> =>
    z.array(enumOf(ids, 'a card id from the Choices line')).max(ids.length).describe(what);
  return build(
    {
      top: id('the cards that stay on top of the library, topmost first'),
      rest: id('the cards that go elsewhere — the bottom of the library, or the graveyard'),
    },
    (output) => {
      partition([...output.top, ...output.rest], ids);
      return { kind: 'arrangeCards', top: output.top, rest: output.rest };
    },
  );
}

/** One flat `a:b,c:d` field, split into pairs. */
function pairs(
  field: string,
  shape: string,
  decide: (entries: readonly [string, string][]) => Decision,
): ChoiceSchema {
  return build({ [field]: z.string().describe(shape) }, (output) =>
    decide(splitPairs(String(output[field]), field)),
  );
}

/**
 * A schema out of its fields, with the `reasoning` every answer carries.
 *
 * The same schema does both jobs: it is what the API generates against, and it
 * is what {@link ChoiceSchema.read} validates with. So a reader is handed fields
 * that are already the right types and only has to say no to the rules a JSON
 * schema cannot state — a permutation, a sum, a pair whose halves must both name
 * something real.
 */
function build<S extends z.ZodRawShape>(
  fields: S,
  read: (output: z.output<z.ZodObject<S>> & { reasoning: string }) => Decision,
): ChoiceSchema {
  const schema = z.object({
    ...fields,
    reasoning: z
      .string()
      .max(REASONING_LIMIT)
      .describe(`why this decision, in at most ${String(REASONING_LIMIT)} characters`),
  });
  return {
    schema,
    read(output: unknown): Decision {
      const parsed = schema.safeParse(output);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new IllegalAnswerError(
          issue === undefined
            ? 'the answer did not fit the schema'
            : `${issue.path.join('.') || 'the answer'}: ${issue.message}`,
        );
      }
      // `z.object` always yields a plain object; the cast names what the parse
      // already proved, in the one place it has to be said.
      return read(parsed.data as z.output<z.ZodObject<S>> & { reasoning: string });
    },
  };
}

/** `exactly 2`, or `between 1 and 3`. */
function howMany(min: number, max: number): string {
  return min === max ? `exactly ${String(min)}` : `between ${String(min)} and ${String(max)}`;
}

/** `z.enum` over ids the caller has already checked is not empty. */
function enumOf(ids: readonly string[], describe: string): z.ZodType<string> {
  return z.enum([...ids] as [string, ...string[]]).describe(describe);
}

/** The ids of some objects, as a decision spells them. */
function refIds(refs: readonly ObjectRef[]): string[] {
  return refs.map((ref) => String(ref.id));
}

/**
 * The ids, if none is named twice.
 *
 * How *many* there must be is on the schema itself (`.min`/`.max`), so a
 * wrong-length list is one the grammar never generates. That a choice may not be
 * taken twice is not something a JSON schema can say, so it is said here.
 */
function distinct(ids: readonly string[]): string[] {
  if (new Set(ids).size !== ids.length) {
    throw new IllegalAnswerError('ids must not name the same choice twice');
  }
  return [...ids];
}

/** Every id exactly once, between them. */
function partition(given: readonly string[], all: readonly string[]): void {
  if (new Set(given).size !== given.length) {
    throw new IllegalAnswerError('top and rest must not name the same card twice');
  }
  const missing = all.filter((id) => !given.includes(id));
  if (missing.length > 0) {
    throw new IllegalAnswerError(
      `every card must appear in top or rest; ${missing.join(', ')} appears in neither`,
    );
  }
}

/** `a:b,c:d` as pairs; an empty field is no pairs at all. */
function splitPairs(value: string, field: string): [string, string][] {
  const trimmed = value.trim();
  if (trimmed === '') return [];
  return trimmed.split(',').map((entry) => {
    const parts = entry.split(':').map((part) => part.trim());
    const [left, right] = parts;
    if (
      parts.length !== 2 ||
      left === undefined ||
      right === undefined ||
      left === '' ||
      right === ''
    ) {
      throw new IllegalAnswerError(`${field} entry "${entry.trim()}" is not <id>:<id>`);
    }
    return [left, right];
  });
}

/** The id, if it is one of the ones on offer. */
function within(id: string, legal: readonly string[], what: string): string {
  if (!legal.includes(id)) {
    throw new IllegalAnswerError(
      `"${id}" is not one of the ${what} ids on offer (${legal.join(', ')})`,
    );
  }
  return id;
}

/** Damage assignments, one per blocker in the request's order, summing to `amount`. */
function damage(
  entries: readonly [string, string][],
  blockers: readonly string[],
  amount: number,
): { object: string; amount: number }[] {
  const given = new Map<string, number>();
  for (const [object, value] of entries) {
    within(object, blockers, 'blocker');
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new IllegalAnswerError(`"${value}" is not a whole number of damage for ${object}`);
    }
    given.set(object, (given.get(object) ?? 0) + parsed);
  }
  const missing = blockers.filter((id) => !given.has(id));
  if (missing.length > 0) {
    throw new IllegalAnswerError(
      `amounts must name every blocker; ${missing.join(', ')} is missing`,
    );
  }
  const assignments = blockers.map((object) => ({ object, amount: given.get(object) ?? 0 }));
  const total = assignments.reduce((sum, it) => sum + it.amount, 0);
  if (total !== amount) {
    throw new IllegalAnswerError(`amounts must sum to ${String(amount)}, not ${String(total)}`);
  }
  return assignments;
}
