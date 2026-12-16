import { copyFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The benchmark runs the e2e server reads (`MTG_LAB_BENCHMARKS_DIR`), and the
 * unit tests too: the committed summaries under `fixtures/benchmarks/`, plus
 * one game file put where a run would have written it.
 *
 * The game is `replay-game.json` — Cat Attack against Reckless Raid, a draw at
 * the turn limit — and the fixture deck run's Reckless Raid summary is that one
 * game, counted. It is copied in rather than committed twice, because a game
 * file is the one benchmark file that is not small.
 */
export const E2E_BENCHMARKS_DIR = join(tmpdir(), 'mtg-lab-e2e-benchmarks');

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));

/** The deck run, the matchup and the game the fixture game file is. */
export const FIXTURE_GAME = {
  run: '2026-12-16-cat-attack',
  opponent: 'reckless-raid',
  file: 'game-0.json',
} as const;

/** Write the fixture runs into `target`, replacing whatever was there. */
export function assembleBenchmarks(target: string): void {
  rmSync(target, { recursive: true, force: true });
  cpSync(join(FIXTURES, 'benchmarks'), target, { recursive: true });
  copyFileSync(
    join(FIXTURES, 'replay-game.json'),
    join(target, FIXTURE_GAME.run, FIXTURE_GAME.opponent, FIXTURE_GAME.file),
  );
}
