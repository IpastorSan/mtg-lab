/**
 * A stand-in for an LLM: an OpenAI-compatible chat-completions endpoint that
 * answers a deck request by a fixed script, so `e2e.sh` can drive the deck
 * builder end to end with no API key. `provider.ts` registers it with pi.
 *
 * The script walks the deck-building skill's method, reading each tool result
 * the way a model would: read the skill, search the owned red cards by curve,
 * add the supported ones cheapest first, take the land count from deck_stats,
 * add the lands deck_suggest_lands proposes, validate, simulate (the games and
 * starters the request names), export under a name. It decides each step from
 * the tools its previous message called, so it follows whatever the pool and
 * the collection hold rather than a list of names.
 *
 * Later turns of an interactive session have scripts of their own, picked by
 * the request's words, so the whole loop can be driven in the TUI with no key:
 * "add 4 Lightning Strike" calls deck_add; "compile the missing cards" calls
 * compile_missing_cards; "simulate 10 games against 3 starters" calls
 * simulate_deck; "adjust the deck and re-simulate" swaps the deck's most
 * expensive spell for cheap supported creatures — owned first, wildcards
 * after — and runs the last simulation again, then compares the two.
 *
 * It answers only if the system prompt carries the extension's prompt section
 * and lists the deck-building skill; otherwise it says what is missing, the run
 * exports nothing and the e2e fails — which is how the e2e proves both reach
 * the model.
 *
 *   node server.ts [port]   # 0 or nothing: any free port; prints "listening <port>"
 */
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface ToolCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}

interface Message {
  readonly role: string;
  readonly content?: string | readonly { readonly text?: string }[] | null;
  readonly tool_calls?: readonly ToolCall[];
  readonly tool_call_id?: string;
}

type Call = readonly [name: string, args: Record<string, unknown>];
type Step = { readonly calls: readonly Call[] } | { readonly text: string };

/** What a simulation is asked for when the request does not say. */
const SIMULATION = { games: 10, starters: 3 };
/** The name the scripted deck is exported under. */
const DECK_NAME = 'Mono-Red Aggro';

/** Deck size, and the cards a first pass adds before deck_stats names the land count. */
const DECK_SIZE = 60;
const FIRST_PASS_SPELLS = 36;
const MAX_COPIES = 4;
/** The mana values the curve is searched at, one query each. */
const CURVE = [1, 2, 3, 4];

function text(content: Message['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? []).map((part) => part.text ?? '').join('');
}

interface Candidate {
  readonly name: string;
  readonly manaValue: number;
  /** Copies the deck may hold: those owned, or four when wildcards may be spent. */
  readonly copies: number;
  readonly wildcard: boolean;
}

/** The mana value of a cost: generic symbols count their number, X nothing, the rest one. */
function manaValue(cost: string): number {
  return (cost.match(/\{[^}]+\}/g) ?? []).reduce((total, symbol) => {
    const inner = symbol.slice(1, -1);
    return total + (/^\d+$/.test(inner) ? Number(inner) : inner === 'X' ? 0 : 1);
  }, 0);
}

/**
 * Mana value of a cost made of generic and red symbols with at least one red;
 * null for any other cost, colourless ones included.
 */
function redManaValue(cost: string): number | null {
  const symbols = cost.match(/\{[^}]+\}/g);
  if (symbols === null || symbols.join('') !== cost || !symbols.includes('{R}')) return null;
  return symbols.every((symbol) => symbol === '{R}' || /^\{\d+\}$/.test(symbol))
    ? manaValue(cost)
    : null;
}

/**
 * Owned, engine-supported mono-red spells from search_cards rows, cheapest
 * first, then most owned; with `wildcards`, up to four of each, unowned ones
 * after every owned one. The columns are read off the header line
 * (`name | cost | type | owned | sim | text`, with `fit` in front when the
 * search was re-ranked), so a column added before `name` does not shift them.
 */
function candidates(results: readonly string[], wildcards = false): Candidate[] {
  const byName = new Map<string, Candidate>();
  for (const result of results) {
    const lines = result.split('\n');
    const headerAt = lines.findIndex((line) => line.split(' | ').includes('name'));
    if (headerAt < 0) continue;
    const column = new Map(lines[headerAt]?.split(' | ').map((label, index) => [label, index]));
    const cell = (cells: readonly string[], label: string): string | undefined => {
      const index = column.get(label);
      return index === undefined ? undefined : cells[index];
    };
    for (const row of lines.slice(headerAt + 1)) {
      const cells = row.split(' | ');
      const name = cell(cells, 'name');
      const cost = cell(cells, 'cost');
      const owned = cell(cells, 'owned');
      if (name === undefined || cost === undefined || owned === undefined) continue;
      const value = redManaValue(cost);
      const wildcard = wildcards && owned.startsWith('0 (');
      const copies = wildcards ? MAX_COPIES : Math.min(Number(owned), MAX_COPIES);
      if (cell(cells, 'sim') !== 'supported' || value === null || !(copies > 0)) continue;
      if (cell(cells, 'type')?.includes('Land') === true) continue;
      byName.set(name, { name, manaValue: value, copies, wildcard });
    }
  }
  return [...byName.values()].sort(
    (a, b) =>
      Number(a.wildcard) - Number(b.wildcard) || a.manaValue - b.manaValue || b.copies - a.copies,
  );
}

/** deck_add calls taking `wanted` more copies from the candidates, after `taken` by name. */
function adds(pool: readonly Candidate[], taken: ReadonlyMap<string, number>, wanted: number) {
  const calls: Call[] = [];
  let left = wanted;
  for (const card of pool) {
    if (left <= 0) break;
    const count = Math.min(card.copies - (taken.get(card.name) ?? 0), left);
    if (count <= 0) continue;
    calls.push(['deck_add', { name: card.name, count }]);
    left -= count;
  }
  return calls;
}

/** The conversation since the user's request, as the script reads it. */
interface Run {
  /** The last tool the model's last message called, or `none`. */
  readonly lastCall: string;
  /** Every tool result so far, by tool name, oldest first. */
  readonly results: ReadonlyMap<string, readonly string[]>;
  /** Copies added so far, by card name. */
  readonly added: ReadonlyMap<string, number>;
}

function readRun(messages: readonly Message[]): Run {
  const lastUser = messages.findLastIndex((message) => message.role === 'user');
  const names = new Map<string, string>();
  const results = new Map<string, string[]>();
  const added = new Map<string, number>();
  let lastCall = 'none';
  for (const message of messages.slice(lastUser + 1)) {
    if (message.role === 'assistant' && message.tool_calls !== undefined) {
      lastCall = message.tool_calls.at(-1)?.function.name ?? 'none';
      for (const call of message.tool_calls) {
        names.set(call.id, call.function.name);
        if (call.function.name !== 'deck_add') continue;
        const args = JSON.parse(call.function.arguments) as { name: string; count?: number };
        added.set(args.name, (added.get(args.name) ?? 0) + (args.count ?? 1));
      }
    }
    if (message.role === 'tool') {
      const name = names.get(message.tool_call_id ?? '') ?? 'unknown';
      results.set(name, [...(results.get(name) ?? []), text(message.content)]);
    }
  }
  return { lastCall, results, added };
}

/** The games and starters a request names: "simulate 4 games against 2 starters". */
function simulationOf(asked: string): { games: number; starters: number } {
  const games = Number(/(\d+) games?/i.exec(asked)?.[1] ?? SIMULATION.games);
  const starters = Number(/(\d+) starters?/i.exec(asked)?.[1] ?? SIMULATION.starters);
  return { games, starters };
}

/** The arguments of the last simulate_deck call anywhere in the conversation. */
function lastSimulationArgs(messages: readonly Message[]): Record<string, unknown> {
  const calls = messages.flatMap((message) => message.tool_calls ?? []);
  const call = calls.findLast((candidate) => candidate.function.name === 'simulate_deck');
  return call === undefined
    ? { ...SIMULATION }
    : (JSON.parse(call.function.arguments) as Record<string, unknown>);
}

/** The "Overall:" lines of every simulate_deck result in the conversation, oldest first. */
function overallLines(messages: readonly Message[]): string[] {
  return messages
    .filter((message) => message.role === 'tool')
    .map((message) => /^Overall: .*$/m.exec(text(message.content))?.[0])
    .filter((line) => line !== undefined);
}

function last(run: Run, tool: string): string {
  return run.results.get(tool)?.at(-1) ?? '';
}

/** Where the system prompt lists the deck-building skill, or null when it does not. */
function skillPath(system: string): string | null {
  return /[^\s<>"]*deck-building\/SKILL\.md/.exec(system)?.[0] ?? null;
}

/** deck_add calls bringing `wanted` more spell copies from the searches into the deck. */
function addMore(run: Run, wanted: number): Call[] {
  return adds(candidates(run.results.get('search_cards') ?? []), run.added, wanted);
}

/** One step of the method, from the last tool the last message called. */
function buildDeck(skill: string, run: Run, asked: string): Step {
  switch (run.lastCall) {
    case 'none':
      return { calls: [['read', { path: skill }]] };
    case 'read':
      if (!last(run, 'read').includes('## 3. Curve targets')) {
        return { text: `I could not read the deck-building skill:\n${last(run, 'read')}` };
      }
      return {
        calls: [
          ...CURVE.map((manaValue): Call => [
            'search_cards',
            {
              query: `aggressive red creature costing ${String(manaValue)}`,
              colors: 'R',
              types: 'Creature',
              maxManaValue: manaValue,
              ownedOnly: true,
              limit: 30,
            },
          ]),
          [
            'search_cards',
            {
              query: 'deal damage to any target',
              colors: 'R',
              types: 'Instant, Sorcery',
              maxManaValue: 3,
              ownedOnly: true,
              limit: 30,
            },
          ],
        ],
      };
    case 'search_cards': {
      const calls = addMore(run, FIRST_PASS_SPELLS);
      return calls.length === 0
        ? { text: 'I found no owned, engine-supported mono-red cards to build from.' }
        : { calls };
    }
    case 'deck_add':
      // After the spells, count; after the lands, check everything.
      return run.results.has('deck_suggest_lands')
        ? {
            calls: [
              ['deck_stats', {}],
              ['deck_validate', {}],
            ],
          }
        : { calls: [['deck_stats', {}]] };
    case 'deck_validate': {
      const report = last(run, 'deck_validate');
      return report.startsWith('Legal for Standard')
        ? { calls: [['simulate_deck', simulationOf(asked)]] }
        : { text: `The deck is not legal yet:\n${report}` };
    }
    case 'simulate_deck':
      return { calls: [['deck_export', { format: 'arena', name: DECK_NAME }]] };
    case 'deck_stats': {
      const stats = last(run, 'deck_stats');
      const lands = Number(/(\d+) suggested for sixty/.exec(stats)?.[1]);
      const spells = Number(/: (\d+) spells/.exec(stats)?.[1]);
      if (!(lands > 0) || Number.isNaN(spells)) return { text: `deck_stats said:\n${stats}` };
      const more = addMore(run, DECK_SIZE - lands - spells);
      return { calls: [...more, ['deck_suggest_lands', { lands }]] };
    }
    case 'deck_suggest_lands': {
      const proposal = last(run, 'deck_suggest_lands');
      const basics = [...proposal.matchAll(/^ {2}(\d+) (\w+) \(/gm)];
      // No calls at all would read as a fresh run and start the method over.
      if (basics.length === 0) return { text: `No basics to add:\n${proposal}` };
      return {
        calls: basics.map(([, count, name]): Call => ['deck_add', { name, count: Number(count) }]),
      };
    }
    case 'deck_export':
      return {
        text:
          'A 60-card mono-red aggro deck from your collection, no wildcards needed.\n\n' +
          `${last(run, 'simulate_deck')}\n\n${last(run, 'deck_export')}`,
      };
    default:
      return { text: `(scripted model has no step after ${run.lastCall})` };
  }
}

/** A deck_show line `  4 Name {1}{R}`: the name, the copies and the mana value. */
interface ShownCard {
  readonly name: string;
  readonly count: number;
  readonly manaValue: number;
  readonly land: boolean;
}

/** The cards of a deck_show answer, with the group each is listed under. */
function shownCards(shown: string): ShownCard[] {
  const cards: ShownCard[] = [];
  let group = '';
  for (const line of shown.split('\n')) {
    const heading = /^(\w+) \(\d+\)$/.exec(line);
    if (heading !== null) {
      group = heading[1] ?? '';
      continue;
    }
    const card = /^ {2}(\d+) (.+?)(?: ((?:\{[^}]+\})+))?$/.exec(line);
    if (card === null || group === '') continue;
    cards.push({
      name: card[2] ?? '',
      count: Number(card[1]),
      manaValue: manaValue(card[3] ?? ''),
      land: group === 'Land',
    });
  }
  return cards;
}

/** "Adjust the deck and re-simulate": the priciest spell out, cheap creatures in. */
function adjustDeck(run: Run, messages: readonly Message[]): Step {
  switch (run.lastCall) {
    case 'none':
      return { calls: [['deck_show', {}]] };
    case 'deck_show':
      return {
        calls: [
          [
            'search_cards',
            {
              query: 'cheap aggressive red creature',
              colors: 'R',
              types: 'Creature',
              maxManaValue: 2,
              limit: 30,
              rerank: false,
            },
          ],
        ],
      };
    case 'search_cards': {
      // Out goes as much of the priciest spell as owned cheap creatures can
      // replace, copy for copy, so the deck stays the size it was.
      const shown = shownCards(last(run, 'deck_show'));
      const priciest = shown
        .filter((card) => !card.land)
        .sort((a, b) => b.manaValue - a.manaValue)[0];
      if (priciest === undefined) return { text: 'There is no spell in the deck to swap out.' };
      const taken = new Map(shown.map((card) => [card.name, card.count] as const));
      const pool = candidates(run.results.get('search_cards') ?? [], true).filter(
        (card) => card.name !== priciest.name,
      );
      const calls = adds(pool, taken, priciest.count);
      const swapped = calls.reduce((total, [, args]) => total + Number(args['count']), 0);
      if (swapped === 0) return { text: 'Every cheap supported creature is in the deck already.' };
      return {
        calls: [
          ['deck_remove', { name: priciest.name, count: swapped }],
          ...calls,
          ['simulate_deck', lastSimulationArgs(messages)],
        ],
      };
    }
    case 'simulate_deck': {
      const [before, after] = overallLines(messages).slice(-2);
      return {
        text: [
          last(run, 'deck_remove'),
          ...(run.results.get('deck_add') ?? []),
          `Before: ${before ?? '(no earlier simulation)'}`,
          `After:  ${after ?? ''}`,
          '',
          last(run, 'simulate_deck'),
        ].join('\n'),
      };
    }
    default:
      return { text: `(scripted model has no adjust step after ${run.lastCall})` };
  }
}

/** A one-tool turn: call it, then hand its answer back as the reply. */
function oneTool(run: Run, tool: string, args: Record<string, unknown>): Step {
  return run.lastCall === tool ? { text: last(run, tool) } : { calls: [[tool, args]] };
}

function script(messages: readonly Message[]): Step {
  const system = messages
    .filter((message) => message.role === 'system' || message.role === 'developer')
    .map((message) => text(message.content))
    .join('\n');
  const asked = text(messages.findLast((message) => message.role === 'user')?.content);
  const skill = skillPath(system);
  if (!system.includes('<mtg_deckbuilder>') || skill === null) {
    return { text: 'The system prompt lacks the deck builder section or skill; stopping.' };
  }
  const run = readRun(messages);
  if (/\bbuild\b.*\bdeck\b/i.test(asked)) return buildDeck(skill, run, asked);
  const add = /^add (\d+) (.+?)\s*$/i.exec(asked);
  if (add !== null) return oneTool(run, 'deck_add', { name: add[2], count: Number(add[1]) });
  if (/\bcompile\b/i.test(asked)) return oneTool(run, 'compile_missing_cards', {});
  if (/\b(adjust|tune|swap)\b/i.test(asked)) return adjustDeck(run, messages);
  if (/\bsimulate\b/i.test(asked)) return oneTool(run, 'simulate_deck', simulationOf(asked));
  return { text: `(scripted model has no script for: ${asked})` };
}

/** One server-sent chat-completion chunk. */
function event(choices: readonly object[], extra: object = {}): string {
  const head = { id: 'scripted', object: 'chat.completion.chunk', created: 0, model: 'scripted' };
  return `data: ${JSON.stringify({ ...head, choices, ...extra })}\n\n`;
}

function chunk(delta: object, finish: string | null = null): string {
  return event([{ index: 0, delta, finish_reason: finish }]);
}

function reply(res: ServerResponse, step: Step): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if ('calls' in step) {
    const tool_calls = step.calls.map(([name, args], index) => ({
      index,
      id: `call_${String(Date.now())}_${String(index)}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    }));
    res.write(chunk({ role: 'assistant', tool_calls }));
    res.write(chunk({}, 'tool_calls'));
  } else {
    res.write(chunk({ role: 'assistant', content: step.text }));
    res.write(chunk({}, 'stop'));
  }
  res.write(event([], { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  res.end('data: [DONE]\n\n');
}

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (data: Buffer) => (body += data.toString()));
  req.on('end', () => {
    const request = JSON.parse(body === '' ? '{}' : body) as { messages?: Message[] };
    const step = script(request.messages ?? []);
    console.error(
      'calls' in step
        ? step.calls.map(([name]) => name).join(', ')
        : `text: ${step.text.slice(0, 80)}`,
    );
    reply(res, step);
  });
});
server.listen(Number(process.argv[2] ?? 0), '127.0.0.1', () => {
  console.log(`listening ${String((server.address() as AddressInfo).port)}`);
});
