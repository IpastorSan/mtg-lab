/**
 * A Claude that answers from a script.
 *
 * Every test of the LLM pilot that is not the live one runs against this: it
 * records what it was asked, replies with whatever the script says, and counts
 * tokens so the cost arithmetic has something to be right about. What it
 * deliberately does *not* do is validate the request against the schema — the
 * whole point of several tests is to hand the pilot an answer the real grammar
 * could never have produced and watch what it does with it.
 *
 * Test material, excluded from the published build.
 */
import type Anthropic from '@anthropic-ai/sdk';

import type { PilotClient, PilotReply } from './llm-agent.js';

/** What one scripted reply is. */
export type StubTurn =
  | { readonly output: Record<string, unknown>; readonly usage?: Partial<StubUsage> }
  | { readonly throws: unknown }
  | { readonly hangs: true };

/** The four token counts a reply carries. */
export interface StubUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** A stub client, and everything it saw. */
export interface StubClient extends PilotClient {
  /** Every request it was handed, in order. */
  readonly calls: readonly Anthropic.MessageCreateParamsNonStreaming[];
  /** Every request option it was handed, in order. */
  readonly options: readonly (Anthropic.RequestOptions | undefined)[];
}

/** What a reply reports spending when the script does not say. */
const DEFAULT_USAGE: StubUsage = {
  input_tokens: 100,
  output_tokens: 20,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/**
 * A client that replies with `turns`, in order.
 *
 * Running past the end of the script is a thrown error rather than a repeat of
 * the last reply: a test that got more calls than it wrote has found something,
 * and quietly giving it an answer would hide it.
 */
export function stubClient(turns: readonly StubTurn[]): StubClient {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const options: (Anthropic.RequestOptions | undefined)[] = [];
  let next = 0;

  return {
    calls,
    options,
    messages: {
      parse(
        params: Anthropic.MessageCreateParamsNonStreaming,
        requestOptions?: Anthropic.RequestOptions,
      ): Promise<PilotReply> {
        calls.push(params);
        options.push(requestOptions);
        const turn = turns[next];
        next += 1;
        if (turn === undefined) {
          return Promise.reject(
            new Error(
              `the stub was asked ${String(next)} times but the script has ${String(turns.length)}`,
            ),
          );
        }
        // Whatever the script says a failure looks like, including things that
        // are not `Error`s: the pilot has to survive those too.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        if ('throws' in turn) return Promise.reject(turn.throws);
        if ('hangs' in turn) return new Promise<PilotReply>(() => undefined);
        return Promise.resolve({
          parsed_output: turn.output,
          usage: { ...DEFAULT_USAGE, ...turn.usage },
        });
      },
    },
  };
}
