/**
 * The action log, read from the seat being judged.
 *
 * The property that matters is the one a reviewer can be misled by: nothing the
 * seat did not see may be named. Everything else is phrasing.
 */
import type { GameEvent } from '@mtg-lab/engine-client';
import { describe, expect, it } from 'vitest';

import { NORTH, SOUTH, sampleView } from '../samples.fixtures.js';
import { SeatNames, renderActions } from './action-log.js';

/** The names North has seen on the fixture board. */
function northNames(): SeatNames {
  const names = new SeatNames();
  names.see(sampleView());
  return names;
}

const ref = (id: number): { id: number; zcc: number } => ({ id, zcc: 1 });

describe('the action log', () => {
  it('opens each turn with a header and leaves the bookkeeping out', () => {
    const events: GameEvent[] = [
      { kind: 'turnBegan', number: 5, active: SOUTH },
      { kind: 'stepBegan', step: 'upkeep', active: SOUTH },
      { kind: 'priorityPassed', player: SOUTH },
      { kind: 'tapped', object: ref(20) },
      { kind: 'manaAdded', player: SOUTH, mana: '{G}' },
      { kind: 'landPlayed', player: SOUTH, object: ref(20) },
      { kind: 'attackersDeclared', player: SOUTH, attackers: [ref(21)] },
      { kind: 'blockersDeclared', player: NORTH, blockers: [] },
      { kind: 'playerDamaged', player: NORTH, amount: 0, source: ref(21) },
      { kind: 'died', object: ref(12) },
    ];
    expect(renderActions(events, northNames(), NORTH)).toEqual([
      'Turn 5 (South):',
      '  South played Forest',
      '  South attacked with Wall of Wood',
      '  North did not block',
      '  North took 0 damage from Wall of Wood',
      '  Savannah Lions died',
    ]);
  });

  it('names the seat’s own draws and never the opponent’s', () => {
    const events: GameEvent[] = [
      { kind: 'cardDrawn', player: NORTH, object: ref(30) },
      { kind: 'cardDrawn', player: SOUTH, object: ref(22) },
    ];
    expect(renderActions(events, northNames(), NORTH)).toEqual([
      '  North drew Lightning Bolt',
      '  South drew a card',
    ]);
  });

  it('falls back to the id for an object the seat never saw', () => {
    expect(renderActions([{ kind: 'died', object: ref(999) }], northNames(), NORTH)).toEqual([
      '  #999 died',
    ]);
  });
});
