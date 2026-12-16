/**
 * The renderer, section by section, and then the whole catalogue.
 *
 * The unit tests below pin one line each, so a failure says which part of the
 * format moved. The snapshot at the end pins all fifteen request kinds at once,
 * which is the part a reviewer actually reads: prompt drift is a diff of that
 * file.
 */
import { describe, expect, it } from 'vitest';

import {
  type CardDef,
  type DecisionRequest,
  type PlayerView,
  decisionRequestViolations,
  playerViewViolations,
} from '@mtg-lab/engine-client';

import {
  NORTH,
  SAMPLE_ORACLE,
  SAMPLE_REQUESTS,
  sampleRequest,
  sampleView,
} from './samples.fixtures.js';
import { oracleFromCards, renderContext, renderDecision } from './render.js';

/** The fixture board, rendered with a fresh game's memory. */
function render(request: DecisionRequest, view: PlayerView = sampleView()): string {
  return renderDecision(view, request, renderContext(SAMPLE_ORACLE));
}

/** The one line of a render that starts with `label`. */
function line(rendered: string, label: string): string {
  const found = rendered.split('\n').find((it) => it.trim().startsWith(label));
  if (found === undefined) throw new Error(`no ${label} line in:\n${rendered}`);
  return found.trim();
}

/** The same board, rewound to the main phase with an empty stack. */
function mainPhase(): PlayerView {
  const view = sampleView({ stack: [] });
  return { ...view, turn: { ...view.turn, step: 'precombatMain', priority: NORTH } };
}

describe('the header', () => {
  it('says the turn, the step and who is deciding', () => {
    expect(line(render(sampleRequest('priority')), 'Turn 4')).toBe(
      'Turn 4 declareBlockers - North (seat 0)',
    );
  });

  it('falls back to the seat number for a player the view does not list', () => {
    const request: DecisionRequest = { ...sampleRequest('priority'), player: 7 };
    expect(line(render(request), 'Turn 4')).toContain('seat 7 (seat 7)');
  });
});

describe('the board line', () => {
  it('shows the deciding player their hand and the opponent only a count', () => {
    const board = line(render(sampleRequest('priority')), 'Board:');
    expect(board).toContain('North: 20hp hand=[Lightning Bolt, Forest] lib=48');
    expect(board).toContain('South: 17hp hand=4 lib=50');
  });

  it('annotates permanents with power, toughness and status', () => {
    const board = line(render(sampleRequest('priority')), 'Board:');
    expect(board).toContain('bf=[Forest (tapped), Forest, Savannah Lions 2/1 (tapped)');
    expect(board).toContain('Grizzly Bears 2/2 (tapped, dmg=1)');
    expect(board).toContain('Llanowar Elves 1/1 (sick)');
  });

  it('gives each player only the permanents they control', () => {
    const [north, south] = line(render(sampleRequest('priority')), 'Board:').split(' | ');
    expect(north).not.toContain('Wall of Wood');
    expect(south).not.toContain('Savannah Lions');
  });

  it('names the top of the library when the view carries it', () => {
    const view = sampleView();
    const [north, south] = view.players;
    if (north === undefined || south === undefined) throw new Error('two players');
    const top = { ...north.graveyard[0]!, name: 'Savannah Lions' };
    const players = [{ ...north, libraryTop: top }, south];
    const board = line(render(sampleRequest('priority'), { ...view, players }), 'Board:');
    expect(board).toContain('lib=48 top=Savannah Lions');
    expect(line(render(sampleRequest('priority')), 'Board:')).not.toContain('top=');
  });

  it('shows a graveyard only when there is one', () => {
    const board = line(render(sampleRequest('priority')), 'Board:');
    expect(board).toContain('gy=[Forest]');
    expect(board.split(' | ').at(1)).not.toContain('gy=');
  });
});

describe('the stack', () => {
  it('lists what is on it, bottom first', () => {
    expect(line(render(sampleRequest('priority')), 'Stack:')).toBe('Stack: [Lightning Bolt]');
  });

  it('is left out when the stack is empty', () => {
    const rendered = render(sampleRequest('priority'), sampleView({ stack: [] }));
    expect(rendered).not.toContain('Stack:');
  });
});

describe('combat', () => {
  it('shows what is attacking when blockers are being declared', () => {
    expect(line(render(sampleRequest('declareBlockers')), 'Combat:')).toBe(
      'Combat: Savannah Lions 2/1 (tapped), Grizzly Bears 2/2 (tapped, dmg=1) -> you',
    );
  });

  it('shows the block that damage is being divided across', () => {
    expect(line(render(sampleRequest('assignCombatDamage')), 'Combat:')).toBe(
      'Combat: Grizzly Bears 2/2 (tapped, dmg=1) blocked by Wall of Wood 0/3 (lethal 3)',
    );
  });

  it('is left out of a decision that has nothing to do with combat', () => {
    expect(render(sampleRequest('mulligan'))).not.toContain('Combat:');
  });
});

describe('mana', () => {
  it('counts the deciding player’s untapped lands and their spent land drop', () => {
    expect(line(render(sampleRequest('priority'), mainPhase()), 'Untapped lands:')).toBe(
      'Untapped lands: 1, Land drops remaining: 0',
    );
  });

  it('offers a land drop when none has been played', () => {
    const view = mainPhase();
    const rendered = render(sampleRequest('priority'), {
      ...view,
      turn: { ...view.turn, landDropsRemaining: 1 },
    });
    expect(line(rendered, 'Untapped lands:')).toContain('Land drops remaining: 1');
  });

  it('says nothing about land drops on somebody else’s turn', () => {
    const rendered = render(sampleRequest('declareBlockers'));
    expect(line(rendered, 'Untapped lands:')).toBe('Untapped lands: 1');
  });

  it('says what is floating on any prompt, read off the view', () => {
    // Each seat's own pool: whoever is being asked reads theirs.
    const view = sampleView();
    const pools = ['{R}{G}', '{W}'];
    const floating = {
      ...view,
      players: view.players.map((player, seat) => ({ ...player, pool: pools[seat] ?? '' })),
    };
    for (const request of SAMPLE_REQUESTS) {
      expect(line(render(request, floating), 'Untapped lands:'), request.kind).toContain(
        `Floating: ${pools[request.player] ?? ''}`,
      );
    }
    expect(line(render(sampleRequest('priority')), 'Untapped lands:')).not.toContain('Floating');
  });

  it('counts lands by the types the engine states, not by the type line', () => {
    const view = sampleView();
    const battlefield = view.battlefield.map((card) =>
      card.object.id === 11 ? { ...card, typeLine: 'Something Else' } : card,
    );
    expect(
      line(render(sampleRequest('priority'), { ...view, battlefield }), 'Untapped lands:'),
    ).toBe('Untapped lands: 1');
  });

  it('lists every plan of a payment, by the permanents it taps', () => {
    expect(line(render(sampleRequest('payMana')), 'Choices')).toBe(
      'Choices (2): Forest {G} [plan=0], Llanowar Elves {G} [plan=1]',
    );
  });

  it('says nothing about land drops when no land could be played anyway', () => {
    // Mid-combat, and with a spell on the stack: true but useless, and a prompt
    // pays by the token for every line in it.
    expect(line(render(sampleRequest('priority')), 'Untapped lands:')).toBe('Untapped lands: 1');
  });
});

describe('the choices', () => {
  it('shows the id, the kind and the cost of every action', () => {
    expect(line(render(sampleRequest('priority')), 'Choices')).toBe(
      'Choices (4): Cast Lightning Bolt [id=cast:30, cast, {R}], Play Forest [id=land:31, land], ' +
        '{T}: Add {G}. [id=activate:22:0, activate], Pass [id=pass, pass]',
    );
  });

  it('names the creatures behind object references', () => {
    expect(line(render(sampleRequest('declareAttackers')), 'Choices')).toBe(
      'Choices (2): Savannah Lions 2/1 (tapped) [id=card:12], Grizzly Bears 2/2 (tapped, dmg=1) [id=card:13]',
    );
  });

  it('has none to show for a question that is not a list', () => {
    expect(line(render(sampleRequest('yesNo')), 'Choices')).toBe('Choices (0):');
  });
});

describe('the respond hint', () => {
  it('is there for every kind the protocol declares', () => {
    const hints = SAMPLE_REQUESTS.map((request) => line(render(request), 'Respond:'));
    expect(hints).toHaveLength(15);
    expect(new Set(SAMPLE_REQUESTS.map((it) => it.kind)).size).toBe(15);
    for (const hint of hints) expect(hint.length).toBeGreaterThan('Respond: '.length);
  });

  it('carries the number an answer has to satisfy', () => {
    expect(line(render(sampleRequest('bottomCards')), 'Respond:')).toContain('exactly 1 of them');
    expect(line(render(sampleRequest('assignCombatDamage')), 'Respond:')).toContain('summing to 2');
    expect(line(render(sampleRequest('payMana')), 'Respond:')).toContain('plan=<n>');
  });
});

describe('the card reference', () => {
  it('prints each card once per game and never again', () => {
    const ctx = renderContext(SAMPLE_ORACLE);
    const view = sampleView();
    const first = renderDecision(view, sampleRequest('priority'), ctx);
    const second = renderDecision(view, sampleRequest('priority'), ctx);

    expect(first).toContain('## Card Reference');
    expect(first).toContain('- Lightning Bolt {R} -- Instant: Lightning Bolt deals 3 damage');
    expect(first).toContain('- Savannah Lions {W} -- Creature — Cat 2/1');
    expect(second).not.toContain('## Card Reference');
    // What is left is the decision, unchanged: the prompt prefix a cache keys on
    // only ever grows.
    expect(second).toBe(first.slice(first.indexOf('## Decision')));
  });

  it('is sorted, so the order cards appeared in cannot change the prompt', () => {
    const names = render(sampleRequest('priority'))
      .split('\n')
      .filter((it) => it.startsWith('- '));
    expect(names.map((it) => it.slice(2).split(' ')[0])).toEqual([
      'Forest',
      'Grizzly',
      'Lightning',
      'Llanowar',
      'Savannah',
      'Wall',
    ]);
  });

  it('says nothing about a card the oracle source has never heard of', () => {
    const rendered = renderDecision(
      sampleView(),
      sampleRequest('priority'),
      renderContext(() => undefined),
    );
    expect(rendered).not.toContain('## Card Reference');
    expect(rendered.startsWith('## Decision')).toBe(true);
  });
});

describe('oracleFromCards', () => {
  const forest: CardDef = {
    key: 'fixture:forest',
    name: 'Forest',
    printed: {
      manaValue: 0,
      typeLine: 'Basic Land — Forest',
      types: ['land'],
      oracleText: '({T}: Add {G}.)',
    },
    abilities: [],
    support: { status: 'supported' },
    meta: { compilerVersion: 'test', schemaVersion: 2, sourceHash: 'x' },
  };

  it('finds a card by the name a view shows and by its key', () => {
    const oracle = oracleFromCards([forest]);
    expect(oracle('Forest')?.oracleText).toBe('({T}: Add {G}.)');
    expect(oracle('fixture:forest')?.typeLine).toBe('Basic Land — Forest');
    expect(oracle('Island')).toBeUndefined();
  });
});

describe('every request kind', () => {
  it('renders in the documented format', async () => {
    // One game's memory across all fifteen, so the catalogue also shows what a
    // second render of the same board looks like: no reference section.
    const ctx = renderContext(SAMPLE_ORACLE);
    const view = sampleView();
    const entries = SAMPLE_REQUESTS.map(
      (request) => `### ${request.kind}\n\n${renderDecision(view, request, ctx)}`,
    );
    // And once more at sorcery speed, which is the only place a land drop is
    // worth a line — the catalogue would not document it otherwise.
    entries.push(
      `### priority (precombat main)\n\n${renderDecision(mainPhase(), sampleRequest('priority'), ctx)}`,
    );
    await expect(`${entries.join('\n\n')}\n`).toMatchFileSnapshot(
      '__snapshots__/request-kinds.txt',
    );
  });
});

describe('the fixtures themselves', () => {
  it('are payloads the protocol actually declares', () => {
    // Twelve of the fifteen are kinds the engine cannot emit yet, so without
    // this the only thing between a fixture and the schema is a human eye — and
    // a golden snapshot of a request the engine will never send is worse than no
    // snapshot at all.
    for (const request of SAMPLE_REQUESTS) {
      expect({ kind: request.kind, violations: decisionRequestViolations(request) }).toEqual({
        kind: request.kind,
        violations: [],
      });
    }
    expect(playerViewViolations(sampleView())).toEqual([]);
    expect(playerViewViolations(mainPhase())).toEqual([]);
  });
});
