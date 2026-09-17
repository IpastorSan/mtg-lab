/**
 * The sinks, and the one property that matters about them: what comes out is
 * what went in, one JSON object per line, ready for the annotator to read back.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { type PilotDecisionEntry, gameJsonlSink, jsonlSink, memorySink } from './decision-log.js';
import { NO_USAGE } from './pricing.js';
import { pilotPrompt } from './prompt.js';

const scratch = mkdtempSync(join(tmpdir(), 'mtg-lab-pilots-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** One plausible line of the log. */
function entry(overrides: Partial<PilotDecisionEntry> = {}): PilotDecisionEntry {
  return {
    gameId: 'game-1',
    player: 0,
    turn: 4,
    requestKind: 'priority',
    render: '## Decision\nTurn 4 precombatMain - North (seat 0)',
    response: { output: { choice: 'pass', reasoning: 'nothing to do' }, attempts: 1 },
    model: 'claude-haiku-4-5',
    promptVersion: pilotPrompt().version,
    usage: NO_USAGE,
    costUsd: 0,
    latencyMs: 812,
    auto: false,
    ...overrides,
  };
}

/** Every JSON object a file holds, in order. */
function readJsonl(file: string): unknown[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown);
}

describe('memorySink', () => {
  it('keeps what it is given, in order', () => {
    const sink = memorySink();
    sink.write(entry({ turn: 1 }));
    sink.write(entry({ turn: 2 }));
    expect(sink.entries.map((it) => it.turn)).toEqual([1, 2]);
  });
});

describe('jsonlSink', () => {
  it('writes one line per decision, and each line is the whole entry', () => {
    const file = join(scratch, 'one', 'decisions.jsonl');
    const sink = jsonlSink(file);
    sink.write(entry({ turn: 1 }));
    sink.write(entry({ turn: 2, auto: true }));

    expect(readJsonl(file)).toEqual([entry({ turn: 1 }), entry({ turn: 2, auto: true })]);
  });

  it('keeps the render intact, newlines and all', () => {
    const file = join(scratch, 'render', 'decisions.jsonl');
    jsonlSink(file).write(entry());
    const [line] = readJsonl(file) as PilotDecisionEntry[];
    expect(line?.render).toContain('\n');
    // One record per line is the format; a newline inside a string must not
    // become one, or the file cannot be read back line by line.
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(1);
  });
});

describe('gameJsonlSink', () => {
  it('gives every game its own file', () => {
    const dir = join(scratch, 'games');
    const sink = gameJsonlSink(dir);
    sink.write(entry({ gameId: 'a', turn: 1 }));
    sink.write(entry({ gameId: 'b', turn: 1 }));
    sink.write(entry({ gameId: 'a', turn: 2 }));

    expect(readJsonl(join(dir, 'a', 'decisions.jsonl'))).toHaveLength(2);
    expect(readJsonl(join(dir, 'b', 'decisions.jsonl'))).toHaveLength(1);
  });
});
