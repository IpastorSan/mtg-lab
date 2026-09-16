/**
 * A polite, cached Scryfall client — the only place in the repo that talks to
 * api.scryfall.com.
 *
 * Every response is cached on disk, so the first run is the slow one and each
 * run after it is offline and deterministic. Requests are serialised through a
 * single promise chain, so the delay between them holds even when callers fire
 * off lookups concurrently.
 *
 * Rate limiting is deliberately far below Scryfall's published ceiling: see
 * `DEFAULT_DELAY_MS`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { ScryfallCard, ScryfallList } from './types.js';

/** The benchmark's card pool: Standard, on Arena, no Universes Beyond. */
export const STANDARD_POOL_QUERY = 'f:standard game:arena -is:ub';

const API_ROOT = 'https://api.scryfall.com';

/**
 * Scryfall publishes a ceiling of 10 requests a second, but handed out 429s at
 * 5/s from this network and its 429 body threatens a block for ignoring it.
 * Two a second has never been throttled: a cold pool fetch is ~15 pages, and
 * every run after the first is served from the cache.
 */
const DEFAULT_DELAY_MS = 500;
/** A 429 asks for 60 s; wait double, because retrying too early re-arms it. */
const DEFAULT_COOLDOWN_MS = 120_000;
const MAX_ATTEMPTS = 5;

/** The slice of `Response` we use, so a test can hand in a plain object. */
export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/** `globalThis.fetch`, narrowed to what the client asks of it. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<HttpResponse>;

export interface ScryfallClientOptions {
  /** Root for cached search pages. */
  readonly cacheDir?: string;
  /**
   * Per-arena-id cache. Defaults to `<cacheDir>/arena`; point it at
   * `~/.cache/mtg-explorer/scryfall` to reuse the exporter's files as they are.
   */
  readonly arenaDir?: string;
  readonly delayMs?: number;
  /** How long a 429 parks every request, when it names no `Retry-After`. */
  readonly cooldownMs?: number;
  /** Scryfall requires one, and blocks clients that do not send it. */
  readonly userAgent?: string;
  /** `--refresh`: ignore what is cached, fetch again and overwrite it. */
  readonly refresh?: boolean;
  readonly fetch?: FetchLike;
  /** Where retry notices go; stderr by default. */
  readonly warn?: (message: string) => void;
}

/** What `byArenaId` writes when Scryfall knows no such arena id. */
interface ArenaTombstone {
  readonly _missing: true;
  readonly arena_id: number;
}

/** A cached search page: the response Scryfall sent, plus when we asked. */
interface CachedSearchPage extends ScryfallList {
  readonly fetchedAt: string;
}

export class ScryfallClient {
  readonly #cacheDir: string;
  readonly #arenaDir: string;
  readonly #delayMs: number;
  readonly #cooldownMs: number;
  readonly #userAgent: string;
  readonly #refresh: boolean;
  readonly #fetch: FetchLike;
  readonly #warn: (message: string) => void;

  /** Tail of the request chain: every request waits for the one before it. */
  #pending: Promise<unknown> = Promise.resolve();
  #lastRequestAt = 0;

  constructor(options: ScryfallClientOptions = {}) {
    this.#cacheDir = options.cacheDir ?? join(homedir(), '.cache', 'mtg-lab', 'scryfall');
    this.#arenaDir = options.arenaDir ?? join(this.#cacheDir, 'arena');
    this.#delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
    this.#cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.#userAgent = options.userAgent ?? 'mtg-lab/0.1';
    this.#refresh = options.refresh ?? false;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#warn =
      options.warn ??
      ((message) => {
        console.warn(message);
      });
  }

  /** GET a Scryfall path or an absolute URL as JSON. `null` means 404. */
  async get<T>(pathOrUrl: string): Promise<T | null> {
    const body = await this.text(pathOrUrl);
    return body === null ? null : (JSON.parse(body) as T);
  }

  /**
   * GET as text, paced and retried but not cached. `null` means 404.
   *
   * This and `cachedText` are the generic layer under the Scryfall methods:
   * they take a URL and an `accept`, so the starter-deck scraper can put its
   * one HTML page through the same pacing, back-off and cache.
   */
  text(pathOrUrl: string, accept = 'application/json'): Promise<string | null> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API_ROOT}${pathOrUrl}`;
    // #pending never rejects — it is the caught tail of the previous request.
    const request = this.#pending.then(() => this.#request(url, accept));
    this.#pending = request.catch(() => undefined);
    return request;
  }

  /**
   * GET `url` unless `cachePath` already holds the answer. A 404 is cached too,
   * as an empty file, so a card that genuinely does not exist is asked for once.
   *
   * The caller picks the path here, unlike `searchAll` and `byArenaId`, which
   * own their layout: this is what keeps the scraper's cache readable.
   */
  async cachedText(cachePath: string, url: string, accept?: string): Promise<string | null> {
    if (!this.#refresh) {
      const cached = await readFile(cachePath, 'utf8').catch(() => null);
      if (cached !== null) {
        return cached.length === 0 ? null : cached;
      }
    }

    const body = await this.text(url, accept);
    await write(cachePath, body ?? '');
    return body;
  }

  /**
   * Every card matching `query`, following `next_page` to the end.
   *
   * Pages are cached one file each under `<cacheDir>/search/<sha1(query)>/`, so
   * a run interrupted halfway resumes from where it stopped.
   */
  async searchAll(query: string): Promise<ScryfallCard[]> {
    const pageDir = join(this.#cacheDir, 'search', sha1(query));
    const cards: ScryfallCard[] = [];

    let url: string | undefined =
      `${API_ROOT}/cards/search?q=${encodeURIComponent(query)}&unique=cards&order=name`;
    for (let page = 1; url !== undefined; page += 1) {
      const body = await this.#searchPage(join(pageDir, `page-${String(page)}.json`), url);
      if (body === null) {
        break; // 404: the query matched nothing.
      }
      cards.push(...body.data);
      url = body.has_more === true ? body.next_page : undefined;
    }

    return cards;
  }

  /**
   * The card with MTGA's `grp_id`, or `null` when Scryfall has no match.
   *
   * Cached one file per id in the shape `mtga-linux-exporter` writes, tombstones
   * included, so its `~/.cache/mtg-explorer/scryfall` files can be copied in —
   * or read in place by pointing `arenaDir` at them.
   */
  async byArenaId(grpId: number): Promise<ScryfallCard | null> {
    const cachePath = join(this.#arenaDir, `${String(grpId)}.json`);
    if (!this.#refresh) {
      const cached = await readJson<ScryfallCard | ArenaTombstone>(cachePath);
      if (cached !== null) {
        return isTombstone(cached) ? null : cached;
      }
    }

    const card = await this.get<ScryfallCard>(`/cards/arena/${String(grpId)}`);
    const tombstone: ArenaTombstone = { _missing: true, arena_id: grpId };
    await write(cachePath, JSON.stringify(card ?? tombstone));
    return card;
  }

  async #searchPage(cachePath: string, url: string): Promise<CachedSearchPage | null> {
    if (!this.#refresh) {
      const cached = await readJson<CachedSearchPage>(cachePath);
      if (cached !== null) {
        return cached;
      }
    }

    const page = await this.get<ScryfallList>(url);
    if (page === null) {
      return null;
    }
    const stored: CachedSearchPage = { ...page, fetchedAt: new Date().toISOString() };
    await write(cachePath, JSON.stringify(stored));
    return stored;
  }

  /** One request, waiting out the pacing delay and any back-off it is told to. */
  async #request(url: string, accept: string): Promise<string | null> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const waitMs = this.#delayMs - (Date.now() - this.#lastRequestAt);
      if (waitMs > 0) {
        await delay(waitMs);
      }
      this.#lastRequestAt = Date.now();

      const response = await this.#fetch(url, {
        headers: { 'User-Agent': this.#userAgent, Accept: accept },
      });
      if (response.status === 404) {
        return null;
      }
      if (response.ok) {
        return await response.text();
      }
      if (response.status !== 429 && response.status < 500) {
        throw new Error(`GET ${url} -> ${String(response.status)} ${response.statusText}`);
      }

      const backoffMs = response.status === 429 ? this.#retryAfterMs(response) : attempt * 1000;
      this.#warn(
        `  ${String(response.status)} from Scryfall, waiting ${String(Math.round(backoffMs / 1000))}s…`,
      );
      await delay(backoffMs);
    }
    throw new Error(`GET ${url} -> gave up after ${String(MAX_ATTEMPTS)} attempts`);
  }

  /** Double whatever the 429 asks for — retrying at the stated time re-arms it. */
  #retryAfterMs(response: HttpResponse): number {
    const header = response.headers.get('retry-after');
    const seconds = header === null ? Number.NaN : Number(header);
    return Number.isFinite(seconds) ? seconds * 2000 : this.#cooldownMs;
  }
}

function isTombstone(cached: ScryfallCard | ArenaTombstone): cached is ArenaTombstone {
  return '_missing' in cached && cached._missing;
}

function sha1(value: string): string {
  return createHash('sha1').update(value).digest('hex');
}

async function readJson<T>(path: string): Promise<T | null> {
  const body = await readFile(path, 'utf8').catch(() => null);
  if (body === null) {
    return null;
  }
  try {
    return JSON.parse(body) as T;
  } catch {
    return null; // A half-written cache file is worth re-fetching, not crashing over.
  }
}

async function write(path: string, body: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
}
