/**
 * `arena annotate`'s bookkeeping, and the replay that feeds it.
 *
 * The review itself is a stub here — a reviewer on a script and decision points
 * handed in — so what is checked is the directory: which files are read, what
 * is written beside each game, how the run's `summary.json` is extended rather
 * than replaced, how a budget stops the run, and how a sample is taken. The
 * last test plays a real game on the engine's fixture cards (no model) and
 * replays it, because only a real game can show the decisions collected are the
 * pilot's own and come with the right board.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EngineClient, buildEngineBinary, repoRoot } from '@mtg-lab/engine-client';
import {
  type ChatClient,
  type ChatReply,
  NO_USAGE,
  OpenRouterError,
  oracleFromCards,
} from '@mtg-lab/pilots';
import { beforeAll, describe, expect, it } from 'vitest';

import { seat } from './agents.js';
import {
  type DecisionPoint,
  annotateRun,
  annotationsFile,
  pilotDecisions,
  reviews,
  spread,
} from './annotate.js';
import { readCompiled } from './deck.js';
import { playGame } from './play.js';
import type { GameRecord } from './record.js';

const ROOT = repoRoot();
const CARDS = join(ROOT, 'engine/crates/engine/tests/fixtures');

/** The smallest file `readGameRecord` accepts; the stubbed points never replay it. */
function gameFile(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({
      seed: 's',
      cardsHash: 'h',
      turnLimit: 30,
      decks: [],
      agents: [],
      decisions: [],
    }),
  );
  return path;
}

/** `count` decision points of one pilot, numbered from zero. */
function points(pilot: string, count: number): DecisionPoint[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    player: 0,
    pilot,
    turn: index + 1,
    step: 'precombatMain',
    requestKind: 'priority' as const,
    input: {
      actions: [],
      view: { players: [], battlefield: [], stack: [], exile: [], turn: { number: 1 } },
      request: { kind: 'priority', player: 0, options: [{ id: 'pass', text: 'Pass' }] },
      decision: { kind: 'priority', option: 'pass' },
      oracle: () => undefined,
    } as unknown as DecisionPoint['input'],
  }));
}

/** A reviewer that answers every call with the next verdict of a cycle, at a fixed price. */
function reviewer(answers: readonly string[], costUsd = 0.01): ChatClient & { calls: number } {
  const client = {
    calls: 0,
    chat(): Promise<ChatReply> {
      const content = answers[client.calls % answers.length] ?? '{"blunder": null}';
      client.calls += 1;
      return Promise.resolve({ content, usage: { ...NO_USAGE, input: 100 }, costUsd });
    },
  };
  return client;
}

const MAJOR = JSON.stringify({
  blunder: {
    severity: 'major',
    description: 'Attacked into an untapped 0/5.',
    action_taken: 'attacked with the 2/2',
    better_line: 'Hold it back to block.',
  },
});

describe('which decisions are reviewed', () => {
  it('skips random unless it is named, and only the named ones when some are', () => {
    expect(reviews('greedy', undefined)).toBe(true);
    expect(reviews('random', undefined)).toBe(false);
    expect(reviews('random', new Set(['random']))).toBe(true);
    expect(reviews('greedy', new Set(['llm']))).toBe(false);
  });

  it('samples evenly from first to last, and everything when there is room', () => {
    const items = Array.from({ length: 10 }, (_, k) => k);
    expect(spread(items, 3)).toEqual([1, 5, 8]);
    expect(spread(items, 10)).toEqual(items);
    expect(spread(items, undefined)).toEqual(items);
    expect(spread([], 4)).toEqual([]);
  });

  it('writes a game’s annotations beside it', () => {
    expect(annotationsFile('/run/m/game-3.json')).toBe('/run/m/game-3.annotations.json');
  });
});

describe('a run', () => {
  it('writes annotations per game, the index into summary.json and annotations.md', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-annotate-'));
    gameFile(dir, 'games/a--b/game-0.json');
    gameFile(dir, 'games/a--b/game-1.json');
    writeFileSync(join(dir, 'summary.json'), JSON.stringify({ pilots: ['llm', 'greedy'] }));

    const report = await annotateRun({
      dir,
      points: () => Promise.resolve(points('llm', 6)),
      client: reviewer(['{"blunder": null}', MAJOR, '{"blunder": null}']),
      model: 'openai/gpt-5-nano',
      sample: 3,
      maxCostUsd: 1,
      concurrency: 2,
    });

    expect(report).toMatchObject({
      model: 'openai/gpt-5-nano',
      sample: 3,
      games: 2,
      candidates: 12,
      annotated: 6,
      stoppedBecause: null,
    });
    expect(report.pilots['llm']?.blunders).toEqual({ minor: 0, major: 2, 'game-losing': 0 });
    expect(report.pilots['llm']?.per100.total).toBe(33.33);

    const written = JSON.parse(
      readFileSync(join(dir, 'games/a--b/game-0.annotations.json'), 'utf8'),
    ) as { game: string; annotations: { decision: number }[] };
    expect(written.game).toBe('games/a--b/game-0.json');
    expect(written.annotations.map((it) => it.decision)).toEqual([1, 3, 5]);

    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(summary['pilots']).toEqual(['llm', 'greedy']);
    expect(summary['blunders']).toEqual(report);

    const markdown = readFileSync(join(dir, 'annotations.md'), 'utf8');
    expect(markdown).toContain('| llm | 6 | 0 | 0 | 2 | 0 | 33.33 | 33.33 |');
    expect(markdown).toContain('**llm**, `games/a--b/game-0.json` decision 3');
    expect(markdown).toContain('Attacked into an untapped 0/5.');
  });

  it('stops starting calls once the budget is spent, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-annotate-'));
    gameFile(dir, 'game-0.json');
    gameFile(dir, 'game-1.json');
    const client = reviewer(['{"blunder": null}'], 0.4);

    const report = await annotateRun({
      dir,
      points: () => Promise.resolve(points('greedy', 2)),
      client,
      model: 'm',
      maxCostUsd: 1,
      concurrency: 1,
    });

    expect(client.calls).toBe(3);
    expect(report.annotated).toBe(3);
    expect(report.stoppedBecause).toMatch(/budget/u);
    // A summary.json is written even where there was none.
    expect(readdirSync(dir)).toEqual(
      expect.arrayContaining(['summary.json', 'annotations.md', 'game-0.annotations.json']),
    );
  });

  it('records a transient failure and goes on, but stops on a refused key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-annotate-'));
    gameFile(dir, 'game-0.json');
    const flaky: ChatClient = { chat: () => Promise.reject(new OpenRouterError(503, 'busy')) };
    const report = await annotateRun({
      dir,
      points: () => Promise.resolve(points('greedy', 2)),
      client: flaky,
      model: 'm',
      maxCostUsd: 1,
      concurrency: 1,
    });
    expect(report.pilots['greedy']).toMatchObject({ decisions: 0, failed: 2 });

    const refused: ChatClient = { chat: () => Promise.reject(new OpenRouterError(401, 'no')) };
    await expect(
      annotateRun({
        dir,
        points: () => Promise.resolve(points('greedy', 1)),
        client: refused,
        model: 'm',
        maxCostUsd: 1,
        concurrency: 1,
      }),
    ).rejects.toThrow(OpenRouterError);
  });

  it('refuses a directory with no games in it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-annotate-'));
    await expect(
      annotateRun({
        dir,
        points: () => Promise.resolve([]),
        client: reviewer([]),
        model: 'm',
        maxCostUsd: 1,
        concurrency: 1,
      }),
    ).rejects.toThrow(/no game-\*\.json/u);
  });
});

describe('the replay', () => {
  beforeAll(() => {
    buildEngineBinary(ROOT);
  }, 900_000);

  it('collects the greedy seat’s own decisions, with the board and the log', async () => {
    const compiled = readCompiled({ cardsDir: CARDS, supportPath: join(CARDS, 'none.json') });
    const names = compiled.cards
      .filter((card) => !card.key.startsWith('fixture:token'))
      .slice(0, 10)
      .map((card) => card.key);
    const deck = (name: string) => ({ name, cards: names.flatMap((key) => [key, key, key, key]) });

    const engine = EngineClient.start();
    try {
      await engine.loadCards({ dir: CARDS });
      const { cardsHash } = await engine.cardsHash();
      const seats = [seat('greedy').forGame('a'), seat('random').forGame('b')];
      const record: GameRecord = await playGame({
        engine,
        cardsHash,
        decks: [deck('One'), deck('Two')],
        seats,
        seed: 'annotate-test',
        turnLimit: 12,
      });

      const found = await pilotDecisions(engine, record, oracleFromCards(compiled.cards));
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((it) => it.pilot === 'greedy' && it.player === 0)).toBe(true);
      const indices = found.map((it) => it.index);
      expect(indices).toEqual([...indices].sort((a, b) => a - b));
      for (const point of found) {
        expect(record.decisions[point.index]?.decision).toEqual(point.input.decision);
      }
      const late = found.find((it) => it.turn >= 6);
      if (late !== undefined) {
        expect(late.input.earlier?.turn.number).toBe(late.turn - 4);
        expect(late.input.actions.some((line) => line.startsWith('Turn '))).toBe(true);
        const opponent = late.input.view.players.find((it) => it.id === 1)?.name ?? '';
        const draws = late.input.actions.filter((line) => line.startsWith(`  ${opponent} drew`));
        expect(draws.length).toBeGreaterThan(0);
        expect(draws.every((line) => line.endsWith(' drew a card'))).toBe(true);
      }
    } finally {
      await engine.stop();
    }
  }, 600_000);
});
