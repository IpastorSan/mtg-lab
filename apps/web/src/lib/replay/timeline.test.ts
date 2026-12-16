import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { boardAt, STARTING_LIFE } from './board';
import { describeAnswer, describeEvent, namer } from './describe';
import { parseGameFile, type GameFile } from './game-file';
import { buildTimeline, frameForTurn } from './timeline';

/** A real greedy-vs-greedy game from `mtg-engine run-match`, eight turns long. */
const FIXTURE = parseGameFile(
  JSON.parse(
    readFileSync(new URL('../../../e2e/fixtures/replay-game.json', import.meta.url), 'utf8'),
  ),
);

/** A two-seat game of two cards each, with the events and decisions given. */
function game(events: GameFile['events'], decisions: GameFile['decisions'] = []): GameFile {
  return parseGameFile({
    seed: 'test',
    decks: [
      { name: 'Left', cards: ['fixture:grizzly-bears', 'fixture:forest'] },
      { name: 'Right', cards: ['fixture:pacifism', 'fixture:plains'] },
    ],
    result: { winner: null, reason: 'turnLimit', turns: 1, finalLife: [20, 20] },
    decisions,
    events,
  });
}

const ref = (id: number, zcc = 1) => ({ id, zcc });

describe('the board, folded out of a real game', () => {
  const timeline = buildTimeline(FIXTURE);

  it('ends on the life totals the result records', () => {
    const board = boardAt(FIXTURE, FIXTURE.events.length);
    expect(board.seats.map((seat) => seat.life)).toEqual(FIXTURE.result.finalLife);
    expect(timeline.turns.at(-1)?.lifeAfter).toEqual(FIXTURE.result.finalLife);
    expect(timeline.frames[0]?.lifeBefore).toEqual([STARTING_LIFE, STARTING_LIFE]);
    for (const frame of timeline.frames) {
      const asked = boardAt(FIXTURE, frame.start).seats.map((seat) => seat.life);
      expect(frame.lifeBefore).toEqual(asked);
    }
  });

  it('accounts for every card in exactly one zone', () => {
    const board = boardAt(FIXTURE, FIXTURE.events.length);
    const cards = FIXTURE.decks.reduce((sum, deck) => sum + deck.cards.length, 0);
    const placed = [
      ...board.battlefield,
      ...board.stack,
      ...board.exile,
      ...board.hands.flat(),
      ...board.graveyards.flat(),
      ...board.libraries.flat(),
    ].filter((id) => board.objects.get(id)?.kind === 'card');
    expect(new Set(placed).size).toBe(placed.length);
    expect(placed.length).toBe(cards);
    for (const id of board.battlefield) expect(board.objects.get(id)?.zone).toBe('battlefield');
  });

  it('anchors every decision that leaves a mark, in order', () => {
    expect(timeline.frames).toHaveLength(FIXTURE.decisions.length);
    let previous = 0;
    for (const frame of timeline.frames) {
      expect(frame.start).toBeGreaterThanOrEqual(previous);
      expect(frame.end).toBeGreaterThanOrEqual(frame.start);
      previous = frame.start;
      const { decision } = frame;
      if (decision.kind === 'priority' || decision.kind === 'mulligan') {
        expect(frame.anchored, `decision ${String(frame.index)}`).toBe(true);
      }
      if (decision.kind === 'priority' && decision.option === 'pass') {
        expect(FIXTURE.events[frame.start]).toEqual({
          kind: 'priorityPassed',
          player: frame.player,
        });
      }
    }
    expect(timeline.frames.at(-1)?.end).toBe(FIXTURE.events.length);
  });

  it('marks every turn played, with the turn it was asked in', () => {
    expect(timeline.turns.map((mark) => mark.turn)).toEqual(
      Array.from({ length: FIXTURE.result.turns + 1 }, (_, turn) => turn),
    );
    for (const frame of timeline.frames.slice(0, 2)) expect(frame.turn).toBe(0);
    const third = frameForTurn(timeline, 3);
    expect(timeline.frames[third]?.turn).toBe(3);
    expect(timeline.frames[third - 1]?.turn).toBe(2);
  });

  it('names what it shows', () => {
    const board = boardAt(FIXTURE, FIXTURE.events.length);
    const names = namer(board, {}, ['Cat Attack', 'Reckless Raid']);
    const cast = timeline.frames.find(
      (frame) => frame.decision.kind === 'priority' && frame.decision.option.startsWith('cast:'),
    );
    expect(cast).toBeDefined();
    if (cast !== undefined) expect(describeAnswer(cast.decision, names)).toMatch(/^Cast /);
    const lines = FIXTURE.events.map((event) => describeEvent(event, names));
    const first = FIXTURE.events.find((event) => event.kind === 'turnBegan');
    const seat = first?.kind === 'turnBegan' ? first.active : -1;
    expect(lines).toContain(`Turn 1 begins for ${['Cat Attack', 'Reckless Raid'][seat] ?? ''}`);
  });
});

describe('the board, event by event', () => {
  it('taps, counts counters, attaches and clears it all when the card moves', () => {
    const events: GameFile['events'] = [
      { kind: 'zoneChanged', object: ref(0), from: 'library', to: 'battlefield' },
      { kind: 'zoneChanged', object: ref(2), from: 'library', to: 'battlefield' },
      { kind: 'tapped', object: ref(0) },
      { kind: 'countersAdded', object: ref(0), counter: '+1/+1', count: 2 },
      { kind: 'attached', object: ref(2), to: ref(0) },
      { kind: 'objectDamaged', object: ref(0), amount: 1 },
    ];
    const board = boardAt(game(events), events.length);
    expect(board.battlefield).toEqual([0, 2]);
    expect(board.objects.get(0)).toMatchObject({
      tapped: true,
      counters: { '+1/+1': 2 },
      damage: 1,
    });
    expect(board.objects.get(2)?.attachedTo).toBe(0);

    const moved = boardAt(
      game([
        ...events,
        { kind: 'zoneChanged', object: ref(0, 2), from: 'battlefield', to: 'graveyard' },
      ]),
      events.length + 1,
    );
    expect(moved.graveyards[0]).toEqual([0]);
    expect(moved.objects.get(0)).toMatchObject({ tapped: false, counters: {}, damage: 0 });
    expect(moved.libraries[0]).toEqual([1]);
  });

  it('puts a triggered ability on the stack under the next free id, and takes it off', () => {
    const events: GameFile['events'] = [
      { kind: 'zoneChanged', object: ref(1), from: 'library', to: 'battlefield' },
      { kind: 'abilityTriggered', source: ref(1), index: 0 },
    ];
    const on = boardAt(game(events), events.length);
    expect(on.stack).toEqual([4]);
    expect(on.objects.get(4)).toMatchObject({ kind: 'ability', source: 1, card: 'fixture:forest' });

    const done = boardAt(
      game([
        ...events,
        { kind: 'resolved', object: ref(4, 0) },
        { kind: 'tokenCreated', controller: 0, object: ref(5, 0) },
        { kind: 'ceasedToExist', object: ref(4), from: 'stack' },
      ]),
      5,
    );
    expect(done.stack).toEqual([]);
    expect(done.objects.get(5)).toMatchObject({ kind: 'token', source: 1, zone: 'battlefield' });
    expect(done.battlefield).toEqual([1, 5]);
  });

  it('believes the engine when an ability resolves under an id it did not expect', () => {
    const events: GameFile['events'] = [
      { kind: 'abilityTriggered', source: ref(0), index: 0 },
      { kind: 'resolved', object: ref(9, 0) },
      { kind: 'ceasedToExist', object: ref(9), from: 'stack' },
    ];
    const board = boardAt(game(events), events.length);
    expect(board.stack).toEqual([]);
    expect(board.objects.get(9)?.source).toBe(0);
    expect(board.nextId).toBe(10);
  });

  it('keeps score: damage, loss and gain', () => {
    const board = boardAt(
      game([
        { kind: 'playerDamaged', player: 1, amount: 3 },
        { kind: 'lifeLost', player: 1, amount: 1 },
        { kind: 'lifeGained', player: 0, amount: 2 },
      ]),
      3,
    );
    expect(board.seats.map((seat) => seat.life)).toEqual([STARTING_LIFE + 2, STARTING_LIFE - 4]);
  });
});

describe('placing decisions', () => {
  it('puts an answer with no mark of its own straight after the one before it', () => {
    const events: GameFile['events'] = [
      { kind: 'zoneChanged', object: ref(0), from: 'hand', to: 'stack' },
      { kind: 'tapped', object: ref(1) },
      { kind: 'spellCast', player: 0, object: ref(0) },
      { kind: 'priorityPassed', player: 0 },
    ];
    const timeline = buildTimeline(
      game(events, [
        { player: 0, decision: { kind: 'priority', option: 'cast:0' } },
        { player: 0, decision: { kind: 'chooseTargets', ids: ['player:1'] } },
        { player: 0, decision: { kind: 'priority', option: 'pass' } },
      ]),
    );
    expect(timeline.frames.map((frame) => [frame.start, frame.end, frame.anchored])).toEqual([
      [0, 1, true],
      [1, 3, false],
      [3, 4, true],
    ]);
  });

  it("pairs the pilot log with the decisions the model made, skipping the autopilot's", () => {
    const events: GameFile['events'] = [
      { kind: 'turnBegan', number: 1, active: 0 },
      { kind: 'priorityPassed', player: 0 },
      { kind: 'priorityPassed', player: 1 },
      { kind: 'priorityPassed', player: 0 },
    ];
    const file = parseGameFile({
      ...game(events, [
        { player: 0, decision: { kind: 'priority', option: 'pass' } },
        { player: 1, decision: { kind: 'priority', option: 'pass' } },
        { player: 0, decision: { kind: 'priority', option: 'pass' } },
      ]),
      pilotLog: [
        { player: 0, turn: 1, requestKind: 'priority', model: 'm', latencyMs: 900, costUsd: 0.01 },
      ],
    });
    const timeline = buildTimeline(file);
    expect(timeline.frames.map((frame) => frame.pilot?.model ?? null)).toEqual(['m', null, null]);
    expect(timeline.frames[0]?.turn).toBe(1);
  });
});
