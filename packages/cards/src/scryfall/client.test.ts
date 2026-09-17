import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ScryfallClient, STANDARD_POOL_QUERY } from './client.js';
import type { FetchLike, HttpResponse } from './client.js';
import type { ScryfallCard } from './types.js';

let cacheDir: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'mtg-lab-scryfall-'));
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

function reply(status: number, body: string, headers: Record<string, string> = {}): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `status ${String(status)}`,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: () => Promise.resolve(body),
  };
}

/** A fetch that hands out `responses` in order and records what it was asked. */
function stubFetch(responses: readonly HttpResponse[]): {
  fetch: FetchLike;
  calls: { url: string; headers: Record<string, string> }[];
} {
  const queue = [...responses];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, headers: init.headers });
      const next = queue.shift();
      if (next === undefined) {
        throw new Error(`unexpected request: ${url}`);
      }
      return Promise.resolve(next);
    },
  };
}

function card(name: string, arenaId = 1): ScryfallCard {
  return {
    id: `id-${name}`,
    name,
    arena_id: arenaId,
    set: 'dsk',
    set_type: 'expansion',
    collector_number: '1',
    rarity: 'common',
    layout: 'normal',
    cmc: 1,
    type_line: 'Creature — Test',
    color_identity: [],
    keywords: [],
    legalities: { standard: 'legal' },
    games: ['arena'],
    digital: false,
    promo: false,
    released_at: '2026-01-01',
  };
}

function page(names: readonly string[], nextPage?: string): HttpResponse {
  return reply(
    200,
    JSON.stringify({
      object: 'list',
      has_more: nextPage !== undefined,
      next_page: nextPage,
      data: names.map((name) => card(name)),
    }),
  );
}

function client(
  fetch: FetchLike,
  options: { refresh?: boolean; arenaDir?: string } = {},
): ScryfallClient {
  return new ScryfallClient({
    cacheDir,
    delayMs: 0,
    cooldownMs: 0,
    fetch,
    warn: () => undefined,
    ...options,
  });
}

describe('searchAll', () => {
  it('follows next_page to the end and sends the User-Agent every time', async () => {
    const next = 'https://api.scryfall.com/cards/search?q=x&page=2';
    const stub = stubFetch([page(['Alpha', 'Beta'], next), page(['Gamma'])]);

    const cards = await client(stub.fetch).searchAll(STANDARD_POOL_QUERY);

    expect(cards.map((found) => found.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(stub.calls).toHaveLength(2);
    expect(stub.calls[0]?.url).toContain(encodeURIComponent(STANDARD_POOL_QUERY));
    expect(stub.calls[1]?.url).toBe(next);
    for (const call of stub.calls) {
      expect(call.headers['User-Agent']).toBe('mtg-lab/0.1');
    }
  });

  it('serves a second run from the page cache without a single request', async () => {
    const next = 'https://api.scryfall.com/cards/search?q=x&page=2';
    const first = stubFetch([page(['Alpha'], next), page(['Beta'])]);
    await client(first.fetch).searchAll(STANDARD_POOL_QUERY);

    const second = stubFetch([]);
    const cards = await client(second.fetch).searchAll(STANDARD_POOL_QUERY);

    expect(cards.map((found) => found.name)).toEqual(['Alpha', 'Beta']);
    expect(second.calls).toHaveLength(0);
  });

  it('records when each page was fetched, so a stale cache can be spotted', async () => {
    const stub = stubFetch([page(['Alpha'])]);
    await client(stub.fetch).searchAll(STANDARD_POOL_QUERY);

    const searchDir = join(cacheDir, 'search');
    const [query] = await readdir(searchDir);
    const cached = JSON.parse(
      await readFile(join(searchDir, query ?? '', 'page-1.json'), 'utf8'),
    ) as { fetchedAt: string };
    expect(Date.parse(cached.fetchedAt)).not.toBeNaN();
  });

  it('refetches when refresh bypasses the cache', async () => {
    const first = stubFetch([page(['Alpha'])]);
    await client(first.fetch).searchAll(STANDARD_POOL_QUERY);

    const second = stubFetch([page(['Renamed'])]);
    const cards = await client(second.fetch, { refresh: true }).searchAll(STANDARD_POOL_QUERY);

    expect(cards.map((found) => found.name)).toEqual(['Renamed']);
    expect(second.calls).toHaveLength(1);
  });

  it('waits out a 429 and retries the same page', async () => {
    const warnings: string[] = [];
    const stub = stubFetch([reply(429, 'slow down', { 'retry-after': '0' }), page(['Alpha'])]);
    const throttled = new ScryfallClient({
      cacheDir,
      delayMs: 0,
      cooldownMs: 0,
      fetch: stub.fetch,
      warn: (message) => warnings.push(message),
    });

    const cards = await throttled.searchAll(STANDARD_POOL_QUERY);

    expect(cards.map((found) => found.name)).toEqual(['Alpha']);
    expect(stub.calls).toHaveLength(2);
    expect(warnings[0]).toContain('429');
  });

  it('keeps requests delayMs apart even when callers do not wait', async () => {
    const stub = stubFetch([page(['Alpha']), page(['Beta'])]);
    const paced = new ScryfallClient({ cacheDir, delayMs: 40, fetch: stub.fetch });

    const startedAt = Date.now();
    await Promise.all([paced.searchAll('one'), paced.searchAll('two')]);

    // libuv rounds timers to whole milliseconds, so a 40 ms setTimeout can wake
    // after 39.x ms of wall clock; allow that without letting a missing delay pass.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(38);
  });
});

describe('byArenaId', () => {
  it('tombstones an arena id Scryfall does not know and never asks twice', async () => {
    const first = stubFetch([reply(404, 'not found')]);
    expect(await client(first.fetch).byArenaId(999)).toBeNull();

    const second = stubFetch([]);
    expect(await client(second.fetch).byArenaId(999)).toBeNull();
    expect(second.calls).toHaveLength(0);

    const tombstone = JSON.parse(
      await readFile(join(cacheDir, 'arena', '999.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(tombstone).toEqual({ _missing: true, arena_id: 999 });
  });

  it('caches a hit in the exporter shape', async () => {
    const stub = stubFetch([reply(200, JSON.stringify(card('Alpha', 77)))]);
    const found = await client(stub.fetch).byArenaId(77);

    expect(found?.name).toBe('Alpha');
    expect(stub.calls[0]?.url).toBe('https://api.scryfall.com/cards/arena/77');
    const cached = JSON.parse(
      await readFile(join(cacheDir, 'arena', '77.json'), 'utf8'),
    ) as ScryfallCard;
    expect(cached.arena_id).toBe(77);
  });

  it("reads mtga-linux-exporter's cache directory unchanged", async () => {
    const exporterDir = join(cacheDir, 'mtg-explorer');
    await mkdir(exporterDir, { recursive: true });
    await writeFile(join(exporterDir, '12345.json'), JSON.stringify(card('Exported', 12345)));
    await writeFile(
      join(exporterDir, '54321.json'),
      '{"_missing": true, "arena_id": 54321}', // exactly what the Python writes
    );

    const stub = stubFetch([]);
    const reader = client(stub.fetch, { arenaDir: exporterDir });

    expect((await reader.byArenaId(12345))?.name).toBe('Exported');
    expect(await reader.byArenaId(54321)).toBeNull();
    expect(stub.calls).toHaveLength(0);
  });
});
