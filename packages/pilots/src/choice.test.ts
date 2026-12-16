/**
 * The answer sheet, held to the three mistakes mage-bench measured.
 *
 * Their error statistics say where an LLM pilot actually loses games: it answers
 * a mulligan as if it were a yes/no question, it declares a block the rules
 * forbid, and it reads a creature's size off the wrong line. Each of those is a
 * `describe` here. The first two are structural and this file proves they are
 * impossible or caught; the third is a prompt property and this file proves the
 * prompt carries the facts to get it right.
 */
import { describe, expect, it } from 'vitest';

import { type CardView, type DecisionRequest, type PlayerView } from '@mtg-lab/engine-client';
import { z } from 'zod';

import { IllegalAnswerError, choiceSchema } from './choice.js';
import { type OracleEntry, renderContext, renderDecision } from './render.js';
import {
  EMPTY_REQUEST,
  NORTH,
  SAMPLE_ORACLE,
  SAMPLE_REQUESTS,
  SOUTH,
  sampleRequest,
  sampleView,
} from './samples.fixtures.js';

/** The schema for a request, which every test here has one of. */
function schemaFor(request: DecisionRequest): NonNullable<ReturnType<typeof choiceSchema>> {
  const schema = choiceSchema(request);
  if (schema === undefined) throw new Error(`${request.kind} has nothing to choose from`);
  return schema;
}

/** The `enum` a field is given on the wire, as the API is told it. */
function enumOf(request: DecisionRequest, field: string): unknown {
  const json = z.toJSONSchema(schemaFor(request).schema) as {
    properties?: Record<string, { enum?: unknown; items?: { enum?: unknown } }>;
  };
  const property = json.properties?.[field];
  return property?.enum ?? property?.items?.enum;
}

describe('the enum is the whole legal set', () => {
  it('offers a priority answer exactly the ids the request offered', () => {
    const request = sampleRequest('priority');
    expect(enumOf(request, 'choice')).toEqual(['cast:30', 'land:31', 'activate:22:0', 'pass']);
  });

  it('refuses an id that was not offered', () => {
    const schema = schemaFor(sampleRequest('priority'));
    expect(schema.schema.safeParse({ choice: 'cast:99', reasoning: 'bolt it' }).success).toBe(
      false,
    );
    expect(schema.schema.safeParse({ choice: 'pass', reasoning: 'nothing to do' }).success).toBe(
      true,
    );
  });

  it('turns an accepted answer into the decision the engine asked for', () => {
    expect(schemaFor(sampleRequest('priority')).read({ choice: 'land:31', reasoning: '' })).toEqual(
      {
        kind: 'priority',
        option: 'land:31',
      },
    );
  });

  it('bounds a list of ids to the ids on offer', () => {
    expect(enumOf(sampleRequest('chooseTargets'), 'ids')).toEqual(['object:21', 'player:1']);
  });

  it('caps reasoning, so a pilot cannot write an essay on the clock', () => {
    const schema = schemaFor(sampleRequest('priority'));
    const essay = { choice: 'pass', reasoning: 'x'.repeat(601) };
    expect(schema.schema.safeParse(essay).success).toBe(false);
  });

  it('has nothing to ask when a request offers nothing', () => {
    expect(choiceSchema(EMPTY_REQUEST)).toBeUndefined();
  });
});

describe('the prompt and the schema name the same fields', () => {
  /**
   * The invariant this module claims, checked for every kind the protocol has.
   *
   * `render.ts` writes a `Respond:` line telling the model which fields to fill
   * in; `choice.ts` builds the schema it is graded against. Nothing makes those
   * two agree but this: rename a field on either side and one stops naming the
   * other's, with no compile error anywhere in between.
   */
  it.each(SAMPLE_REQUESTS.map((request) => [request.kind, request] as const))(
    '%s',
    (_kind, request) => {
      const schema = choiceSchema(request);
      if (schema === undefined) return;
      const respond = renderDecision(sampleView(), request, renderContext(SAMPLE_ORACLE))
        .split('\n')
        .find((line) => line.startsWith('  Respond: '));
      expect(respond).toBeDefined();

      const json = z.toJSONSchema(schema.schema) as { properties?: Record<string, unknown> };
      const fields = Object.keys(json.properties ?? {}).filter((it) => it !== 'reasoning');
      expect(fields.length).toBeGreaterThan(0);
      for (const field of fields) expect(respond, field).toContain(`${field}=`);
    },
  );
});

describe('mulligan is keep-or-mulligan, never yes-or-no', () => {
  const request = sampleRequest('mulligan');

  it('gives the model those two words and no others', () => {
    expect(enumOf(request, 'choice')).toEqual(['keep', 'mulligan']);
  });

  it('refuses yes and no, which is the confusion the benchmark measures', () => {
    const schema = schemaFor(request);
    for (const choice of ['yes', 'no', 'true', 'false', 'Keep']) {
      expect(schema.schema.safeParse({ choice, reasoning: 'keeping' }).success).toBe(false);
    }
  });

  it('does not invert the answer on the way to the engine', () => {
    const schema = schemaFor(request);
    expect(schema.read({ choice: 'keep', reasoning: '' })).toEqual({
      kind: 'mulligan',
      option: 'keep',
    });
    expect(schema.read({ choice: 'mulligan', reasoning: '' })).toEqual({
      kind: 'mulligan',
      option: 'mulligan',
    });
  });

  it('says both words in the prompt it is answering', () => {
    const rendered = renderDecision(sampleView(), request, renderContext(SAMPLE_ORACLE));
    expect(rendered).toContain('Respond: choice=keep or choice=mulligan');
    expect(rendered).toContain('[id=keep]');
    expect(rendered).toContain('[id=mulligan]');
  });
});

describe('blocks are pairs, and a pair can be wrong', () => {
  const request = sampleRequest('declareBlockers');

  it('reads blocker:attacker in that order, through ids that contain colons', () => {
    // `card:21:card:12` has three colons and only the middle one separates the
    // pair; which it is can only be told from the ids the request offered.
    expect(schemaFor(request).read({ blocks: 'card:21:card:12', reasoning: '' })).toEqual({
      kind: 'declareBlockers',
      blocks: [{ blocker: 'card:21', attacker: 'card:12' }],
    });
  });

  it('takes an empty field as blocking with nobody', () => {
    expect(schemaFor(request).read({ blocks: '', reasoning: '' })).toEqual({
      kind: 'declareBlockers',
      blocks: [],
    });
  });

  it('refuses a blocker the request did not offer, with the reason in words', () => {
    expect(() => schemaFor(request).read({ blocks: 'card:99:card:12', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
    expect(() => schemaFor(request).read({ blocks: 'card:99:card:12', reasoning: '' })).toThrow(
      /is not a blocking creature:attacker pair that was offered/u,
    );
  });

  it('refuses the pair reversed, which is the other half of the same mistake', () => {
    // attacker:blocker — the right ids in the wrong order. No candidate blocker
    // is called `card:12`, so it is caught rather than sent.
    expect(() => schemaFor(request).read({ blocks: 'card:12:card:21', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
  });

  it('refuses something that is not a pair at all', () => {
    expect(() => schemaFor(request).read({ blocks: 'card:21', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
  });

  it('refuses a block the request never put on the table, even of ids it did', () => {
    // `card:21` may block `card:12` and nothing else. Pairing it with the other
    // attacker uses two ids that both appear, in a combination that does not.
    expect(() => schemaFor(request).read({ blocks: 'card:21:card:13', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
  });

  /**
   * Menace, which the request now states rather than implies.
   *
   * MTG-17 put `minBlockers` on every attacker — two for menace, one otherwise —
   * so refusing a one-creature block on a menace attacker is checking a bound
   * the engine handed over, not deciding a rule in TypeScript. It is the one
   * blocking mistake ids alone cannot catch: each half of a menace block is
   * individually a pair that was offered.
   */
  describe('menace', () => {
    const menaced: DecisionRequest = {
      kind: 'declareBlockers',
      player: SOUTH,
      attackers: [
        {
          attacker: { id: 'card:13', text: 'Grizzly Bears 2/2' },
          blockers: [
            { id: 'card:21', text: 'Wall of Wood 0/3' },
            { id: 'card:22', text: 'Llanowar Elves 1/1' },
          ],
          minBlockers: 2,
        },
      ],
    };

    it('refuses one blocker on an attacker that needs two', () => {
      expect(() => schemaFor(menaced).read({ blocks: 'card:21:card:13', reasoning: '' })).toThrow(
        /needs 2 blockers at once or none; 1 was named/u,
      );
    });

    it('takes two, which is the legal way to do it', () => {
      expect(
        schemaFor(menaced).read({ blocks: 'card:21:card:13,card:22:card:13', reasoning: '' }),
      ).toEqual({
        kind: 'declareBlockers',
        blocks: [
          { blocker: 'card:21', attacker: 'card:13' },
          { blocker: 'card:22', attacker: 'card:13' },
        ],
      });
    });

    it('takes none, which is the other legal way', () => {
      expect(schemaFor(menaced).read({ blocks: '', reasoning: '' })).toEqual({
        kind: 'declareBlockers',
        blocks: [],
      });
    });

    it('still puts the keyword in front of the pilot, so it can see why', () => {
      const menacer: OracleEntry = {
        name: 'Savannah Lions',
        manaCost: '{W}',
        typeLine: 'Creature — Cat',
        power: '2',
        toughness: '1',
        oracleText: 'Menace (This creature can’t be blocked except by two or more creatures.)',
      };
      const oracle = (name: string): OracleEntry | undefined =>
        name === 'Savannah Lions' ? menacer : SAMPLE_ORACLE(name);

      const rendered = renderDecision(sampleView(), request, renderContext(oracle));
      expect(rendered).toContain('## Card Reference');
      expect(rendered).toContain('except by two or more creatures');
      expect(rendered).toContain('Respond: blocks=<blocker>:<attacker>');
    });
  });
});

describe('damage assignment is arithmetic the pilot can get wrong', () => {
  const twoBlockers: DecisionRequest = {
    kind: 'assignCombatDamage',
    player: NORTH,
    attacker: { id: 'card:13', text: 'Grizzly Bears 2/2' },
    amount: 2,
    blockers: [
      { object: { id: 'card:21', text: 'Wall of Wood 0/3' }, lethal: 3 },
      { object: { id: 'card:22', text: 'Llanowar Elves 1/1' }, lethal: 1 },
    ],
    trampleTo: null,
  };

  it('orders the assignments the way the request listed the blockers', () => {
    expect(schemaFor(twoBlockers).read({ amounts: 'card:22:1,card:21:1', reasoning: '' })).toEqual({
      kind: 'assignCombatDamage',
      assignments: [
        { object: 'card:21', amount: 1 },
        { object: 'card:22', amount: 1 },
      ],
    });
  });

  it('refuses a total that is not the damage on offer', () => {
    expect(() =>
      schemaFor(twoBlockers).read({ amounts: 'card:21:2,card:22:1', reasoning: '' }),
    ).toThrow(/must sum to 2, not 3/u);
  });

  it('gives a blocker nothing rather than demanding an explicit zero', () => {
    expect(schemaFor(twoBlockers).read({ amounts: 'card:21:2', reasoning: '' })).toEqual({
      kind: 'assignCombatDamage',
      assignments: [
        { object: 'card:21', amount: 2 },
        { object: 'card:22', amount: 0 },
      ],
    });
  });

  it('refuses an id the request never offered', () => {
    expect(() => schemaFor(twoBlockers).read({ amounts: 'card:99:2', reasoning: '' })).toThrow(
      /does not start with one of the ids on offer/u,
    );
  });

  describe('trample', () => {
    const trampler: DecisionRequest = {
      ...twoBlockers,
      amount: 5,
      blockers: [{ object: { id: 'card:21', text: 'Wall of Wood 0/3' }, lethal: 3 }],
      trampleTo: { id: 'player:1', text: 'South' },
    };

    it('lets the excess go to the player the request named', () => {
      expect(schemaFor(trampler).read({ amounts: 'card:21:3,player:1:2', reasoning: '' })).toEqual({
        kind: 'assignCombatDamage',
        assignments: [
          { object: 'card:21', amount: 3 },
          { object: 'player:1', amount: 2 },
        ],
      });
    });

    it('leaves the player out of the answer when nothing spills over', () => {
      expect(schemaFor(trampler).read({ amounts: 'card:21:5', reasoning: '' })).toEqual({
        kind: 'assignCombatDamage',
        assignments: [{ object: 'card:21', amount: 5 }],
      });
    });

    it('refuses to trample over a blocker that has not been dealt lethal', () => {
      expect(() =>
        schemaFor(trampler).read({ amounts: 'card:21:2,player:1:3', reasoning: '' }),
      ).toThrow(/card:21 needs 3 damage before any tramples over/u);
    });
  });
});

describe('a payment is one of the plans the engine checked', () => {
  /** Three plans, the last one cracking a Treasure, as `plans_for` orders them. */
  const request: Extract<DecisionRequest, { kind: 'payMana' }> = {
    kind: 'payMana',
    player: NORTH,
    source: { id: 30, zcc: 1 },
    remaining: '{1}{G}',
    options: [
      { id: 'activate:10:0:G', text: '{G}' },
      { id: 'activate:11:0:G', text: '{G}' },
      { id: 'activate:12:0:W', text: '{W}' },
      ...['W', 'U', 'B', 'R', 'G'].map((mana) => ({
        id: `activate:13:0:${mana}`,
        text: `{${mana}}`,
      })),
    ],
    plans: [
      ['activate:10:0:G', 'activate:11:0:G'],
      ['activate:10:0:G', 'activate:12:0:W'],
      ['activate:10:0:G', 'activate:13:0:G'],
    ],
  };

  /**
   * Every answer the grammar can produce. The field is an integer with both
   * bounds in the schema, so the answers are exactly the integers between
   * them — read off the JSON Schema the API is given, not off the request.
   */
  function everyAnswer(schema: ReturnType<typeof schemaFor>): number[] {
    const json = z.toJSONSchema(schema.schema) as {
      properties?: Record<string, { type?: string; minimum?: number; maximum?: number }>;
    };
    const field = json.properties?.plan;
    expect(field?.type).toBe('integer');
    const { minimum = Number.NaN, maximum = Number.NaN } = field ?? {};
    return Array.from({ length: maximum - minimum + 1 }, (_, index) => minimum + index);
  }

  it('can generate no answer that is not a whole plan', () => {
    for (const asked of [request, sampleRequest('payMana')]) {
      const schema = schemaFor(asked);
      const answers = everyAnswer(schema);
      expect(answers).toHaveLength(asked.plans.length);
      for (const plan of answers) {
        const decision = schema.read({ plan, reasoning: '' });
        expect(decision.kind).toBe('payMana');
        // Legal is what the engine was shown to take: one of its own plans,
        // id for id, and nothing assembled out of `options`.
        if (decision.kind === 'payMana') expect(asked.plans).toContainEqual(decision.ids);
      }
    }
  });

  it('refuses a plan number that was not offered, and a list of ids', () => {
    const schema = schemaFor(request);
    for (const plan of [-1, 3, 1.5]) {
      expect(schema.schema.safeParse({ plan, reasoning: '' }).success, String(plan)).toBe(false);
    }
    expect(
      schema.schema.safeParse({ ids: ['activate:10:0:G', 'activate:11:0:G'], reasoning: '' })
        .success,
    ).toBe(false);
  });

  it('answers a payment the pool covers with the one plan that taps nothing', () => {
    const schema = schemaFor({ ...request, remaining: '', plans: [[]] });
    expect(everyAnswer(schema)).toEqual([0]);
    expect(schema.read({ plan: 0, reasoning: '' })).toEqual({ kind: 'payMana', ids: [] });
  });
});

describe('a bounded list is bounded', () => {
  it('will not generate too few or too many, because the length is in the grammar', () => {
    const schema = schemaFor(sampleRequest('bottomCards'));
    expect(schema.schema.safeParse({ ids: [], reasoning: '' }).success).toBe(false);
    expect(schema.schema.safeParse({ ids: ['card:30', 'card:31'], reasoning: '' }).success).toBe(
      false,
    );
    expect(schema.read({ ids: ['card:30'], reasoning: '' })).toEqual({
      kind: 'bottomCards',
      ids: ['card:30'],
    });
  });

  it('refuses the same choice named twice', () => {
    const schema = schemaFor(sampleRequest('chooseMode'));
    expect(() => schema.read({ ids: ['mode:0', 'mode:0'], reasoning: '' })).toThrow(/twice/u);
  });

  it('refuses an arrangement that loses a card', () => {
    const schema = schemaFor(sampleRequest('arrangeCards'));
    expect(() => schema.read({ top: ['card:40'], rest: [], reasoning: '' })).toThrow(
      /card:41 appears in neither/u,
    );
    expect(schema.read({ top: ['card:41'], rest: ['card:40'], reasoning: '' })).toEqual({
      kind: 'arrangeCards',
      top: ['card:41'],
      rest: ['card:40'],
    });
  });

  it('bounds X to the range the engine gave', () => {
    const schema = schemaFor(sampleRequest('chooseX'));
    expect(schema.schema.safeParse({ value: 4, reasoning: '' }).success).toBe(false);
    expect(schema.schema.safeParse({ value: 3, reasoning: '' }).success).toBe(true);
  });
});

describe('the board line is where power and toughness come from', () => {
  /**
   * The third failure mode: reading a creature's size off the card reference.
   *
   * `Grizzly Bears` is printed 2/2 and the reference says so, but the one on the
   * battlefield has a point of damage on it and dies to one more. Both facts are
   * in the prompt, and the board line is the one that is current. When counters
   * reach `CardView` in M2 this is where `+1/+1=2` gets asserted as well.
   */
  it('shows damage on the permanent, not on the printed reference', () => {
    const rendered = renderDecision(
      sampleView(),
      sampleRequest('declareBlockers'),
      renderContext(SAMPLE_ORACLE),
    );
    expect(rendered).toContain('Grizzly Bears 2/2 (tapped, dmg=1)');
    expect(rendered).toContain('- Grizzly Bears {1}{G} -- Creature — Bear 2/2');
  });

  it('keeps a permanent that has grown ahead of the reference that printed it', () => {
    // A `CardView` whose power and toughness differ from the printed ones is
    // what the layer system produces; the render prints what it is handed.
    const grown: CardView = {
      controller: SOUTH,
      damage: 0,
      name: 'Wall of Wood',
      object: { id: 21, zcc: 1 },
      power: '2',
      summoningSick: false,
      tapped: false,
      token: false,
      toughness: '5',
      typeLine: 'Creature — Wall',
      types: ['creature'],
    };
    const view: PlayerView = sampleView();
    const grownView: PlayerView = {
      ...view,
      battlefield: view.battlefield.map((card) => (card.object.id === 21 ? grown : card)),
    };

    const rendered = renderDecision(
      grownView,
      sampleRequest('declareBlockers'),
      renderContext(SAMPLE_ORACLE),
    );
    expect(rendered).toContain('Wall of Wood 2/5');
    expect(rendered).toContain('- Wall of Wood {G} -- Creature — Wall 0/3');
  });
});
