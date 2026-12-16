import { describe, expect, it } from 'vitest';

import { loadoutRows, type DeckLine } from './deck-view';

function line(name: string, manaValue: number, count: number, group: DeckLine['group']): DeckLine {
  return { oracleId: name, name, manaCost: '', manaValue, group, count, problems: [] };
}

describe('the loadout rows', () => {
  it('shelves spells by mana value, six and up together, then the lands', () => {
    const rows = loadoutRows([
      line('Forest', 0, 20, 'lands'),
      line('Big', 7, 1, 'creatures'),
      line('Two', 2, 4, 'creatures'),
      line('Six', 6, 2, 'spells'),
      line('Free', 0, 3, 'spells'),
      line('Also two', 2.5, 2, 'spells'),
    ]);
    expect(rows.map((row) => [row.key, row.label, row.count])).toEqual([
      ['0', '0 mana', 3],
      ['2', '2 mana', 6],
      ['6+', '6+ mana', 3],
      ['lands', 'Lands', 20],
    ]);
    // Within a row the deck's own order holds.
    expect(rows[1]?.lines.map((it) => it.name)).toEqual(['Two', 'Also two']);
  });

  it('is empty for an empty deck', () => {
    expect(loadoutRows([])).toEqual([]);
  });
});
