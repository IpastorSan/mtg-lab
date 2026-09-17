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

  it('reads blocker:attacker in that order', () => {
    expect(schemaFor(request).read({ blocks: '21:12', reasoning: '' })).toEqual({
      kind: 'declareBlockers',
      blocks: [{ blocker: '21', attacker: '12' }],
    });
  });

  it('takes an empty field as blocking with nobody', () => {
    expect(schemaFor(request).read({ blocks: '', reasoning: '' })).toEqual({
      kind: 'declareBlockers',
      blocks: [],
    });
  });

  it('refuses a blocker that is not on the battlefield, with the reason in words', () => {
    expect(() => schemaFor(request).read({ blocks: '99:12', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
    expect(() => schemaFor(request).read({ blocks: '99:12', reasoning: '' })).toThrow(
      /"99" is not/u,
    );
  });

  it('refuses the pair reversed, which is the other half of the same mistake', () => {
    // `12:21` is attacker:blocker — the right ids in the wrong order. 12 is not
    // among the candidates, so it is caught rather than sent.
    expect(() => schemaFor(request).read({ blocks: '12:21', reasoning: '' })).toThrow(
      IllegalAnswerError,
    );
  });

  it('refuses something that is not a pair at all', () => {
    expect(() => schemaFor(request).read({ blocks: '21', reasoning: '' })).toThrow(
      /not <id>:<id>/u,
    );
  });

  /**
   * Menace is the engine's rule, not ours.
   *
   * `packages/pilots` never decides what is legal — MTG-17 owns blocking
   * restrictions and the bridge answers an illegal block with
   * `illegal_decision`. What this package owes the pilot is the *fact*: the
   * attacker's oracle text has to be in the prompt, in the `Card Reference`
   * section, the first time it is seen. When MTG-17 lands, the engine's
   * refusal becomes the retry this file tests above.
   */
  it('puts the menace keyword in front of the pilot before it blocks', () => {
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
    expect(rendered).toContain('Menace');
    expect(rendered).toContain('except by two or more creatures');
    // And the blocker on offer is named, so a two-creature block is expressible.
    expect(rendered).toContain('Respond: blocks=<blocker>:<attacker>');
  });
});

describe('damage assignment is arithmetic the pilot can get wrong', () => {
  const twoBlockers: DecisionRequest = {
    kind: 'assignCombatDamage',
    player: NORTH,
    attacker: { id: 13, zcc: 1 },
    amount: 2,
    blockers: [
      { id: 21, zcc: 1 },
      { id: 22, zcc: 1 },
    ],
  };

  it('orders the assignments the way the request listed the blockers', () => {
    expect(schemaFor(twoBlockers).read({ amounts: '22:1,21:1', reasoning: '' })).toEqual({
      kind: 'assignCombatDamage',
      assignments: [
        { object: '21', amount: 1 },
        { object: '22', amount: 1 },
      ],
    });
  });

  it('refuses a total that is not the damage on offer', () => {
    expect(() => schemaFor(twoBlockers).read({ amounts: '21:2,22:1', reasoning: '' })).toThrow(
      /must sum to 2, not 3/u,
    );
  });

  it('refuses an answer that leaves a blocker out', () => {
    expect(() => schemaFor(twoBlockers).read({ amounts: '21:2', reasoning: '' })).toThrow(
      /22 is missing/u,
    );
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
