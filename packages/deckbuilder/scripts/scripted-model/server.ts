/**
 * A stand-in for an LLM: an OpenAI-compatible chat-completions endpoint that
 * answers a deck request by a fixed script, so `e2e.sh` can drive the deck
 * builder end to end with no API key. `provider.ts` registers it with pi.
 *
 * The script walks the deck-building skill's method, reading each tool result
 * the way a model would: read the skill, search the owned red cards by curve,
 * add the supported ones cheapest first, take the land count from deck_stats,
 * add the lands deck_suggest_lands proposes, validate, export. It decides each
 * step from the tools its previous message called, so it follows whatever the
 * pool and the collection hold rather than a list of names.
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
  readonly owned: number;
}

/**
 * Mana value of a cost made of generic and red symbols with at least one red;
 * null for any other cost, colourless ones included.
 */
function redManaValue(cost: string): number | null {
  const symbols = cost.match(/\{[^}]+\}/g);
  if (symbols === null || symbols.join('') !== cost || !symbols.includes('{R}')) return null;
  let total = 0;
  for (const symbol of symbols) {
    const inner = symbol.slice(1, -1);
    if (inner === 'R') total += 1;
    else if (/^\d+$/.test(inner)) total += Number(inner);
    else return null;
  }
  return total;
}

/**
 * Owned, engine-supported mono-red spells from search_cards rows
 * (`name | cost | type | owned | sim | text`), cheapest first, then most owned.
 */
function candidates(results: readonly string[]): Candidate[] {
  const byName = new Map<string, Candidate>();
  for (const result of results) {
    for (const row of result.split('\n').slice(2)) {
      const [name, cost, type, owned, sim] = row.split(' | ');
      if (name === undefined || cost === undefined || owned === undefined) continue;
      const manaValue = redManaValue(cost);
      const copies = Number(owned);
      if (sim !== 'supported' || manaValue === null || !(copies > 0)) continue;
      if (type?.includes('Land') === true) continue;
      byName.set(name, { name, manaValue, owned: Math.min(copies, MAX_COPIES) });
    }
  }
  return [...byName.values()].sort((a, b) => a.manaValue - b.manaValue || b.owned - a.owned);
}

/** deck_add calls taking `wanted` more copies from the candidates, after `taken` by name. */
function adds(pool: readonly Candidate[], taken: ReadonlyMap<string, number>, wanted: number) {
  const calls: Call[] = [];
  let left = wanted;
  for (const card of pool) {
    if (left <= 0) break;
    const count = Math.min(card.owned - (taken.get(card.name) ?? 0), left);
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

function last(run: Run, tool: string): string {
  return run.results.get(tool)?.at(-1) ?? '';
}

/** What the system prompt is missing for the run to count, or null. */
function missingFromPrompt(system: string): string | null {
  if (!system.includes('<mtg_deckbuilder>')) return 'the deck builder prompt section';
  if (!/deck-building[\s\S]*SKILL\.md/.test(system)) return 'the deck-building skill';
  return null;
}

function skillPath(system: string): string {
  const match = /[^\s<>"]*deck-building\/SKILL\.md/.exec(system);
  return match?.[0] ?? 'deck-building/SKILL.md';
}

/** One step of the method, from the last tool the last message called. */
function buildDeck(system: string, run: Run): Step {
  switch (run.lastCall) {
    case 'none':
      return { calls: [['read', { path: skillPath(system) }]] };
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
      const calls = adds(
        candidates(run.results.get('search_cards') ?? []),
        new Map(),
        FIRST_PASS_SPELLS,
      );
      return calls.length === 0
        ? { text: 'I found no owned, engine-supported mono-red cards to build from.' }
        : { calls };
    }
    case 'deck_add': {
      // After the spells, count; after the lands, check everything.
      return run.results.has('deck_suggest_lands')
        ? {
            calls: [
              ['deck_stats', {}],
              ['deck_validate', {}],
            ],
          }
        : { calls: [['deck_stats', {}]] };
    }
    case 'deck_validate': {
      const report = last(run, 'deck_validate');
      return report.startsWith('Legal for Standard')
        ? { calls: [['deck_export', { format: 'arena' }]] }
        : { text: `The deck is not legal yet:\n${report}` };
    }
    case 'deck_stats': {
      const stats = last(run, 'deck_stats');
      const lands = Number(/(\d+) suggested for sixty/.exec(stats)?.[1]);
      const spells = Number(/: (\d+) spells/.exec(stats)?.[1]);
      if (!(lands > 0) || Number.isNaN(spells)) return { text: `deck_stats said:\n${stats}` };
      const more = adds(
        candidates(run.results.get('search_cards') ?? []),
        run.added,
        DECK_SIZE - lands - spells,
      );
      return { calls: [...more, ['deck_suggest_lands', { lands }]] };
    }
    case 'deck_suggest_lands': {
      const basics = [...last(run, 'deck_suggest_lands').matchAll(/^ {2}(\d+) (\w+) \(/gm)];
      return {
        calls: basics.map(([, count, name]): Call => ['deck_add', { name, count: Number(count) }]),
      };
    }
    case 'deck_export':
      return {
        text: `A 60-card mono-red aggro deck from your collection, no wildcards needed.\n\n${last(run, 'deck_export')}`,
      };
    default:
      return { text: `(scripted model has no step after ${run.lastCall})` };
  }
}

function script(messages: readonly Message[]): Step {
  const system = messages
    .filter((message) => message.role === 'system' || message.role === 'developer')
    .map((message) => text(message.content))
    .join('\n');
  const asked = text(messages.findLast((message) => message.role === 'user')?.content);
  if (!/deck/i.test(asked)) return { text: `(scripted model has no script for: ${asked})` };
  const missing = missingFromPrompt(system);
  if (missing !== null) return { text: `The system prompt has no ${missing}; stopping.` };
  return buildDeck(system, readRun(messages));
}

function chunk(delta: object, finish: string | null = null): string {
  const choices = [{ index: 0, delta, finish_reason: finish }];
  return `data: ${JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', created: 0, model: 'scripted', choices })}\n\n`;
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
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  res.write(
    `data: ${JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', created: 0, model: 'scripted', choices: [], usage })}\n\n`,
  );
  res.end('data: [DONE]\n\n');
}

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (data: Buffer) => (body += data.toString()));
  req.on('end', () => {
    const request = JSON.parse(body === '' ? '{}' : body) as { messages?: Message[] };
    const step = script(request.messages ?? []);
    // An empty call list would read as a fresh run and start the method over.
    const sent =
      'calls' in step && step.calls.length === 0 ? { text: 'Nothing left to do.' } : step;
    console.error(
      'calls' in sent
        ? sent.calls.map(([name]) => name).join(', ')
        : `text: ${sent.text.slice(0, 80)}`,
    );
    reply(res, sent);
  });
});
server.listen(Number(process.argv[2] ?? 0), '127.0.0.1', () => {
  console.log(`listening ${String((server.address() as AddressInfo).port)}`);
});
