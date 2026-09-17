/**
 * The LLM pilot against a Claude that does as it is told.
 *
 * Everything here runs on {@link stubClient}, which means every path can be
 * driven on purpose: the model answers, the model answers wrongly, the model
 * never answers, the API says the key is bad. Those four are the whole
 * behaviour, and the recovery rules are the interesting half — a pilot that
 * only works when the model works is not a pilot, it is a demo.
 *
 * What cannot be checked here is whether Claude plays well, or whether the
 * cache actually engages. Those need money and are in `llm-live.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import Anthropic from '@anthropic-ai/sdk';
import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';

import { LlmAgent, PilotApiError, type LlmAgentOptions } from './llm-agent.js';
import { memorySink } from './decision-log.js';
import { costUsd } from './pricing.js';
import { pilotPrompt } from './prompt.js';
import { EMPTY_REQUEST, SAMPLE_ORACLE, sampleRequest, sampleView } from './samples.fixtures.js';
import { renderContext } from './render.js';
import { type StubClient, type StubTurn, stubClient } from './stub.fixtures.js';

/** A pilot on a script, with the clock wound tight so nothing waits. */
function pilot(
  turns: readonly StubTurn[],
  options: Omit<LlmAgentOptions, 'client'> = {},
): { client: StubClient; agent: LlmAgent } {
  const client = stubClient(turns);
  return { client, agent: new LlmAgent({ client, timeoutMs: 20, ...options }) };
}

/** One decision, asked of a pilot. */
async function ask(
  it: LlmAgent,
  request: DecisionRequest = sampleRequest('priority'),
  turn = 4,
  gameId = 'game-1',
): Promise<Decision> {
  const base = sampleView();
  const view: PlayerView = { ...base, turn: { ...base.turn, number: turn, step: 'precombatMain' } };
  return it.decide(request, view, {
    gameId,
    index: 0,
    render: renderContext(SAMPLE_ORACLE),
  });
}

/** The text of the last user message of a call. */
function lastUser(params: Anthropic.MessageCreateParamsNonStreaming): string {
  const message = params.messages.at(-1);
  return typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content);
}

describe('one decision, one call', () => {
  it('sends the model the board and returns the answer as a decision', async () => {
    const { client, agent: llm } = pilot([
      { output: { choice: 'land:31', reasoning: 'curve out' } },
    ]);

    expect(await ask(llm)).toEqual({ kind: 'priority', option: 'land:31' });
    expect(client.calls).toHaveLength(1);
    expect(lastUser(client.calls[0]!)).toContain('Respond: choice=<id> to act');
    expect(client.calls[0]?.model).toBe('claude-haiku-4-5');
  });

  it('puts one cache breakpoint on the system prompt and nowhere else', async () => {
    const { client, agent: llm } = pilot([
      { output: { choice: 'pass', reasoning: 'a' } },
      { output: { choice: 'pass', reasoning: 'b' } },
    ]);
    await ask(llm);
    await ask(llm);

    for (const call of client.calls) {
      expect(call.system).toEqual([
        { type: 'text', text: pilotPrompt().text, cache_control: { type: 'ephemeral' } },
      ]);
      const marked = call.messages.filter((message) =>
        JSON.stringify(message).includes('cache_control'),
      );
      expect(marked).toHaveLength(0);
    }
    // Byte-identical prefix, which is the only reason a cache read is possible.
    expect(JSON.stringify(client.calls[0]?.system)).toBe(JSON.stringify(client.calls[1]?.system));
  });

  it('races one wall-clock deadline and aborts the call when it wins', async () => {
    const { client, agent: llm } = pilot([{ hangs: true }]);
    await ask(llm);
    // One deadline, not two: the SDK is not given a per-attempt timeout of its
    // own, it is given the signal this one fires.
    expect(client.options[0]?.timeout).toBeUndefined();
    expect(client.options[0]?.signal?.aborted).toBe(true);
  });

  it('answers a question with nothing to choose without calling anyone', async () => {
    const { client, agent: llm } = pilot([]);

    expect(await ask(llm, EMPTY_REQUEST)).toEqual({ kind: 'payAdditional', ids: [] });
    expect(client.calls).toHaveLength(0);
    expect(llm.log[0]?.auto).toBe(true);
  });
});

describe('the conversation it carries', () => {
  it('replays past decisions as a summary and an answer, not as whole boards', async () => {
    const { client, agent: llm } = pilot([
      { output: { choice: 'land:31', reasoning: 'curve out' } },
      { output: { choice: 'pass', reasoning: 'hold up Bolt' } },
    ]);
    await ask(llm);
    await ask(llm);

    const second = client.calls[1]!;
    expect(second.messages).toHaveLength(3);
    expect(second.messages[0]).toEqual({
      role: 'user',
      content: 'Turn 4 precombatMain - North (seat 0) — Play instants and activated abilities',
    });
    expect(second.messages[1]).toEqual({
      role: 'assistant',
      content: 'choice=land:31\nreasoning=curve out',
    });
    // The summary is a summary: no board line survived into the history.
    expect(JSON.stringify(second.messages.slice(0, 2))).not.toContain('Board:');
  });

  it('shows at most maxHistory decisions', async () => {
    const turns = Array.from({ length: 5 }, () => ({ output: { choice: 'pass', reasoning: 'x' } }));
    const { client, agent: llm } = pilot(turns, { maxHistory: 2 });
    for (let index = 0; index < 5; index += 1) await ask(llm);

    // Two pairs of history plus the decision being asked about.
    expect(client.calls.at(-1)?.messages).toHaveLength(5);
  });

  it('starts a new conversation for a new game', async () => {
    const { client, agent: llm } = pilot([
      { output: { choice: 'pass', reasoning: 'x' } },
      { output: { choice: 'pass', reasoning: 'y' } },
    ]);
    await ask(llm, sampleRequest('priority'), 4, 'game-1');
    await ask(llm, sampleRequest('priority'), 4, 'game-2');

    expect(client.calls[1]?.messages).toHaveLength(1);
  });
});

describe('an answer the engine would refuse', () => {
  const request = sampleRequest('declareBlockers');

  it('corrects it once, in band, and takes the corrected answer', async () => {
    const { client, agent: llm } = pilot([
      { output: { blocks: 'card:99:card:12', reasoning: 'chump' } },
      { output: { blocks: 'card:21:card:12', reasoning: 'wall blanks it' } },
    ]);

    expect(await ask(llm, request)).toEqual({
      kind: 'declareBlockers',
      blocks: [{ blocker: 'card:21', attacker: 'card:12' }],
    });
    expect(client.calls).toHaveLength(2);
    expect(lastUser(client.calls[1]!)).toContain(
      'Your last answer was refused: "card:99:card:12" is not',
    );
    expect(llm.log[0]?.response.attempts).toBe(2);
    expect(llm.log[0]?.auto).toBe(false);
  });

  it('gives up after the correction and takes the safe line', async () => {
    const { client, agent: llm } = pilot([
      { output: { blocks: 'card:99:card:12', reasoning: 'a' } },
      { output: { blocks: 'card:98:card:12', reasoning: 'b' } },
    ]);

    expect(await ask(llm, request)).toEqual({ kind: 'declareBlockers', blocks: [] });
    expect(client.calls).toHaveLength(2);
    expect(llm.log[0]?.response.recovery).toBe('invalid');
    expect(llm.log[0]?.response.error).toMatch(/"card:98:card:12" is not/u);
    expect(llm.log[0]?.auto).toBe(true);
  });

  it('treats a reply the schema rejected as a malformed answer', async () => {
    const { agent: llm } = pilot([
      { output: undefined as unknown as Record<string, unknown> },
      { output: { choice: 'pass', reasoning: 'ok' } },
    ]);

    expect(await ask(llm)).toEqual({ kind: 'priority', option: 'pass' });
    expect(llm.log[0]?.response.attempts).toBe(2);
  });
});

describe('a model that does not answer', () => {
  it('auto-passes when the call runs past its deadline', async () => {
    const { agent: llm } = pilot([{ hangs: true }]);

    expect(await ask(llm)).toEqual({ kind: 'priority', option: 'pass' });
    expect(llm.log[0]?.response.recovery).toBe('timeout');
    expect(llm.log[0]?.auto).toBe(true);
    expect(llm.concession).toBeUndefined();
  });

  it('forgets the conversation after a timeout, so the next call starts clean', async () => {
    const { client, agent: llm } = pilot([
      { output: { choice: 'land:31', reasoning: 'curve' } },
      { hangs: true },
      { output: { choice: 'pass', reasoning: 'again' } },
    ]);
    await ask(llm);
    await ask(llm);
    await ask(llm);

    expect(client.calls[2]?.messages).toHaveLength(1);
  });

  it('concedes with pilot_error after three in a row, and keeps the game moving', async () => {
    const { client, agent: llm } = pilot([{ hangs: true }, { hangs: true }, { hangs: true }]);
    for (let index = 0; index < 3; index += 1) await ask(llm);

    expect(llm.concession).toEqual({
      reason: 'pilot_error',
      detail: expect.stringContaining('3 failed calls in a row') as string,
      atDecision: 2,
    });
    expect(llm.log[2]?.response.recovery).toBe('conceded');

    // A conceded seat still answers, because the engine has no concede: it stops
    // costing money and takes the safe line for the rest of the game.
    expect(await ask(llm)).toEqual({ kind: 'priority', option: 'pass' });
    expect(client.calls).toHaveLength(3);
    expect(llm.log[3]?.response.recovery).toBe('conceded');
  });

  it('counts a transient API failure as a timeout, because the seat is equally stuck', async () => {
    const body = { type: 'error', error: { type: 'api_error', message: 'upstream fell over' } };
    const boom = new Anthropic.InternalServerError(500, body, undefined, new Headers());
    const { agent: llm } = pilot([{ throws: boom }]);

    expect(await ask(llm)).toEqual({ kind: 'priority', option: 'pass' });
    expect(llm.log[0]?.response.recovery).toBe('timeout');
    expect(llm.log[0]?.response.error).toContain('upstream fell over');
  });
});

describe('a failure no retry can fix', () => {
  it.each([
    ['401', new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers())],
    ['403', new Anthropic.PermissionDeniedError(403, {}, 'not permitted', new Headers())],
    ['404', new Anthropic.NotFoundError(404, {}, 'model not found', new Headers())],
  ])('throws PilotApiError on %s so the orchestrator abandons the run', async (_name, error) => {
    const { agent: llm } = pilot([{ throws: error }]);
    await expect(ask(llm)).rejects.toThrow(PilotApiError);
  });

  it('carries the status, so a caller can tell a bad key from a missing model', async () => {
    const { agent: llm } = pilot([
      { throws: new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers()) },
    ]);
    await expect(ask(llm)).rejects.toMatchObject({ status: 401 });
  });
});

describe('a pilot that has lost the thread', () => {
  it('auto-passes and resets once twenty turns go by with nothing done', async () => {
    const turns = Array.from({ length: 30 }, () => ({
      output: { choice: 'pass', reasoning: 'x' },
    }));
    const { client, agent: llm } = pilot(turns);

    // Turn 1 is where the pilot last did anything, and it passes from there on.
    await ask(llm, sampleRequest('priority'), 1);
    for (let turn = 2; turn <= 20; turn += 1) await ask(llm, sampleRequest('priority'), turn);
    const beforeStall = client.calls.length;

    await ask(llm, sampleRequest('priority'), 21);
    expect(llm.log.at(-1)?.response.recovery).toBe('stall');
    expect(client.calls).toHaveLength(beforeStall);

    // And the count restarts, so the pilot is asked again rather than abandoned.
    await ask(llm, sampleRequest('priority'), 22);
    expect(client.calls).toHaveLength(beforeStall + 1);
  });

  it('does not count a turn the pilot actually acted in', async () => {
    const turns = Array.from({ length: 30 }, (_, index) => ({
      output: { choice: index === 10 ? 'land:31' : 'pass', reasoning: 'x' },
    }));
    const { agent: llm } = pilot(turns);
    for (let turn = 1; turn <= 21; turn += 1) await ask(llm, sampleRequest('priority'), turn);

    expect(llm.log.every((entry) => entry.response.recovery === undefined)).toBe(true);
  });
});

describe('what a decision cost', () => {
  it('prices every kind of token the way the model charges for it', async () => {
    const { agent: llm } = pilot([
      {
        output: { choice: 'pass', reasoning: 'x' },
        usage: {
          input_tokens: 400,
          output_tokens: 60,
          cache_read_input_tokens: 5_000,
          cache_creation_input_tokens: 0,
        },
      },
    ]);
    await ask(llm);

    const entry = llm.log[0]!;
    expect(entry.usage).toEqual({ input: 400, cached: 5_000, cacheWrite: 0, output: 60 });
    // Haiku 4.5: $1/MTok in, $5/MTok out, a cache read a tenth of the input price.
    const expected = (400 * 1 + 5_000 * 0.1 + 60 * 5) / 1_000_000;
    expect(entry.costUsd).toBeCloseTo(expected, 12);
    expect(entry.costUsd).toBeCloseTo(costUsd('claude-haiku-4-5', entry.usage), 12);
  });

  it('adds up a retry into the one decision it belongs to', async () => {
    const { agent: llm } = pilot([
      {
        output: { blocks: '99:12', reasoning: 'a' },
        usage: { input_tokens: 10, output_tokens: 1 },
      },
      {
        output: { blocks: '21:12', reasoning: 'b' },
        usage: { input_tokens: 20, output_tokens: 2 },
      },
    ]);
    await ask(llm, sampleRequest('declareBlockers'));

    expect(llm.log[0]?.usage).toEqual({ input: 30, cached: 0, cacheWrite: 0, output: 3 });
  });

  it('charges nothing for a decision the model never saw', async () => {
    const { agent: llm } = pilot([{ hangs: true }]);
    await ask(llm);

    expect(llm.log[0]?.usage).toEqual({ input: 0, cached: 0, cacheWrite: 0, output: 0 });
    expect(llm.log[0]?.costUsd).toBe(0);
  });

  it('keeps a running total for the game', async () => {
    const { agent: llm } = pilot([
      {
        output: { choice: 'pass', reasoning: 'a' },
        usage: { input_tokens: 100, output_tokens: 10 },
      },
      {
        output: { choice: 'pass', reasoning: 'b' },
        usage: { input_tokens: 100, output_tokens: 10 },
      },
    ]);
    await ask(llm);
    await ask(llm);

    expect(llm.spend.calls).toBe(2);
    expect(llm.spend.usage).toEqual({ input: 200, cached: 0, cacheWrite: 0, output: 20 });
    expect(llm.spend.costUsd).toBeCloseTo((200 * 1 + 20 * 5) / 1_000_000, 12);
  });
});

describe('the decision log', () => {
  it('records enough of the exchange to replay it', async () => {
    const sink = memorySink();
    const client = stubClient([{ output: { choice: 'land:31', reasoning: 'curve out' } }]);
    const llm = new LlmAgent({ client, sink, timeoutMs: 20, now: counter() });
    await ask(llm);

    expect(sink.entries).toHaveLength(1);
    const entry = sink.entries[0]!;
    expect(entry.gameId).toBe('game-1');
    expect(entry.player).toBe(0);
    expect(entry.turn).toBe(4);
    expect(entry.requestKind).toBe('priority');
    expect(entry.render).toContain('Choices (4):');
    expect(entry.response.output).toEqual({ choice: 'land:31', reasoning: 'curve out' });
    expect(entry.model).toBe('claude-haiku-4-5');
    expect(entry.promptVersion).toBe(pilotPrompt().version);
    expect(entry.latencyMs).toBe(1);
    expect(JSON.parse(JSON.stringify(entry))).toEqual(entry);
  });

  it('is readable off the agent, for a caller that wants no sink at all', async () => {
    const { agent: llm } = pilot([{ output: { choice: 'pass', reasoning: 'x' } }]);
    await ask(llm);
    expect(llm.log).toHaveLength(1);
  });

  it('builds no prompt at all for a seat that has already conceded', async () => {
    const { agent: llm } = pilot([{ hangs: true }, { hangs: true }, { hangs: true }]);
    for (let index = 0; index < 3; index += 1) await ask(llm);
    await ask(llm);

    // Nothing will read it, and it is the biggest string in the log.
    expect(llm.log.at(-1)?.render).toBe('');
    expect(llm.log[0]?.render).not.toBe('');
  });
});

describe('a different model', () => {
  it('is named in the log and priced as itself', async () => {
    const llm = new LlmAgent({
      client: stubClient([
        {
          output: { choice: 'pass', reasoning: 'x' },
          usage: { input_tokens: 1_000, output_tokens: 100 },
        },
      ]),
      model: 'claude-sonnet-5',
      timeoutMs: 20,
    });
    await ask(llm);

    expect(llm.name).toBe('llm(claude-sonnet-5)');
    expect(llm.log[0]?.model).toBe('claude-sonnet-5');
    expect(llm.log[0]?.costUsd).toBeCloseTo((1_000 * 2 + 100 * 10) / 1_000_000, 12);
  });
});

/** A clock that ticks one millisecond per read, so latency is assertable. */
function counter(): () => number {
  let now = 0;
  return () => {
    now += 1;
    return now;
  };
}
