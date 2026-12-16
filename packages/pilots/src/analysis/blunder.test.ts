/**
 * The annotator against a reviewer on a script.
 *
 * Three things are worth pinning down without a model: what the reviewer is
 * shown (a snapshot, so a change to the prompt is a reviewable diff), what is
 * accepted as a verdict and what is refused, and the arithmetic of the index.
 * Whether a real model judges well is `arena annotate`'s sanity check, not a test.
 */
import { describe, expect, it } from 'vitest';

import type { ChatClient, ChatReply, ChatRequest } from '../openrouter.js';
import { NO_USAGE } from '../pricing.js';
import { NORTH, SAMPLE_ORACLE, sampleRequest, sampleView } from '../samples.fixtures.js';
import {
  type DecisionAnnotation,
  VerdictError,
  annotateDecision,
  annotatorPrompt,
  blunderIndex,
  describeDecision,
  parseVerdict,
  renderAnnotation,
} from './blunder.js';

const BLUNDER = {
  severity: 'major',
  description: 'Blocked the 2/2 with the Elves and lost them for nothing.',
  action_taken: 'blocked Grizzly Bears with Llanowar Elves',
  better_line: 'Block with Wall of Wood, which survives.',
} as const;

/** A reviewer that answers each call with the next string of the script. */
function scripted(answers: readonly string[]): ChatClient & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    calls,
    chat(request: ChatRequest): Promise<ChatReply> {
      calls.push(request);
      const content = answers[calls.length - 1];
      if (content === undefined) return Promise.reject(new Error('the script ran out'));
      return Promise.resolve({
        content,
        usage: { ...NO_USAGE, input: 1000, output: 200 },
        costUsd: 0.001,
      });
    },
  };
}

describe('the prompt', () => {
  it('shows the earlier board, the events since, the decision and the answer, and no result', () => {
    const view = sampleView();
    const earlier: typeof view = {
      ...view,
      turn: { ...view.turn, number: 1, step: 'upkeep' },
      battlefield: [],
      stack: [],
    };
    const text = renderAnnotation({
      earlier,
      actions: ['Turn 2 (South):', '  South played Forest', '  South cast Wall of Wood'],
      view: { ...view, stack: [] },
      request: sampleRequest('priority'),
      decision: { kind: 'priority', option: 'land:31' },
      oracle: SAMPLE_ORACLE,
    });
    expect(text).toMatchSnapshot();
    expect(text).not.toMatch(/won|winner|lost the game/iu);
  });

  it('starts at the decision when there is no earlier turn', () => {
    const text = renderAnnotation({
      actions: [],
      view: sampleView(),
      request: sampleRequest('mulligan'),
      decision: { kind: 'mulligan', option: 'keep' },
      oracle: SAMPLE_ORACLE,
    });
    expect(text.startsWith('## Card Reference')).toBe(true);
    expect(text).not.toContain('What happened since');
    expect(text).toContain('## Action taken\noption=keep (');
  });

  it('versions the rubric by revision and hash', () => {
    expect(annotatorPrompt().version).toMatch(/^\d+-[0-9a-f]{8}$/u);
    expect(annotatorPrompt().text).toContain('"blunder": null');
  });
});

describe('an answer in words', () => {
  it('names every id with the text the request gave it', () => {
    const request = sampleRequest('declareBlockers');
    const blocker = request.attackers[0]?.blockers[0];
    const attacker = request.attackers[0]?.attacker;
    if (blocker === undefined || attacker === undefined) throw new Error('fixture changed');
    expect(
      describeDecision(request, {
        kind: 'declareBlockers',
        blocks: [{ blocker: blocker.id, attacker: attacker.id }],
      }),
    ).toBe(`blocks=${blocker.id} (${blocker.text}) -> ${attacker.id} (${attacker.text})`);
  });

  it('says so when a list is empty', () => {
    expect(
      describeDecision(sampleRequest('declareBlockers'), { kind: 'declareBlockers', blocks: [] }),
    ).toBe('blocks=(none)');
  });
});

describe('reading a verdict', () => {
  it('takes the wrapped form, null or a blunder', () => {
    expect(parseVerdict('{"blunder": null}')).toBeNull();
    expect(parseVerdict(JSON.stringify({ blunder: BLUNDER }))).toEqual(BLUNDER);
  });

  it('takes the rubric’s bare form too, and a fenced one', () => {
    expect(parseVerdict('null')).toBeNull();
    expect(parseVerdict(JSON.stringify(BLUNDER))).toEqual(BLUNDER);
    expect(parseVerdict('```json\n{"blunder": null}\n```')).toBeNull();
  });

  it.each([
    ['not JSON', 'it was fine'],
    ['an unknown severity', JSON.stringify({ blunder: { ...BLUNDER, severity: 'catastrophic' } })],
    ['a missing field', JSON.stringify({ blunder: { ...BLUNDER, better_line: undefined } })],
    ['an extra field', JSON.stringify({ blunder: { ...BLUNDER, confidence: 0.9 } })],
    ['an empty description', JSON.stringify({ blunder: { ...BLUNDER, description: '  ' } })],
    ['an essay', JSON.stringify({ blunder: { ...BLUNDER, description: 'x'.repeat(801) } })],
    ['an array', '[]'],
  ])('refuses %s', (_, text) => {
    expect(() => parseVerdict(text)).toThrow(VerdictError);
  });
});

describe('one review', () => {
  it('asks once with the rubric, the user message and a strict schema', async () => {
    const client = scripted(['{"blunder": null}']);
    const result = await annotateDecision(client, 'the board', { model: 'openai/gpt-5-nano' });

    expect(result).toEqual({
      verdict: null,
      attempts: 1,
      usage: { ...NO_USAGE, input: 1000, output: 200 },
      costUsd: 0.001,
    });
    const call = client.calls[0];
    expect(call?.model).toBe('openai/gpt-5-nano');
    expect(call?.messages).toEqual([
      { role: 'system', content: annotatorPrompt().text },
      { role: 'user', content: 'the board' },
    ]);
    expect(call?.schema?.strict).toBe(true);
  });

  it('retries once with the error attached, and adds up both calls', async () => {
    const client = scripted(['{"blunder": "yes"}', JSON.stringify({ blunder: BLUNDER })]);
    const result = await annotateDecision(client, 'the board', { model: 'm' });

    expect(result.verdict).toEqual(BLUNDER);
    expect(result.attempts).toBe(2);
    expect(result.costUsd).toBeCloseTo(0.002, 10);
    expect(result.usage.input).toBe(2000);
    expect(client.calls[1]?.messages[1]?.content).toMatch(
      /^the board\n\nYour last answer was refused: the answer does not fit the schema/u,
    );
  });

  it('gives up after the retry and says why, with no verdict', async () => {
    const client = scripted(['nope', 'still nope']);
    const result = await annotateDecision(client, 'the board', { model: 'm' });

    expect(result.verdict).toBeUndefined();
    expect(result.attempts).toBe(2);
    expect(result.error).toMatch(/not JSON/u);
    expect(client.calls).toHaveLength(2);
  });
});

/** One annotation, with only what the index reads filled in. */
function annotation(
  pilot: string,
  verdict: DecisionAnnotation['verdict'],
  costUsd = 0.01,
): DecisionAnnotation {
  return {
    decision: 0,
    player: NORTH,
    pilot,
    turn: 3,
    step: 'precombatMain',
    requestKind: 'priority',
    actionTaken: 'option=pass',
    ...(verdict === undefined ? {} : { verdict }),
    attempts: 1,
    usage: NO_USAGE,
    costUsd,
  };
}

describe('the blunder index', () => {
  it('counts per pilot, per 100 reviewed decisions, leaving failed reviews out', () => {
    const minor = { ...BLUNDER, severity: 'minor' } as const;
    const losing = { ...BLUNDER, severity: 'game-losing' } as const;
    const index = blunderIndex([
      ...Array.from({ length: 5 }, () => annotation('greedy', null)),
      annotation('greedy', minor),
      annotation('greedy', BLUNDER),
      annotation('greedy', losing),
      annotation('greedy', undefined, 0.002),
      annotation('llm', null),
      annotation('llm', null),
      annotation('llm', BLUNDER),
    ]);

    expect(Object.keys(index)).toEqual(['greedy', 'llm']);
    expect(index['greedy']).toEqual({
      decisions: 8,
      failed: 1,
      blunders: { minor: 1, major: 1, 'game-losing': 1 },
      per100: { minor: 12.5, major: 12.5, 'game-losing': 12.5, total: 37.5 },
      costUsd: expect.closeTo(0.082, 10) as number,
    });
    expect(index['llm']?.per100).toEqual({
      minor: 0,
      major: 33.33,
      'game-losing': 0,
      total: 33.33,
    });
  });

  it('is zero, not NaN, for a pilot whose every review failed', () => {
    expect(blunderIndex([annotation('clef', undefined)])['clef']?.per100.total).toBe(0);
  });
});
