/**
 * The OpenRouter client against a `fetch` that records what it was sent.
 *
 * No network: the body that would go out, the reply as OpenRouter writes it, and
 * the translation `LlmAgent` relies on are what is checked.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

import {
  type ChatClient,
  type ChatRequest,
  OpenRouterClient,
  OpenRouterError,
  openRouterPilotClient,
} from './openrouter.js';

/** A `fetch` that answers every call with one status and body, and keeps the calls. */
function stubFetch(
  status: number,
  body: unknown,
): typeof fetch & { calls: [string, RequestInit][] } {
  const calls: [string, RequestInit][] = [];
  // The client only ever passes a string URL.
  const fake = (input: string, init?: RequestInit): Promise<Response> => {
    calls.push([input, init ?? {}]);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(fake as typeof fetch, { calls });
}

const COMPLETION = {
  choices: [{ message: { content: '{"blunder": null}' } }],
  usage: {
    prompt_tokens: 1200,
    completion_tokens: 300,
    cost: 0.00042,
    prompt_tokens_details: { cached_tokens: 1024 },
  },
};

describe('a chat call', () => {
  it('sends the model without its openrouter/ prefix, the schema and the effort', async () => {
    const fetch = stubFetch(200, COMPLETION);
    const client = new OpenRouterClient({ apiKey: 'k', baseUrl: 'https://or.test', fetch });
    const reply = await client.chat({
      model: 'openrouter/openai/gpt-5-nano',
      messages: [{ role: 'user', content: 'hi' }],
      schema: { name: 's', schema: { type: 'object' }, strict: true },
      reasoningEffort: 'low',
      maxTokens: 100,
    });

    const [url, init] = fetch.calls[0] ?? ['', {}];
    expect(url).toBe('https://or.test/chat/completions');
    expect(init.headers).toMatchObject({ authorization: 'Bearer k' });
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'openai/gpt-5-nano',
      messages: [{ role: 'user', content: 'hi' }],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 's', schema: { type: 'object' }, strict: true },
      },
      reasoning: { effort: 'low' },
      max_tokens: 100,
      usage: { include: true },
    });
    expect(reply).toEqual({
      content: '{"blunder": null}',
      usage: { input: 176, cached: 1024, cacheWrite: 0, output: 300 },
      costUsd: 0.00042,
    });
  });

  it('throws the status for a refusal', async () => {
    const client = new OpenRouterClient({ apiKey: 'k', fetch: stubFetch(402, { error: 'x' }) });
    const call = client.chat({ model: 'm', messages: [] });
    await expect(call).rejects.toThrow(OpenRouterError);
    await expect(call).rejects.toMatchObject({ status: 402 });
  });

  it('reads what the key has spent', async () => {
    const fetch = stubFetch(200, { data: { usage: 1.25 } });
    expect(await new OpenRouterClient({ apiKey: 'k', fetch }).spend()).toBe(1.25);
    expect(fetch.calls[0]?.[0]).toBe('https://openrouter.ai/api/v1/auth/key');
  });
});

describe('the pilot adapter', () => {
  it('turns a Messages call into a chat and the answer into parsed_output', async () => {
    const seen: ChatRequest[] = [];
    const chat: ChatClient = {
      chat(request) {
        seen.push(request);
        return Promise.resolve({
          content: '{"choice":"pass","reasoning":"nothing to do"}',
          usage: { input: 10, cached: 90, cacheWrite: 0, output: 5 },
          costUsd: 0.0001,
        });
      },
    };
    const format = zodOutputFormat(z.object({ choice: z.enum(['pass']), reasoning: z.string() }));
    const reply = await openRouterPilotClient(chat).messages.parse({
      model: 'openrouter/openai/gpt-5-nano',
      max_tokens: 2048,
      system: [{ type: 'text', text: 'the rules', cache_control: { type: 'ephemeral' } }],
      messages: [
        { role: 'user', content: 'earlier' },
        { role: 'assistant', content: 'choice=pass' },
        { role: 'user', content: 'now' },
      ],
      output_config: { format },
    });

    expect(reply).toEqual({
      parsed_output: { choice: 'pass', reasoning: 'nothing to do' },
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 90,
        cache_creation_input_tokens: 0,
      },
    });
    expect(seen[0]).toMatchObject({
      model: 'openrouter/openai/gpt-5-nano',
      messages: [
        { role: 'system', content: 'the rules' },
        { role: 'user', content: 'earlier' },
        { role: 'assistant', content: 'choice=pass' },
        { role: 'user', content: 'now' },
      ],
      schema: { name: 'decision', schema: format.schema, strict: false },
      reasoningEffort: 'low',
      maxTokens: 8192,
    });
  });

  it('hands back null for an answer that is not JSON, for the pilot to refuse', async () => {
    const chat: ChatClient = {
      chat: () =>
        Promise.resolve({
          content: 'pass',
          usage: { input: 1, cached: 0, cacheWrite: 0, output: 1 },
          costUsd: undefined,
        }),
    };
    const reply = await openRouterPilotClient(chat).messages.parse({
      model: 'm',
      max_tokens: 1,
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(reply.parsed_output).toBeNull();
  });
});
