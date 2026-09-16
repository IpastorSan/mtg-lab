/**
 * Scrape the 15 MTG Arena starter decks from Draftsim, resolve every card name
 * on Scryfall, and write `data/decks/starters/<slug>.json` plus a legality
 * README.
 *
 * Run it with `mise exec -- node scripts/scrape-starters.ts` — Node 26 strips
 * the types, so there is no build step.
 *
 * Every HTTP response is cached under `~/.cache/mtg-lab/`, so a second run is
 * offline and produces byte-identical decklists (only `fetchedAt` moves).
 * Delete that directory to re-fetch.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SOURCE_URL = 'https://draftsim.com/mtg-arena-starter-decks/';
const USER_AGENT = 'mtg-lab/0.1';
/**
 * Scryfall's published ceiling is 10 requests a second, but it handed out 429s
 * at 5/s from this address, and its 429 body threatens a network block for
 * ignoring it. Two requests a second is plenty: a cold run is ~300 names, so
 * ~3 minutes, and every run after that is served from the cache.
 */
const SCRYFALL_DELAY_MS = 500;
/** A 429 asks for 60 seconds; wait double, because retrying too early re-arms it. */
const RATE_LIMIT_COOLDOWN_MS = 120_000;
const MAX_ATTEMPTS = 5;
/** Universes Beyond sets, which the Standard benchmark excludes. */
const UNIVERSES_BEYOND_SETS = new Set(['fin', 'spm', 'tla', 'tmt']);
const COLOR_ORDER = ['W', 'U', 'B', 'R', 'G'];

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT_DIR = join(REPO_ROOT, 'data', 'decks', 'starters');
const CACHE_ROOT = join(homedir(), '.cache', 'mtg-lab');

/**
 * One sentence per deck, written here rather than scraped: the article's prose
 * is about how to *upgrade* each deck, not how it wins. Decks not listed fall
 * back to the first sentence of their "Strengths and Weaknesses" section.
 */
const STRATEGIES = new Map<string, string>([
  [
    'keep-the-peace',
    'Go wide with cheap white creatures, gain incidental life from Impassioned Orator and Angel of Vitality, and use Pacifism to walk past blockers.',
  ],
  [
    'aerial-domination',
    'Block on the ground and win in the air: cheap walls buy time while fliers and Winged Words carry the game.',
  ],
  [
    'goblins-everywhere',
    'Mono-red goblin aggro that floods the board with cheap bodies and finishes with Goblin Gang Leader and Ogre Battledriver.',
  ],
  [
    'graveyard-gifts',
    'Dimir value: trade off early, fill the graveyard, and grind the opponent out with recursion and card advantage.',
  ],
  [
    'cold-blooded-killers',
    'Mono-black vampires and death triggers that reward the opponent losing life, backed by cheap removal.',
  ],
  [
    'large-and-in-charge',
    'Green stompy: ramp with Ilysian Caryatid and Woodland Mystic into creatures that simply outsize the board.',
  ],
  [
    'morbid-machinations',
    'Golgari sacrifice: cheap bodies and mana elves feed death triggers for steady drain and card advantage.',
  ],
  [
    'reckless-raid',
    'Rakdos aggro built on raid payoffs — curve out with cheap attackers and keep attacking to switch them on.',
  ],
  [
    'arcane-aerialists',
    'Azorius fliers: almost every creature has flying, so every pump and tempo effect points at the same evasive clock.',
  ],
  [
    'might-of-the-legion',
    'Boros go-wide aggro: cheap attackers plus team pumps like Dauntless Veteran to push the last points through.',
  ],
  [
    'cat-attack',
    'Selesnya cats that buff each other, with Regal Caracal and Felidar Savior turning a wide board into a lethal one.',
  ],
  [
    'path-of-power',
    'Gruul ramp-aggro: mana creatures accelerate into large threats that start attacking on turn three.',
  ],
  [
    'wondrous-wizardry',
    'Izzet spells-matter: cheap instants and sorceries grow Enigma Drake and Tolarian Terror while Balmor pushes the team through.',
  ],
  [
    'vampiric-hunger',
    "Orzhov lifegain: Ajani's Pridemate and Vengeful Bloodwitch convert every point of life swung into a bigger board.",
  ],
  [
    'learn-from-the-land',
    'Simic landfall value: extra land drops and Tatyova turn lands into cards and into very large creatures.',
  ],
]);

interface ScryfallCard {
  readonly name: string;
  readonly set: string;
  readonly collector_number: string;
  readonly released_at: string;
  readonly promo: boolean;
  readonly games: readonly string[];
  readonly color_identity: readonly string[];
  readonly legalities: Readonly<Record<string, string>>;
}

interface ScryfallList {
  readonly data: readonly ScryfallCard[];
}

interface DeckEntry {
  readonly count: number;
  readonly name: string;
}

interface ScrapedDeck {
  readonly name: string;
  readonly slug: string;
  readonly strategy: string;
  readonly entries: readonly DeckEntry[];
}

interface ResolvedEntry extends DeckEntry {
  readonly card: ScryfallCard | null;
}

interface DeckReport {
  readonly deck: ScrapedDeck;
  readonly colors: readonly string[];
  readonly total: number;
  readonly resolved: number;
  readonly standardLegal: number;
  readonly universesBeyond: number;
  readonly unresolved: readonly string[];
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&rsquo;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, '')).trim();
}

let lastRequestAt = 0;

/** Fetch as text, honouring Scryfall's rate limit and backing off on 429. `null` means 404. */
async function politeFetch(url: string): Promise<string | null> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const waitMs = SCRYFALL_DELAY_MS - (Date.now() - lastRequestAt);
    if (waitMs > 0) {
      await delay(waitMs);
    }
    lastRequestAt = Date.now();

    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    if (response.status === 404) {
      return null;
    }
    if (response.ok) {
      return await response.text();
    }
    if (response.status !== 429 && response.status < 500) {
      throw new Error(`GET ${url} -> ${String(response.status)} ${response.statusText}`);
    }
    console.warn(`  ${String(response.status)} from Scryfall, cooling off…`);
    await delay(response.status === 429 ? RATE_LIMIT_COOLDOWN_MS : attempt * 1000);
  }
  throw new Error(`GET ${url} -> gave up after ${String(MAX_ATTEMPTS)} attempts`);
}

/**
 * Fetch `url` unless `cachePath` already holds the answer. A 404 is cached too,
 * as an empty file, so a card that genuinely does not exist is asked for once.
 */
async function cachedFetch(cachePath: string, url: string): Promise<string | null> {
  const cached = await readFile(cachePath, 'utf8').catch(() => null);
  if (cached !== null) {
    return cached.length === 0 ? null : cached;
  }

  const body = await politeFetch(url);
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(cachePath, body ?? '');
  return body;
}

async function cachedJson<T>(cachePath: string, url: string): Promise<T | null> {
  const body = await cachedFetch(cachePath, url);
  return body === null ? null : (JSON.parse(body) as T);
}

/**
 * The newest Arena printing in a search result, ignoring promos — that is the
 * one a player actually owns in their collection.
 */
function newestArenaPrinting(printings: readonly ScryfallCard[]): ScryfallCard | null {
  const arena = printings
    .filter((card) => card.games.includes('arena') && !card.promo)
    .toSorted((a, b) => b.released_at.localeCompare(a.released_at));
  return arena[0] ?? null;
}

/**
 * Resolve a card name to the printing the Arena client would show.
 *
 * Memoised per run: the 15 decks share a lot of names (every basic land, for a
 * start), and without this each repeat re-reads and re-parses the cache file.
 */
const resolved = new Map<string, Promise<ScryfallCard | null>>();

function resolveCard(name: string): Promise<ScryfallCard | null> {
  const slug = slugify(name);
  const pending = resolved.get(slug) ?? fetchPrinting(name, slug);
  resolved.set(slug, pending);
  return pending;
}

async function fetchPrinting(name: string, slug: string): Promise<ScryfallCard | null> {
  const named = await cachedJson<ScryfallCard>(
    join(CACHE_ROOT, 'scryfall', 'named', `${slug}.json`),
    `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}`,
  );
  if (named === null) {
    return null;
  }
  if (named.games.includes('arena')) {
    return named;
  }

  const query = `!"${name}" game:arena`;
  const printings = await cachedJson<ScryfallList>(
    join(CACHE_ROOT, 'scryfall', 'search', `${slug}.json`),
    `https://api.scryfall.com/cards/search?q=${encodeURIComponent(query)}&unique=prints`,
  );
  return printings === null ? null : newestArenaPrinting(printings.data);
}

/** Pull the 15 decks out of the article: one `<textarea>` decklist per `<h2>`. */
function parseDecks(html: string): ScrapedDeck[] {
  const headings = [...html.matchAll(/<h2 class="wp-block-heading">(.*?)<\/h2>/gs)]
    .map((match) => ({ index: match.index, title: stripTags(match[1] ?? '') }))
    .filter((heading) => /^#\d+\./.test(heading.title));

  return headings.map((heading, position) => {
    const nextIndex = headings[position + 1]?.index ?? html.length;
    const section = html.slice(heading.index, nextIndex);
    const name = heading.title.replace(/^#\d+\.\s*/, '');
    const slug = slugify(name);

    const list = /<textarea[^>]*>(.*?)<\/textarea>/s.exec(section)?.[1];
    if (list === undefined) {
      throw new Error(`No decklist textarea for "${name}" — the page layout changed`);
    }

    const entries = [...decodeEntities(list).matchAll(/^\s*(\d+)\s+(\S.*?)\s*$/gm)].map(
      (match) => ({
        count: Number(match[1]),
        name: match[2] ?? '',
      }),
    );

    return { name, slug, strategy: strategyFor(slug, section, name), entries };
  });
}

function strategyFor(slug: string, section: string, name: string): string {
  const curated = STRATEGIES.get(slug);
  if (curated !== undefined) {
    return curated;
  }
  // Loud, because the scraped sentence is about upgrading the deck rather than
  // playing it: a new or renamed deck needs a curated entry in STRATEGIES.
  console.warn(`  no curated strategy for "${slug}" — falling back to the article's prose`);
  return fallbackStrategy(section, name);
}

/** First sentence of the deck's "Strengths and Weaknesses" prose. */
function fallbackStrategy(section: string, name: string): string {
  const after = section.split(/<h3[^>]*>(?:(?!<\/h3>).)*Strengths and Weaknesses.*?<\/h3>/s)[1];
  const paragraph = after === undefined ? undefined : /<p[^>]*>(.*?)<\/p>/s.exec(after)?.[1];
  if (paragraph === undefined) {
    throw new Error(`No strategy sentence found for "${name}"`);
  }
  return stripTags(paragraph).split(/(?<=[.!?])\s/)[0] ?? '';
}

function deckColors(entries: readonly ResolvedEntry[]): string[] {
  const identity = new Set(entries.flatMap((entry) => entry.card?.color_identity ?? []));
  return COLOR_ORDER.filter((color) => identity.has(color));
}

function toReport(deck: ScrapedDeck, entries: readonly ResolvedEntry[]): DeckReport {
  /** Copies — not distinct names — whose printing satisfies `matches`. */
  const copies = (matches: (card: ScryfallCard | null) => boolean): number =>
    entries.reduce((total, entry) => total + (matches(entry.card) ? entry.count : 0), 0);

  return {
    deck,
    colors: deckColors(entries),
    total: copies(() => true),
    resolved: copies((card) => card !== null),
    standardLegal: copies((card) => card?.legalities['standard'] === 'legal'),
    universesBeyond: copies((card) => card !== null && UNIVERSES_BEYOND_SETS.has(card.set)),
    unresolved: entries.filter((entry) => entry.card === null).map((entry) => entry.name),
  };
}

function renderReadme(reports: readonly DeckReport[], fetchedAt: string): string {
  const rows = reports.map((report) => {
    const tier =
      report.standardLegal === report.total && report.universesBeyond === 0
        ? 'standard'
        : 'all-starters';
    return [
      report.deck.name,
      report.colors.join('') || 'C',
      `${String(report.resolved)}/${String(report.total)}`,
      String(report.standardLegal),
      String(report.universesBeyond),
      tier,
    ].join(' | ');
  });

  const unresolved = reports
    .filter((report) => report.unresolved.length > 0)
    .map((report) => `- **${report.deck.name}**: ${report.unresolved.join(', ')}`);

  return [
    '# MTG Arena starter decks',
    '',
    `Generated by \`scripts/scrape-starters.ts\` on ${fetchedAt}.`,
    `Decklists from <${SOURCE_URL}>; printings and legality from Scryfall.`,
    '',
    '"Benchmark tier" is `standard` when all 60 cards are Standard-legal and none come from a',
    'Universes Beyond set (FIN, SPM, TLA, TMT); those decks form the Standard benchmark. The rest',
    'are only usable in the wider `all-starters` benchmark.',
    '',
    '| Deck | Colors | Resolved | Standard-legal | Universes Beyond | Benchmark tier |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row} |`),
    '',
    '## Unresolved card names',
    '',
    ...(unresolved.length > 0 ? unresolved : ['None — every card name resolved on Scryfall.']),
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const fetchedAt = new Date().toISOString();

  const html = await cachedFetch(
    join(CACHE_ROOT, 'draftsim', 'mtg-arena-starter-decks.html'),
    SOURCE_URL,
  );
  if (html === null) {
    throw new Error(`${SOURCE_URL} is gone (404)`);
  }

  const decks = parseDecks(html);
  if (decks.length !== 15) {
    throw new Error(`Expected 15 starter decks, parsed ${String(decks.length)}`);
  }

  await mkdir(OUT_DIR, { recursive: true });
  const reports: DeckReport[] = [];

  for (const deck of decks) {
    const entries: ResolvedEntry[] = [];
    for (const entry of deck.entries) {
      entries.push({ ...entry, card: await resolveCard(entry.name) });
    }

    const report = toReport(deck, entries);
    reports.push(report);

    const payload = {
      name: deck.name,
      strategy: deck.strategy,
      colors: report.colors,
      source: SOURCE_URL,
      fetchedAt,
      cards: entries.map((entry) => {
        const printing =
          entry.card === null
            ? '??'
            : `${entry.card.set.toUpperCase()}:${entry.card.collector_number}`;
        return `${String(entry.count)} [${printing}] ${entry.name}`;
      }),
    };

    await writeFile(join(OUT_DIR, `${deck.slug}.json`), `${JSON.stringify(payload, null, 2)}\n`);
    console.log(
      `${deck.slug}: ${String(report.resolved)}/${String(report.total)} resolved, ` +
        `${String(report.standardLegal)} Standard-legal, ${String(report.universesBeyond)} UB`,
    );
  }

  await writeFile(join(OUT_DIR, 'README.md'), renderReadme(reports, fetchedAt));
  console.log(`\nWrote ${String(reports.length)} decks to ${OUT_DIR}`);
}

await main();
