/**
 * The badges a finished game earns, StS2-style: a few words that say what was
 * unusual about it, stamped as seals on the end-of-game screen. Each is a fact
 * read off the game file, never a judgement:
 *
 * | Badge           | Earned when                                                         |
 * | --------------- | ------------------------------------------------------------------- |
 * | Flawless        | there is a winner, and no event ever took life from them            |
 * | Comeback        | there is a winner, and at some point they had 10 or more life fewer |
 * |                 | than the seat across (`COMEBACK_GAP`)                               |
 * | Turn-limit draw | no winner, because the turn limit was reached                       |
 * | Swift           | there is a winner, by turn 6 (`SWIFT_TURNS`)                        |
 * | Long war        | the game lasted 20 turns or more (`LONG_WAR_TURNS`)                 |
 *
 * Life is folded out of the events exactly as the board does (`board.ts`), so
 * a badge agrees with what the viewer drew on the way.
 */
import { applyEvent, emptyBoard } from './board';
import type { GameFile } from './game-file';

export const COMEBACK_GAP = 10;
export const SWIFT_TURNS = 6;
export const LONG_WAR_TURNS = 20;

export type BadgeId = 'flawless' | 'comeback' | 'turn-limit-draw' | 'swift' | 'long-war';

export interface Badge {
  readonly id: BadgeId;
  readonly label: string;
  /** Why it was earned, in a sentence with the numbers in it. */
  readonly reason: string;
}

/** Per seat: whether it ever lost life, and its worst deficit against the seat across. */
interface LifeStory {
  readonly lostLife: boolean[];
  readonly worstGap: number[];
}

function lifeStory(game: GameFile): LifeStory {
  const board = emptyBoard(game);
  const seats = board.seats.length;
  const lostLife = Array.from({ length: seats }, () => false);
  const worstGap = Array.from({ length: seats }, () => 0);
  for (const event of game.events) {
    const before = board.seats.map((seat) => seat.life);
    applyEvent(board, event);
    board.seats.forEach((seat, index) => {
      if (seat.life < (before[index] ?? seat.life)) lostLife[index] = true;
    });
    if (seats === 2) {
      const [a = 0, b = 0] = board.seats.map((seat) => seat.life);
      worstGap[0] = Math.max(worstGap[0] ?? 0, b - a);
      worstGap[1] = Math.max(worstGap[1] ?? 0, a - b);
    }
  }
  return { lostLife, worstGap };
}

export function badgesOf(game: GameFile): Badge[] {
  const { winner, reason, turns } = game.result;
  const story = lifeStory(game);
  const name = (seat: number) => game.decks[seat]?.name ?? `Seat ${String(seat + 1)}`;
  const badges: Badge[] = [];

  if (winner !== null && story.lostLife[winner] === false) {
    badges.push({
      id: 'flawless',
      label: 'Flawless',
      reason: `${name(winner)} won without losing a point of life.`,
    });
  }
  const gap = winner === null ? 0 : (story.worstGap[winner] ?? 0);
  if (winner !== null && gap >= COMEBACK_GAP) {
    badges.push({
      id: 'comeback',
      label: 'Comeback',
      reason: `${name(winner)} was behind by ${String(gap)} life and won.`,
    });
  }
  if (winner === null && reason === 'turnLimit') {
    badges.push({
      id: 'turn-limit-draw',
      label: 'Turn-limit draw',
      reason: `Nobody had won when the turn limit ended it on turn ${String(turns)}.`,
    });
  }
  if (winner !== null && turns > 0 && turns <= SWIFT_TURNS) {
    badges.push({
      id: 'swift',
      label: 'Swift',
      reason: `Won on turn ${String(turns)}.`,
    });
  }
  if (turns >= LONG_WAR_TURNS) {
    badges.push({
      id: 'long-war',
      label: 'Long war',
      reason: `${String(turns)} turns.`,
    });
  }
  return badges;
}
