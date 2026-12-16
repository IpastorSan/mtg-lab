import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { blundersOf, joinAnnotations, worse } from './annotations';
import { badgesOf, COMEBACK_GAP, LONG_WAR_TURNS, SWIFT_TURNS } from './badges';
import { parseGameFile, type Decision, type GameFile } from './game-file';
import { INTENTS, intentOf, type Intent } from './intent';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../e2e/fixtures/${name}`, import.meta.url), 'utf8'));

/** A real greedy-vs-greedy game, and the review the e2e suite puts beside it. */
const FIXTURE = parseGameFile(fixture('replay-game.json'));
const FIXTURE_REVIEW: unknown = fixture('replay-game.annotations.json');

function game(
  result: Partial<GameFile['result']>,
  events: readonly object[] = [],
  decisions: GameFile['decisions'] = [],
): GameFile {
  return parseGameFile({
    decks: [
      { name: 'Left', cards: [] },
      { name: 'Right', cards: [] },
    ],
    result: { winner: null, reason: 'turnLimit', turns: 8, finalLife: [20, 20], ...result },
    decisions,
    events,
  });
}

const lose = (player: number, amount: number) => ({ kind: 'lifeLost', player, amount });
const gain = (player: number, amount: number) => ({ kind: 'lifeGained', player, amount });

describe('intentOf', () => {
  const cases: [Decision, Intent][] = [
    [{ kind: 'priority', option: 'pass' }, 'pass'],
    [{ kind: 'priority', option: 'cast:12' }, 'cast'],
    [{ kind: 'priority', option: 'land:3' }, 'cast'],
    [{ kind: 'priority', option: 'activate:7:0' }, 'activate'],
    [{ kind: 'declareAttackers', attackers: [] }, 'pass'],
    [
      { kind: 'declareAttackers', attackers: [{ attacker: 'card:1', defender: 'player:1' }] },
      'attack',
    ],
    [{ kind: 'declareBlockers', blocks: [] }, 'pass'],
    [{ kind: 'declareBlockers', blocks: [{ blocker: 'card:2', attacker: 'card:1' }] }, 'block'],
    [{ kind: 'mulligan', option: 'keep' }, 'mulligan'],
    [{ kind: 'mulligan', option: 'mulligan' }, 'mulligan'],
  ] as unknown as [Decision, Intent][];

  it.each(cases)('maps %o to %s', (decision, intent) => {
    expect(intentOf(decision)).toBe(intent);
  });

  it('gives every decision kind in a real game one of the six intents', () => {
    for (const { decision } of FIXTURE.decisions) {
      expect(INTENTS).toContain(intentOf(decision));
    }
  });

  it('maps the questions asked mid-cast to cast and mid-resolution to activate', () => {
    for (const kind of ['chooseTargets', 'chooseMode', 'chooseX', 'payMana', 'payAdditional']) {
      expect(intentOf({ kind } as unknown as Decision)).toBe('cast');
    }
    for (const kind of ['chooseCards', 'arrangeCards', 'yesNo', 'orderTriggers']) {
      expect(intentOf({ kind } as unknown as Decision)).toBe('activate');
    }
    expect(intentOf({ kind: 'bottomCards' } as unknown as Decision)).toBe('mulligan');
    expect(intentOf({ kind: 'assignCombatDamage' } as unknown as Decision)).toBe('attack');
  });
});

describe('joinAnnotations', () => {
  it('joins the fixture review onto its decisions', () => {
    const review = joinAnnotations(FIXTURE, FIXTURE_REVIEW);
    expect(review.model).toBe('openai/gpt-5-nano');
    const blunders = blundersOf(review);
    expect(blunders.map((it) => it.blunder.severity)).toEqual(['minor', 'major', 'game-losing']);
    // Sound verdicts are kept, as reviewed decisions with no blunder.
    expect([...review.byDecision.values()].some((it) => it.blunder === null)).toBe(true);
  });

  it('drops reviews that do not match the decision at their index', () => {
    const first = FIXTURE.decisions[0];
    if (first === undefined) throw new Error('the fixture has no decisions');
    const verdict = {
      severity: 'major',
      description: 'd',
      action_taken: 'a',
      better_line: 'b',
    };
    const review = joinAnnotations(FIXTURE, {
      annotations: [
        { decision: 0, player: first.player === 0 ? 1 : 0, verdict }, // wrong seat
        { decision: 0, requestKind: 'declareBlockers', verdict }, // wrong kind
        { decision: FIXTURE.decisions.length, verdict }, // out of range
        { decision: 1.5, verdict }, // not an index
        { decision: 2, verdict: { ...verdict, severity: 'awful' } }, // unknown severity
        { decision: 3, error: 'timeout' }, // failed review
        { decision: 4, player: FIXTURE.decisions[4]?.player, verdict },
      ],
    });
    expect([...review.byDecision.keys()]).toEqual([4]);
    expect(review.byDecision.get(4)?.blunder).toEqual({
      severity: 'major',
      description: 'd',
      actionTaken: 'a',
      betterLine: 'b',
    });
  });

  it('reads anything that is not an annotations file as no review', () => {
    for (const value of [null, 3, 'x', [], {}, { annotations: 'no' }]) {
      expect(joinAnnotations(FIXTURE, value).byDecision.size).toBe(0);
    }
    expect(blundersOf(null)).toEqual([]);
  });

  it('ranks severities', () => {
    expect(worse(null, 'minor')).toBe('minor');
    expect(worse('major', null)).toBe('major');
    expect(worse('game-losing', 'minor')).toBe('game-losing');
    expect(worse('minor', 'major')).toBe('major');
  });
});

describe('badgesOf', () => {
  const ids = (g: GameFile) => badgesOf(g).map((badge) => badge.id);

  it('calls the fixture a turn-limit draw and nothing else', () => {
    expect(ids(FIXTURE)).toEqual(['turn-limit-draw']);
  });

  it('is Flawless when the winner never lost life, gains notwithstanding', () => {
    expect(ids(game({ winner: 0, reason: 'opponentLost', turns: 9 }, [lose(1, 20)]))).toEqual([
      'flawless',
    ]);
    const scratched = game({ winner: 0, reason: 'opponentLost', turns: 9 }, [
      gain(0, 3),
      lose(0, 1),
      lose(1, 20),
    ]);
    expect(ids(scratched)).toEqual([]);
  });

  it(`is a Comeback when the winner was ${String(COMEBACK_GAP)} or more behind`, () => {
    const behind = (gap: number) =>
      game({ winner: 1, reason: 'opponentLost', turns: 12 }, [lose(1, gap), lose(0, 20)]);
    expect(ids(behind(COMEBACK_GAP))).toEqual(['comeback']);
    expect(ids(behind(COMEBACK_GAP - 1))).toEqual([]);
    expect(badgesOf(behind(12))[0]?.reason).toBe('Right was behind by 12 life and won.');
  });

  it(`is Swift up to turn ${String(SWIFT_TURNS)} and a Long war from turn ${String(LONG_WAR_TURNS)}`, () => {
    const won = (turns: number) =>
      game({ winner: 0, reason: 'opponentLost', turns }, [lose(0, 1), lose(1, 20)]);
    expect(ids(won(SWIFT_TURNS))).toEqual(['swift']);
    expect(ids(won(SWIFT_TURNS + 1))).toEqual([]);
    expect(ids(won(LONG_WAR_TURNS))).toEqual(['long-war']);
    expect(ids(game({ turns: LONG_WAR_TURNS }))).toEqual(['turn-limit-draw', 'long-war']);
  });

  it('gives a draw for another reason no draw badge', () => {
    expect(ids(game({ reason: 'simultaneousLoss', turns: 10 }))).toEqual([]);
  });
});
