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
 * Nothing here knows any Magic. Everything checked below is a bound the request
 * itself carries — which ids were offered and, for combat, which *pairs* of them
 * were, since MTG-17 gives every attacker its own defenders and every attacker
 * its own blockers. `payMana` is the same discipline one step further: which set
 * of mana abilities covers a cost is arithmetic this file will not do, so the
 * request carries the set the *engine* worked out (`payable`) and the schema
 * quotes it. `minBlockers` is the same kind of fact: the engine says two
 * for menace and one otherwise, so refusing a lone blocker on a menace attacker
 * is reading a number off the request, not knowing what menace is. Which
 * creature has evasion, what counts as lethal, whether trample may spill over —
 * all of that is decided in Rust and only printed here.
 */
import { z } from 'zod';

import type { Choice, Decision, DecisionRequest } from '@mtg-lab/engine-client';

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
      // A payment is all-or-nothing — the engine takes the whole list as one
      // plan and refuses a set that does not cover the cost — so the one thing
      // the grammar can do about it is put the answer in front of the model:
      // `payable` is the engine's own solver over these same lands, and the
      // description names it. The enum stays the full `options` list, because
      // wanting *different* lands is the only reason this question is asked by
      // hand at all; a model with no such reason copies `payable` and is right.
      return idList(
        request.options,
        1,
        request.options.length,
        (ids) => ({ kind: 'payMana', ids }),
        request.payable.length === 0
          ? `nothing the engine found pays ${request.remaining}; name a set that does`
          : `${request.payable.join(',')} pays ${request.remaining}${floating(request.pool)}`,
      );

    case 'orderTriggers':
      return idList(request.triggers, request.triggers.length, request.triggers.length, (ids) => ({
        kind: 'orderTriggers',
        ids,
      }));

    case 'arrangeCards':
      return arrangement(request.cards);

    case 'declareAttackers': {
      // Who a creature may attack is per creature, not a flat list: the request
      // gives each candidate its own `defenders`, and pairing them off any other
      // way would offer combinations the engine never put on the table.
      const legal = new Map(
        request.candidates.map((it) => [it.attacker.id, it.defenders.map((to) => to.id)]),
      );
      return pairs(
        'attackers',
        '<creature>:<defender> pairs, each id exactly as the Choices line printed it; empty to attack with nobody',
        (entries) => ({
          kind: 'declareAttackers',
          attackers: resolve(entries, legal, 'attacker', 'defender').map(
            ([attacker, defender]) => ({ attacker, defender }),
          ),
        }),
      );
    }

    case 'declareBlockers': {
      // Indexed the other way round from the request, which lists blockers under
      // the attacker they may block; an answer names the blocker first.
      const legal = new Map<string, string[]>();
      for (const option of request.attackers) {
        for (const blocker of option.blockers) {
          legal.set(blocker.id, [...(legal.get(blocker.id) ?? []), option.attacker.id]);
        }
      }
      return pairs(
        'blocks',
        '<blocker>:<attacker> pairs, each id exactly as the Choices line printed it; empty to block with nobody',
        (entries) => {
          const blocks = resolve(entries, legal, 'blocking creature', 'attacker').map(
            ([blocker, attacker]) => ({ blocker, attacker }),
          );
          enough(blocks, request.attackers);
          return { kind: 'declareBlockers', blocks };
        },
      );
    }

    case 'assignCombatDamage':
      return pairs(
        'amounts',
        `<id>:<amount> pairs summing to ${String(request.amount)}, each id exactly as the Choices line printed it`,
        (entries) => ({
          kind: 'assignCombatDamage',
          assignments: damage(entries, request),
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

/**
 * Some of the ids a request offered, in the order they were chosen.
 *
 * `hint` is appended to the field's description when the request carries
 * something the count alone does not say — which set of mana abilities pays a
 * cost, say. It is guidance, not a bound: what the grammar *refuses* is still
 * only what the request refuses.
 */
function idList(
  choices: readonly Choice[],
  min: number,
  max: number,
  decide: (ids: string[]) => Decision,
  hint?: string,
): ChoiceSchema | undefined {
  const ids = choices.map((it) => it.id);
  if (ids.length === 0) return undefined;
  const what = `${howMany(min, max)} ids, in the order they were chosen`;
  return build(
    {
      ids: z
        .array(enumOf(ids, 'an id from the Choices line'))
        .min(min)
        .max(max)
        .describe(hint === undefined ? what : `${what} — ${hint}`),
    },
    (output) => decide(distinct(output.ids)),
  );
}

/** ` (you already hold {G})`, or nothing when the pool is empty. */
function floating(pool: string): string {
  return pool === '' ? '' : ` (you already hold ${pool})`;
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
  decide: (entries: readonly string[]) => Decision,
): ChoiceSchema {
  return build({ [field]: z.string().describe(shape) }, (output) =>
    decide(splitEntries(String(output[field]))),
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

/**
 * `a:b,c:d` as unsplit entries; an empty field is no entries at all.
 *
 * Only the commas are separated here, because the colon cannot be: an id is
 * `card:12` or `player:1`, so `card:12:player:1` has three of them and no rule
 * about counting says which one is the pair's. {@link resolve} and
 * {@link damage} find the split by trying each colon against the ids the request
 * actually offered, which is the only thing that can tell them apart.
 */
function splitEntries(value: string): string[] {
  const trimmed = value.trim();
  if (trimmed === '') return [];
  return trimmed.split(',').map((entry) => entry.trim());
}

/**
 * Entries split into the pair of ids the request offered, or a readable refusal.
 *
 * `legal` maps each id that may come first to the ids that may follow it, so
 * membership is checked per left-hand id rather than against one flat set. That
 * matters: which players a creature may attack, and which attackers a creature
 * may block, are per creature, and the engine has already applied every rule
 * that decides it. Accepting a pair it did not offer would be inventing one.
 */
function resolve(
  entries: readonly string[],
  legal: ReadonlyMap<string, readonly string[]>,
  leftName: string,
  rightName: string,
): [string, string][] {
  return entries.map((entry) => {
    for (let at = entry.indexOf(':'); at !== -1; at = entry.indexOf(':', at + 1)) {
      const left = entry.slice(0, at);
      const right = entry.slice(at + 1);
      if (legal.get(left)?.includes(right) === true) return [left, right];
    }
    const offered = [...legal].map(([left, rights]) => `${left}:{${rights.join('|')}}`).join(', ');
    throw new IllegalAnswerError(
      `"${entry}" is not a ${leftName}:${rightName} pair that was offered (${offered})`,
    );
  });
}

/**
 * The blocks, if every attacker that is blocked at all has enough blockers on it.
 *
 * `minBlockers` is two for menace and one otherwise, and the engine states it on
 * the request — so this is checking a bound the protocol gave, not deciding a
 * rule. It is here because it is the one blocking mistake the ids alone cannot
 * prevent: each half of a menace block is individually a pair that was offered.
 */
function enough(
  blocks: readonly { blocker: string; attacker: string }[],
  attackers: readonly { attacker: Choice; minBlockers: number }[],
): void {
  for (const option of attackers) {
    const on = blocks.filter((block) => block.attacker === option.attacker.id).length;
    if (on > 0 && on < option.minBlockers) {
      throw new IllegalAnswerError(
        `${option.attacker.text} needs ${String(option.minBlockers)} blockers at once or none; ` +
          `${String(on)} was named`,
      );
    }
  }
}

/**
 * Damage assignments in the request's order, summing to what there is to divide.
 *
 * The blockers are named by the request and so is the player trample may spill
 * over onto; anything else is refused. How the division has to respect each
 * blocker's `lethal` before trample reaches the player is the engine's rule to
 * enforce, and it is printed in the prompt rather than second-guessed here.
 */
function damage(
  entries: readonly string[],
  request: Extract<DecisionRequest, { kind: 'assignCombatDamage' }>,
): { object: string; amount: number }[] {
  const trampleTo = request.trampleTo?.id;
  const targets = request.blockers.map((it) => it.object.id);
  if (trampleTo !== undefined) targets.push(trampleTo);

  const given = new Map<string, number>();
  for (const entry of entries) {
    // Longest match first: the id is a prefix of the entry, and only the id
    // decides where the amount starts.
    const id = targets
      .filter((target) => entry.startsWith(`${target}:`))
      .sort((left, right) => right.length - left.length)[0];
    if (id === undefined) {
      throw new IllegalAnswerError(
        `"${entry}" does not start with one of the ids on offer (${targets.join(', ')})`,
      );
    }
    const value = Number(entry.slice(id.length + 1));
    if (!Number.isInteger(value) || value < 0) {
      throw new IllegalAnswerError(`"${entry}" is not a whole number of damage for ${id}`);
    }
    given.set(id, (given.get(id) ?? 0) + value);
  }

  // Every blocker, in the request's order, whether it was named or not; the
  // defending player only when trample actually put something on them.
  const assignments = request.blockers.map((it) => ({
    object: it.object.id,
    amount: given.get(it.object.id) ?? 0,
  }));
  const spill = trampleTo === undefined ? 0 : (given.get(trampleTo) ?? 0);
  if (trampleTo !== undefined && spill > 0) assignments.push({ object: trampleTo, amount: spill });

  const total = assignments.reduce((sum, it) => sum + it.amount, 0);
  if (total !== request.amount) {
    throw new IllegalAnswerError(
      `amounts must sum to ${String(request.amount)}, not ${String(total)}`,
    );
  }
  return assignments;
}
