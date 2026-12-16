import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClefClient, clefFromEnv, type FetchLike, type HttpResponse } from './clef.js';

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } satisfies HttpResponse;
}

const OK_BODY = {
  result: {
    model: 'clef-flash',
    answers: {
      removal: { type: 'noul', noul: 0.96 },
      speed: {
        type: 'choice',
        choice: 'instant',
        probabilities: { instant: 0.95, sorcery: 0.03, permanent: 0.02 },
        confidence: 0.87,
      },
    },
    usage: { input_tokens: 2_000_000, output_tokens: 0 },
  },
  success: true,
  errors: [],
};

const QUESTIONS = {
  removal: { type: 'noul', instructions: 'Does it remove a creature?' },
  speed: {
    type: 'choice',
    instructions: 'When can it be cast?',
    criteria: { instant: 'any time', sorcery: 'main phase', permanent: 'it stays' },
  },
} as const;

function client(fetch: FetchLike, warn = vi.fn()) {
  return new ClefClient({ accountId: 'acct', apiToken: 'tok', fetch, warn, cooldownMs: 1 });
}

describe('ClefClient', () => {
  it('posts the questions with the token and reads answers and cost', async () => {
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(response(200, OK_BODY)));
    const result = await client(fetch).classify('Murder', QUESTIONS);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/cloudflare/clef-flash',
    );
    expect(init?.headers['Authorization']).toBe('Bearer tok');
    expect(JSON.parse(init?.body ?? '')).toEqual({
      model: 'clef-flash',
      state: 'Murder',
      questions: QUESTIONS,
    });
    expect(result.answers['removal']).toEqual({ type: 'noul', noul: 0.96 });
    expect(result.usage).toEqual({ inputTokens: 2_000_000, outputTokens: 0 });
    expect(result.costUsd).toBeCloseTo(0.076);
  });

  it('retries a 429 and a 5xx, then answers', async () => {
    const fetch = vi
      .fn<FetchLike>()
      .mockResolvedValueOnce(response(429, 'slow down'))
      .mockResolvedValueOnce(response(503, 'busy'))
      .mockResolvedValueOnce(response(200, OK_BODY));
    const warn = vi.fn();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const pending = client(fetch, warn).classify('Murder', QUESTIONS);
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ costUsd: expect.any(Number) as number });
    } finally {
      vi.useRealTimers();
    }
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('fails at once on a 4xx, with Workers AI’s own message', async () => {
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(response(400, { success: false, errors: [{ message: 'bad question' }] })),
    );
    const failure = client(fetch).classify('Murder', QUESTIONS);
    await expect(failure).rejects.toThrow(/400.*bad question/);
    await expect(failure).rejects.toMatchObject({
      name: 'ClefHttpError',
      status: 400,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fails at once on the 429 that says the daily allocation is spent', async () => {
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(
        response(429, {
          success: false,
          errors: [{ message: 'you have used up your daily free allocation', code: 4006 }],
        }),
      ),
    );
    const failure = client(fetch).classify('Murder', QUESTIONS);
    await expect(failure).rejects.toMatchObject({ name: 'ClefHttpError', status: 429 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses an answer that leaves a question out', async () => {
    const body = {
      ...OK_BODY,
      result: { ...OK_BODY.result, answers: { removal: OK_BODY.result.answers.removal } },
    };
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(response(200, body)));
    await expect(client(fetch).classify('Murder', QUESTIONS)).rejects.toThrow(/speed/);
  });

  it('caps the rate: six calls at 10/s span half a second', async () => {
    const started: number[] = [];
    const fetch = vi.fn<FetchLike>(() => {
      started.push(Date.now());
      return Promise.resolve(response(200, OK_BODY));
    });
    const clef = client(fetch);
    await Promise.all(Array.from({ length: 6 }, () => clef.classify('Murder', QUESTIONS)));
    const first = started[0] ?? 0;
    const last = started.at(-1) ?? 0;
    expect(last - first).toBeGreaterThanOrEqual(480);
  });
});

describe('clefFromEnv', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    delete process.env['CLOUDFLARE_ACCOUNT_ID'];
    delete process.env['CLOUDFLARE_API_TOKEN'];
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('names exactly what is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clef-env-'));
    process.env['CLOUDFLARE_ACCOUNT_ID'] = 'acct';
    expect(() => clefFromEnv({ cwd: dir })).toThrow(
      /needs CLOUDFLARE_API_TOKEN — set them in the environment/,
    );
  });

  it('reads the nearest .env above the working directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clef-env-'));
    writeFileSync(join(dir, '.env'), 'CLOUDFLARE_ACCOUNT_ID=acct\nCLOUDFLARE_API_TOKEN=tok\n');
    expect(clefFromEnv({ cwd: join(dir, 'nested', 'deeper') })).toBeInstanceOf(ClefClient);
  });
});
