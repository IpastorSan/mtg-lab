/**
 * A board the engine cannot reach yet, so the renderer can be held to it anyway.
 *
 * The engine plays lands-only games and asks three kinds of question; the
 * protocol declares fifteen. Rendering only what today's engine emits would mean
 * discovering the other twelve formats one at a time, live, against an LLM — so
 * every kind is rendered here against a hand-built mid-combat state and
 * snapshotted. When MTG-16 and MTG-17 land and the engine starts asking these
 * for real, the snapshots say whether the renderer already agreed.
 *
 * Test material, excluded from the published build.
 */
import type {
  CardType,
  CardView,
  Choice,
  DecisionRequest,
  PlayerView,
  Step,
} from '@mtg-lab/engine-client';

import type { AgentContext } from './agent.js';
import { type OracleEntry, type OracleSource, renderContext } from './render.js';

/** Seat 0, whose view this is. */
export const NORTH = 0;

/** Seat 1. */
export const SOUTH = 1;

/** The card types a sample type line names, so a view carries them as the engine does. */
function typesOf(typeLine: string): CardType[] {
  const known: CardType[] = ['artifact', 'creature', 'enchantment', 'instant', 'land', 'sorcery'];
  const before = typeLine.split('\u2014')[0]?.toLowerCase() ?? '';
  return known.filter((it) => before.includes(it));
}

/** A card as a request offers it: the option id a pilot types, and its name. */
function pick(card: CardView): Choice {
  return { id: `card:${String(card.object.id)}`, text: card.name };
}

/** The same, for a player. */
function seat(player: number): Choice {
  return { id: `player:${String(player)}`, text: player === NORTH ? 'North' : 'South' };
}

/** One card on the battlefield or the stack. */
function card(
  id: number,
  name: string,
  typeLine: string,
  controller: number,
  extra: Partial<CardView> = {},
): CardView {
  return {
    controller,
    damage: 0,
    name,
    object: { id, zcc: 1 },
    summoningSick: false,
    tapped: false,
    token: false,
    typeLine,
    types: typesOf(typeLine),
    ...extra,
  };
}

/** North's Savannah Lions, attacking. */
const LIONS = card(12, 'Savannah Lions', 'Creature — Cat', NORTH, {
  power: '2',
  toughness: '1',
  tapped: true,
});

/** North's Grizzly Bears, also attacking, with a point of damage on it. */
const BEARS = card(13, 'Grizzly Bears', 'Creature — Bear', NORTH, {
  power: '2',
  toughness: '2',
  tapped: true,
  damage: 1,
});

/** South's blocker. */
const WALL = card(21, 'Wall of Wood', 'Creature — Wall', SOUTH, { power: '0', toughness: '3' });

/** The bolt on the stack. */
const BOLT_ON_STACK = card(32, 'Lightning Bolt', 'Instant', NORTH);

/**
 * A mid-combat board: two attackers, one blocker, a bolt on the stack.
 *
 * Deliberately busy — a tapped land, a summoning-sick creature, damage marked, a
 * graveyard, a hidden hand — so one render exercises most of the board line.
 */
export function sampleView(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    viewer: NORTH,
    version: 42,
    turn: {
      number: 4,
      step: 'declareBlockers',
      active: NORTH,
      landsPlayed: 1,
      landDropsRemaining: 0,
      priority: SOUTH,
    },
    players: [
      {
        id: NORTH,
        name: 'North',
        life: 20,
        library: 48,
        poison: 0,
        mulligans: 0,
        hasLost: false,
        hand: {
          kind: 'cards',
          cards: [
            card(30, 'Lightning Bolt', 'Instant', NORTH),
            card(31, 'Forest', 'Basic Land — Forest', NORTH),
          ],
        },
        graveyard: [card(33, 'Forest', 'Basic Land — Forest', NORTH)],
      },
      {
        id: SOUTH,
        name: 'South',
        life: 17,
        library: 50,
        poison: 0,
        mulligans: 1,
        hasLost: false,
        hand: { kind: 'hidden', count: 4 },
        graveyard: [],
      },
    ],
    battlefield: [
      card(10, 'Forest', 'Basic Land — Forest', NORTH, { tapped: true }),
      card(11, 'Forest', 'Basic Land — Forest', NORTH),
      LIONS,
      BEARS,
      card(20, 'Forest', 'Basic Land — Forest', SOUTH),
      WALL,
      card(22, 'Llanowar Elves', 'Creature — Elf Druid', SOUTH, {
        power: '1',
        toughness: '1',
        summoningSick: true,
      }),
    ],
    stack: [BOLT_ON_STACK],
    exile: [],
    ...overrides,
  };
}

/** The fixture board at one step, of one player's turn. */
export function sampleViewAt(step: Step, active = NORTH): PlayerView {
  const view = sampleView();
  return { ...view, turn: { ...view.turn, step, active, priority: NORTH } };
}

/** The request of one kind, from {@link SAMPLE_REQUESTS}. */
export function sampleRequest<K extends DecisionRequest['kind']>(
  kind: K,
): Extract<DecisionRequest, { kind: K }> {
  const found = SAMPLE_REQUESTS.find((request) => request.kind === kind);
  if (found === undefined) throw new Error(`no ${kind} among the sample requests`);
  return found as Extract<DecisionRequest, { kind: K }>;
}

/**
 * A request that offers nothing at all.
 *
 * The protocol allows it — a cost with no optional part, a payment with no mana
 * ability left — and every pilot has to answer it without being asked twice, so
 * both the schema and the LLM pilot are held to it.
 */
export const EMPTY_REQUEST: DecisionRequest = {
  kind: 'payAdditional',
  player: NORTH,
  source: BOLT_ON_STACK.object,
  options: [],
};

/** A context to hand an agent, with a render memory of its own. */
export function sampleContext(overrides: Partial<AgentContext> = {}): AgentContext {
  return { gameId: 'sample', index: 0, render: renderContext(SAMPLE_ORACLE), ...overrides };
}

/** What the fixture board's cards say, for the `Card Reference` section. */
export const SAMPLE_ORACLE: OracleSource = (cardKey) =>
  SAMPLE_ORACLE_ENTRIES.find((entry) => entry.name === cardKey);

/** Every card the fixtures use, as the oracle would print it. */
const SAMPLE_ORACLE_ENTRIES: readonly OracleEntry[] = [
  {
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
  },
  {
    name: 'Lightning Bolt',
    manaCost: '{R}',
    typeLine: 'Instant',
    oracleText: 'Lightning Bolt deals 3 damage to any target.',
  },
  {
    name: 'Savannah Lions',
    manaCost: '{W}',
    typeLine: 'Creature — Cat',
    power: '2',
    toughness: '1',
    oracleText: '',
  },
  {
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    typeLine: 'Creature — Bear',
    power: '2',
    toughness: '2',
    oracleText: '',
  },
  {
    name: 'Wall of Wood',
    manaCost: '{G}',
    typeLine: 'Creature — Wall',
    power: '0',
    toughness: '3',
    oracleText: 'Defender',
  },
  {
    name: 'Llanowar Elves',
    manaCost: '{G}',
    typeLine: 'Creature — Elf Druid',
    power: '1',
    toughness: '1',
    oracleText: '{T}: Add {G}.',
  },
];

/**
 * One request of every kind the protocol declares, against {@link sampleView}.
 *
 * In protocol order, so the snapshot reads as a catalogue of the format. Three
 * of them — `priority`, `mulligan`, `bottomCards` — the engine really asks
 * today; the rest are what MTG-16 and MTG-17 will ask.
 */
export const SAMPLE_REQUESTS: readonly DecisionRequest[] = [
  {
    kind: 'priority',
    player: NORTH,
    options: [
      {
        id: 'cast:30',
        text: 'Cast Lightning Bolt',
        kind: 'cast',
        object: 30,
        cost: '{R}',
        needsTargets: true,
        timing: 'instant',
      },
      {
        id: 'land:31',
        text: 'Play Forest',
        kind: 'land',
        object: 31,
        cost: null,
        needsTargets: false,
        timing: 'sorcery',
      },
      {
        id: 'activate:22:0',
        text: '{T}: Add {G}.',
        kind: 'activate',
        object: 22,
        cost: null,
        needsTargets: false,
        timing: 'instant',
      },
      { id: 'pass', text: 'Pass', kind: 'pass', needsTargets: false, timing: 'instant' },
    ],
  },
  {
    kind: 'declareAttackers',
    player: NORTH,
    candidates: [
      { attacker: pick(LIONS), defenders: [seat(SOUTH)] },
      { attacker: pick(BEARS), defenders: [seat(SOUTH)] },
    ],
  },
  {
    kind: 'declareBlockers',
    player: SOUTH,
    attackers: [
      { attacker: pick(LIONS), blockers: [pick(WALL)], minBlockers: 1 },
      { attacker: pick(BEARS), blockers: [], minBlockers: 2 },
    ],
  },
  {
    kind: 'assignCombatDamage',
    player: NORTH,
    attacker: pick(BEARS),
    amount: 2,
    blockers: [{ object: pick(WALL), lethal: 3 }],
    trampleTo: null,
  },
  {
    kind: 'chooseTargets',
    player: NORTH,
    source: BOLT_ON_STACK.object,
    index: 0,
    min: 1,
    max: 1,
    legal: [
      { id: 'object:21', text: 'Wall of Wood' },
      { id: 'player:1', text: 'South' },
    ],
  },
  {
    kind: 'chooseMode',
    player: NORTH,
    source: BOLT_ON_STACK.object,
    min: 1,
    max: 2,
    options: [
      { id: 'mode:0', text: 'Destroy target artifact' },
      { id: 'mode:1', text: 'Destroy target enchantment' },
    ],
  },
  { kind: 'chooseX', player: NORTH, source: BOLT_ON_STACK.object, min: 0, max: 3 },
  {
    kind: 'payAdditional',
    player: NORTH,
    source: BOLT_ON_STACK.object,
    options: [{ id: 'kicker:0', text: 'Kicker {2}' }],
  },
  {
    kind: 'payMana',
    player: NORTH,
    source: BOLT_ON_STACK.object,
    remaining: '{1}{G}',
    pool: '',
    options: [
      { id: 'activate:11:0', text: 'Forest: {T}: Add {G}.' },
      { id: 'activate:22:0', text: 'Llanowar Elves: {T}: Add {G}.' },
    ],
    payable: ['activate:11:0', 'activate:22:0'],
  },
  {
    kind: 'chooseCards',
    player: NORTH,
    purpose: 'discard',
    min: 1,
    max: 1,
    choices: [
      { id: 'card:30', text: 'Lightning Bolt' },
      { id: 'card:31', text: 'Forest' },
    ],
  },
  {
    kind: 'arrangeCards',
    player: NORTH,
    purpose: 'scry',
    cards: [
      { id: 'card:40', text: 'Forest' },
      { id: 'card:41', text: 'Grizzly Bears' },
    ],
  },
  {
    kind: 'yesNo',
    player: NORTH,
    question: 'Pay 3 life to draw a card?',
    source: BOLT_ON_STACK.object,
  },
  {
    kind: 'orderTriggers',
    player: NORTH,
    triggers: [
      { id: 'trigger:0', text: 'Savannah Lions — When this attacks, gain 1 life' },
      { id: 'trigger:1', text: 'Grizzly Bears — When this attacks, draw a card' },
    ],
  },
  {
    kind: 'mulligan',
    player: NORTH,
    taken: 1,
    // London always draws seven and taxes the keep, so one mulligan already
    // taken and another would leave five.
    downTo: 5,
    hand: [
      { id: 'card:30', text: 'Lightning Bolt' },
      { id: 'card:31', text: 'Forest' },
      { id: 'card:34', text: 'Forest' },
      { id: 'card:35', text: 'Forest' },
      { id: 'card:36', text: 'Savannah Lions' },
      { id: 'card:37', text: 'Savannah Lions' },
      { id: 'card:38', text: 'Grizzly Bears' },
    ],
    options: [
      { id: 'keep', text: 'Keep this hand' },
      { id: 'mulligan', text: 'Mulligan' },
    ],
  },
  {
    kind: 'bottomCards',
    player: NORTH,
    count: 1,
    choices: [
      { id: 'card:30', text: 'Lightning Bolt' },
      { id: 'card:31', text: 'Forest' },
    ],
  },
];
