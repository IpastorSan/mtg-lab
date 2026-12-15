/**
 * The deck builder as a pi extension: `search_cards`, `get_card`, `deck_add`,
 * `deck_remove`, `deck_show`, `deck_stats`, `deck_validate`,
 * `deck_suggest_lands`, `deck_export`, `simulate_deck` and
 * `compile_missing_cards`, plus `/deck new|load|show|save`.
 *
 * Only wiring lives here. The tools are the plain functions in `src/tools/`,
 * tested against the fixture pool; this file holds the session's deck, opens
 * the pool once a session (read-only, on first use), persists the deck as a
 * `deck` custom entry after every change and restores the last one on
 * `session_start`, so a reloaded or resumed session carries on where it was.
 * The last simulation is kept the same way, as a `simulation` entry.
 *
 * It also brings the `deck-building` skill in `skills/` (the method, loaded
 * as `/skill:deck-building` or when the model reads it) and adds the tool
 * order and the card rules of `prompt.ts` to the system prompt of every run.
 *
 * Loaded by the repo's `.pi/extensions/deckbuilder.ts`, or `pi -e` on this
 * file. It imports the sibling packages through their builds, so
 * `pnpm --filter '@mtg-lab/deckbuilder...' run build` has to have run once.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { Text } from '@earendil-works/pi-tui';
import type { PilotName } from '@mtg-lab/arena';
import { Type } from 'typebox';

import { createDeck, type Deck } from '../src/deck.js';
import { BUILT_DIR, listDeckSlugs, loadDeck, rootOf, saveDeck } from '../src/store.js';
import {
  arenaSimulator,
  BUNDLES_DIR,
  cardsCliExporter,
  compileMissingCards,
  DECK_ENTRY,
  deckAdd,
  deckExport,
  deckRemove,
  deckShow,
  deckStatsTool,
  deckSuggestLands,
  deckValidate,
  EXPORT_FORMATS,
  formatDeck,
  getCardTool,
  guarded,
  latestDeck,
  latestSimulation,
  openToolContext,
  poolDbPath,
  renamed,
  searchCardsTool,
  SIMULATION_ENTRY,
  SIMULATIONS_DIR,
  simulateDeck,
  type Simulation,
  type DeckView,
  type ExportFormat,
  type Paint,
  type ToolContext,
  type ToolOutput,
} from '../src/tools/index.js';
import { DECKBUILDER_PROMPT, PROMPT_SECTION } from './prompt.js';

/** The extension's own skills, `deck-building` among them. */
const SKILLS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'skills');

/** The custom message `/deck` answers with; its details are a `DeckView` when it shows one. */
const DECK_MESSAGE = 'deck-view';

const SUBCOMMANDS = ['new', 'load', 'show', 'save'] as const;

function toResult<D>(output: ToolOutput<D>) {
  return {
    content: [{ type: 'text' as const, text: output.text }],
    details: output.details,
    isError: output.isError,
  };
}

function themed(theme: Theme): Paint {
  return {
    title: (text) => theme.bold(theme.fg('accent', text)),
    heading: (text) => theme.fg('accent', text),
    dim: (text) => theme.fg('dim', text),
    bar: (text) => theme.fg('success', text),
  };
}

export default function deckbuilder(pi: ExtensionAPI): void {
  let deck: Deck | null = null;
  let simulation: Simulation | null = null;
  let tools: ToolContext | null = null;
  const toolNames: string[] = [];
  const registerTool: ExtensionAPI['registerTool'] = (tool) => {
    toolNames.push(tool.name);
    pi.registerTool(tool);
  };

  const open = (cwd: string): ToolContext => (tools ??= openToolContext(cwd));
  const commit = (next: Deck | null): void => {
    // A refused edit hands back the deck it was given, and there is nothing to record.
    if (next === null || next === deck) return;
    deck = next;
    pi.appendEntry(DECK_ENTRY, next);
  };

  // A resumed or reloaded session, or a jump elsewhere in its tree, takes the
  // deck as it stood at that point of the branch.
  const restore = (_event: unknown, ctx: ExtensionContext): void => {
    const branch = ctx.sessionManager.getBranch();
    deck = latestDeck(branch);
    simulation = latestSimulation(branch);
  };
  pi.on('session_start', restore);
  pi.on('session_tree', restore);

  // pi replays a resumed session's tool loadout from its transcript. A run
  // without this extension — `pi --continue` in a project not yet trusted —
  // records these tools as removed, and they then stay inactive in every
  // later run that registers them again ("Tool deck_show not found"). Turning
  // them back on at start is what registering them meant.
  pi.on('session_start', () => {
    const active = pi.getActiveTools();
    const missing = toolNames.filter((name) => !active.includes(name));
    if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
  });
  /** A tool body run against the session's pool, every throw answered as text. */
  const run = async <D>(
    cwd: string,
    body: (tools: ToolContext) => ToolOutput<D> | Promise<ToolOutput<D>>,
  ) => toResult(await guarded(() => body(open(cwd))));

  pi.on('resources_discover', () => ({ skillPaths: [SKILLS_DIR] }));
  pi.on('before_agent_start', (event) => {
    event.systemPromptOptions.sections[PROMPT_SECTION] = DECKBUILDER_PROMPT;
  });

  pi.on('session_shutdown', () => {
    tools?.db.close();
    tools = null;
  });

  registerTool({
    name: 'search_cards',
    label: 'Search cards',
    description:
      'Search the Standard card pool by meaning and words, with optional filters. Returns one row per card: ' +
      'name | cost | type | owned copies (or the wildcard rarity if unowned) | engine support | text.',
    promptSnippet: 'Search the MTG Arena Standard pool for cards (hybrid text + semantic search)',
    promptGuidelines: [
      'Use search_cards to find candidates before deck_add; use get_card for a card’s full text.',
    ],
    parameters: Type.Object({
      query: Type.String({
        description: 'What to look for, in words: "cheap red creatures", "destroy target creature"',
      }),
      colors: Type.Optional(
        Type.String({
          description: 'Deck colours, letters WUBRG or words: "R", "RG", "white blue"',
        }),
      ),
      maxManaValue: Type.Optional(Type.Number({ description: 'Highest mana value to include' })),
      types: Type.Optional(
        Type.String({ description: 'Card types, any may match: "Creature", "Instant, Sorcery"' }),
      ),
      ownedOnly: Type.Optional(Type.Boolean({ description: 'Only cards in the collection' })),
      limit: Type.Optional(Type.Number({ description: 'How many rows, default 10, at most 30' })),
      useDeckContext: Type.Optional(
        Type.Boolean({
          description: 'Read the open deck (colours, curve, roles) into the search; default true',
        }),
      ),
      rerank: Type.Optional(
        Type.Boolean({
          description: 'Order the hits by how well each fits the query (fit column); default true',
        }),
      ),
    }),
    execute(_id, params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => searchCardsTool(tools, params, deck));
    },
  });

  registerTool({
    name: 'get_card',
    label: 'Get card',
    description:
      'One card in full: every face’s cost, type and oracle text, power/toughness, copies owned, ' +
      'Standard legality and whether the engine can simulate it.',
    promptSnippet: 'Read one card’s full oracle text, ownership and legality',
    parameters: Type.Object({ name: Type.String({ description: 'Card name; a prefix is fine' }) }),
    execute(_id, params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => getCardTool(tools, params, deck));
    },
  });

  const count = Type.Optional(Type.Number({ description: 'Copies, default 1' }));
  const cardName = Type.String({ description: 'Card name; a prefix is fine' });

  const editTools = [
    {
      name: 'deck_add',
      label: 'Add to deck',
      description: 'Add copies of a card to the main deck of the deck being built.',
      promptSnippet: 'Add copies of a card to the deck being built',
      edit: deckAdd,
    },
    {
      name: 'deck_remove',
      label: 'Remove from deck',
      description: 'Take copies of a card out of the main deck; more than it has removes the card.',
      promptSnippet: 'Remove copies of a card from the deck being built',
      edit: deckRemove,
    },
  ];
  for (const { edit, ...tool } of editTools) {
    registerTool({
      ...tool,
      parameters: Type.Object({ name: cardName, count }),
      // The deck is shared state: two edits in one message run one after the other.
      executionMode: 'sequential',
      execute(_id, params, _signal, _onUpdate, ctx) {
        return run(ctx.cwd, (tools) => {
          const done = edit(tools, deck, params);
          commit(done.deck);
          return done.output;
        });
      },
    });
  }

  registerTool({
    name: 'deck_stats',
    label: 'Deck stats',
    description:
      'Numbers for tuning the deck being built: mana curve and average mana value, coloured pips ' +
      'against the lands that make each colour, card types, role counts (removal, threats, …) from ' +
      'the pool’s tags, and the land count the curve suggests.',
    promptSnippet: 'Curve, pips vs sources, types, roles and a land-count suggestion for the deck',
    promptGuidelines: [
      'Use deck_stats after a round of deck_add to check the curve, the colours and the land count.',
    ],
    parameters: Type.Object({}),
    execute(_id, _params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => deckStatsTool(tools, deck));
    },
  });
  registerTool({
    name: 'deck_validate',
    label: 'Validate deck',
    description:
      'Whether the deck being built is Standard-legal (sixty cards, at most four copies, legal and ' +
      'not Universes Beyond) and which of its cards the engine cannot simulate yet.',
    promptSnippet:
      'Check the deck is Standard-legal and see which cards the engine cannot play yet',
    promptGuidelines: ['Use deck_validate before deck_export, and fix every error it names.'],
    parameters: Type.Object({}),
    execute(_id, _params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => deckValidate(tools, deck));
    },
  });
  registerTool({
    name: 'deck_suggest_lands',
    label: 'Suggest lands',
    description:
      'A basic-land split for the deck being built, in proportion to its coloured pips, keeping ' +
      'its non-basic lands. Proposes only: make the change with deck_add and deck_remove.',
    promptSnippet: 'Propose how many of each basic land the deck should play',
    parameters: Type.Object({
      lands: Type.Optional(
        Type.Number({ description: 'Total lands to split for; default the suggested count' }),
      ),
    }),
    execute(_id, params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => deckSuggestLands(tools, deck, params));
    },
  });
  registerTool({
    name: 'deck_export',
    label: 'Export deck',
    description:
      'Write the deck being built to data/decks/built/<slug>: "arena" writes the Arena import ' +
      'text (.txt), "json" saves the deck file (.json). Either way the Arena text comes back to ' +
      'show the user. Give a name to rename the deck first; the file is named after it.',
    promptSnippet: 'Write the deck out and get its MTG Arena import text',
    parameters: Type.Object({
      format: Type.Unsafe<ExportFormat>({
        type: 'string',
        enum: [...EXPORT_FORMATS],
        description: '"arena" for the import text, "json" for the deck file',
      }),
      name: Type.Optional(
        Type.String({
          description: 'The deck’s name, e.g. "Mono-Red Aggro"; renames an untitled deck',
        }),
      ),
    }),
    executionMode: 'sequential',
    execute(_id, params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => {
        const done = deckExport(tools, deck, params);
        commit(done.deck);
        return done.output;
      });
    },
  });
  registerTool({
    name: 'deck_show',
    label: 'Show deck',
    description: 'The deck being built: main deck grouped by card type, land count and mana curve.',
    promptSnippet: 'Show the deck being built, grouped by type with its curve',
    parameters: Type.Object({}),
    execute(_id, _params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) => deckShow(tools, deck, simulation));
    },
    renderResult(result, _options, theme) {
      const view = result.details as DeckView | null;
      if (view === null) {
        const [first] = result.content;
        return new Text(theme.fg('error', first?.type === 'text' ? first.text : ''), 0, 0);
      }
      return new Text(formatDeck(view, themed(theme)), 0, 0);
    },
  });

  registerTool({
    name: 'simulate_deck',
    label: 'Simulate deck',
    description:
      'Play the deck being built against Arena starter decks in the rules engine and report the ' +
      'win rate per opponent, mean turns, games lost to the turn limit and the most-lost ' +
      'matchups. Cards the engine cannot simulate yet are left out and named. Free and quick ' +
      'with the default greedy pilot (10 games against each of 3 starters in a few seconds).',
    promptSnippet: 'Play the deck against starter decks in the engine and read its win rates',
    promptGuidelines: [
      'Use simulate_deck once deck_validate passes, and again after each change, to compare.',
    ],
    parameters: Type.Object({
      games: Type.Optional(
        Type.Number({ description: 'Games against each opponent, default 10, at most 100' }),
      ),
      starters: Type.Optional(
        Type.Number({ description: 'How many starter decks to play, in name order; default 3' }),
      ),
      opponents: Type.Optional(
        Type.Array(Type.String(), {
          description: 'Starter decks by name ("Cat Attack"), instead of the first N',
        }),
      ),
      pilot: Type.Optional(
        Type.Unsafe<PilotName>({
          type: 'string',
          enum: ['greedy', 'random', 'clef'],
          description:
            'Who plays both decks: "greedy" (default, free), "random", or "clef" (a model, slower)',
        }),
      ),
    }),
    executionMode: 'sequential',
    execute(_id, params, signal, onUpdate, ctx) {
      return run(ctx.cwd, async (tools) => {
        const done = await simulateDeck(tools, deck, params, {
          simulator: () =>
            arenaSimulator(tools.classifier === undefined ? {} : { classifier: tools.classifier }),
          outRoot: join(rootOf(), SIMULATIONS_DIR),
          onProgress: (line) =>
            onUpdate?.({ content: [{ type: 'text', text: line }], details: null }),
          ...(signal === undefined ? {} : { signal }),
        });
        if (done.details !== null) {
          simulation = done.details;
          pi.appendEntry(SIMULATION_ENTRY, done.details);
        }
        return done;
      });
    },
  });

  registerTool({
    name: 'compile_missing_cards',
    label: 'Compile missing cards',
    description:
      'For every card in the deck the engine cannot simulate yet: what it needs. Cards never ' +
      'compiled, or whose translation failed review, get agent bundles exported for a Claude ' +
      'Code session to translate (there is no API key here); cards that are partial name the ' +
      'engine gap instead. Returns the steps to hand the user.',
    promptSnippet: 'Export the deck’s not-yet-simulatable cards for compiling, with the steps',
    promptGuidelines: [
      'Use compile_missing_cards when simulate_deck or deck_validate names cards it cannot ' +
        'simulate and the user wants them in; relay its steps to the user word for word.',
    ],
    parameters: Type.Object({}),
    executionMode: 'sequential',
    execute(_id, _params, _signal, _onUpdate, ctx) {
      return run(ctx.cwd, (tools) =>
        compileMissingCards(tools, deck, {
          exporter: cardsCliExporter(poolDbPath(ctx.cwd)),
          outRoot: join(rootOf(), BUNDLES_DIR),
        }),
      );
    },
  });

  pi.registerMessageRenderer<DeckView | undefined>(DECK_MESSAGE, (message, options, theme) => {
    const text =
      message.details === undefined
        ? typeof message.content === 'string'
          ? message.content
          : ''
        : formatDeck(message.details, themed(theme));
    return new Text(text, options.outputPad, 0);
  });

  /** Answer a `/deck` command in the transcript, where the model sees it too. */
  const say = (content: string, view?: DeckView): void => {
    pi.sendMessage({ customType: DECK_MESSAGE, content, display: true, details: view });
  };

  /** `/deck new <name> | load <slug> | show | save [name]`, answered in the transcript. */
  const deckCommand = (args: string, cwd: string): void => {
    const [sub = 'show', ...rest] = args.trim().split(/\s+/).filter(Boolean);
    const arg = rest.join(' ');
    const show = (current: Deck): void => {
      const shown = deckShow(open(cwd), current, simulation);
      say(shown.text, shown.details ?? undefined);
    };
    try {
      switch (sub) {
        case 'new': {
          if (arg === '') return say('Usage: /deck new <name>');
          commit(createDeck(arg));
          return say(`Started a new deck, "${arg}".`);
        }
        case 'load': {
          if (arg === '') return say('Usage: /deck load <slug>');
          const loaded = loadDeck(arg);
          commit(loaded);
          return show(loaded);
        }
        case 'show':
          return deck === null ? say('No deck is open: /deck new <name>') : show(deck);
        case 'save': {
          if (deck === null) return say('No deck is open: /deck new <name>');
          const named = renamed(deck, arg);
          if (typeof named === 'string') return say(`/deck save: ${named}`);
          const saved = saveDeck(named);
          commit(saved);
          return say(`Saved "${saved.name}" to ${BUILT_DIR}/${saved.slug}.json.`);
        }
        default:
          return say(
            `Unknown /deck ${sub}. Use: /deck new <name> | load <slug> | show | save [name]`,
          );
      }
    } catch (error) {
      say(`/deck ${sub}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  pi.registerCommand('deck', {
    description: 'The deck being built: /deck new <name> | load <slug> | show | save [name]',
    getArgumentCompletions: (prefix) => {
      const [sub = '', ...rest] = prefix.split(' ');
      if (rest.length === 0) {
        const items = SUBCOMMANDS.filter((name) => name.startsWith(sub));
        return items.length > 0 ? items.map((name) => ({ value: name, label: name })) : null;
      }
      if (sub !== 'load') return null;
      return listDeckSlugs()
        .filter((slug) => slug.startsWith(rest.join(' ')))
        .map((slug) => ({ value: `load ${slug}`, label: slug }));
    },
    handler: (args, ctx) => {
      deckCommand(args, ctx.cwd);
      return Promise.resolve();
    },
  });
}
