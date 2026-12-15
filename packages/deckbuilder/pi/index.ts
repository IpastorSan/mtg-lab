/**
 * The deck builder as a pi extension: `search_cards`, `get_card`, `deck_add`,
 * `deck_remove` and `deck_show`, plus `/deck new|load|show|save`.
 *
 * Only wiring lives here. The tools are the plain functions in `src/tools/`,
 * tested against the fixture pool; this file holds the session's deck, opens
 * the pool once a session (read-only, on first use), persists the deck as a
 * `deck` custom entry after every change and restores the last one on
 * `session_start`, so a reloaded or resumed session carries on where it was.
 *
 * Loaded by the repo's `.pi/extensions/deckbuilder.ts`, or `pi -e` on this
 * file. It imports the sibling packages through their builds, so
 * `pnpm cards build` (which builds them) has to have run once.
 */
import type { ExtensionAPI, Theme } from '@earendil-works/pi-coding-agent';
import { Text } from '@earendil-works/pi-tui';
import { Type } from 'typebox';

import { createDeck, type Deck } from '../src/deck.js';
import { BUILT_DIR, listDecks, loadDeck, saveDeck } from '../src/store.js';
import {
  DECK_ENTRY,
  deckAdd,
  deckRemove,
  deckShow,
  deckView,
  formatDeck,
  getCardTool,
  guarded,
  latestDeck,
  openToolContext,
  searchCardsTool,
  type DeckView,
  type Paint,
  type ToolContext,
  type ToolOutput,
} from '../src/tools/index.js';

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
  let tools: ToolContext | null = null;

  const open = (cwd: string): ToolContext => (tools ??= openToolContext(cwd));
  const commit = (next: Deck | null): void => {
    if (next === null || next === deck) return;
    deck = next;
    pi.appendEntry(DECK_ENTRY, next);
  };

  pi.on('session_start', (_event, ctx) => {
    deck = latestDeck(ctx.sessionManager.getBranch());
  });
  pi.on('session_tree', (_event, ctx) => {
    deck = latestDeck(ctx.sessionManager.getBranch());
  });
  pi.on('session_shutdown', () => {
    tools?.db.close();
    tools = null;
  });

  pi.registerTool({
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
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return toResult(await guarded(() => searchCardsTool(open(ctx.cwd), params)));
    },
  });

  pi.registerTool({
    name: 'get_card',
    label: 'Get card',
    description:
      'One card in full: every face’s cost, type and oracle text, power/toughness, copies owned, ' +
      'Standard legality and whether the engine can simulate it.',
    promptSnippet: 'Read one card’s full oracle text, ownership and legality',
    parameters: Type.Object({ name: Type.String({ description: 'Card name; a prefix is fine' }) }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return toResult(await guarded(() => getCardTool(open(ctx.cwd), params)));
    },
  });

  const count = Type.Optional(Type.Number({ description: 'Copies, default 1' }));
  const cardName = Type.String({ description: 'Card name; a prefix is fine' });

  pi.registerTool({
    name: 'deck_add',
    label: 'Add to deck',
    description: 'Add copies of a card to the main deck of the deck being built.',
    promptSnippet: 'Add copies of a card to the deck being built',
    parameters: Type.Object({ name: cardName, count }),
    executionMode: 'sequential',
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const output = await guarded(() => {
        const edit = deckAdd(open(ctx.cwd), deck, params);
        commit(edit.deck);
        return edit.output;
      });
      return toResult(output);
    },
  });

  pi.registerTool({
    name: 'deck_remove',
    label: 'Remove from deck',
    description: 'Take copies of a card out of the main deck; more than it has removes the card.',
    promptSnippet: 'Remove copies of a card from the deck being built',
    parameters: Type.Object({ name: cardName, count }),
    executionMode: 'sequential',
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const output = await guarded(() => {
        const edit = deckRemove(open(ctx.cwd), deck, params);
        commit(edit.deck);
        return edit.output;
      });
      return toResult(output);
    },
  });

  pi.registerTool({
    name: 'deck_show',
    label: 'Show deck',
    description: 'The deck being built: main deck grouped by card type, land count and mana curve.',
    promptSnippet: 'Show the deck being built, grouped by type with its curve',
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _onUpdate, ctx) {
      return toResult(await guarded(() => deckShow(open(ctx.cwd), deck)));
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

  /** `/deck new <name> | load <slug> | show | save`, answered in the transcript. */
  const deckCommand = (args: string, cwd: string): void => {
    const [sub = 'show', ...rest] = args.trim().split(/\s+/).filter(Boolean);
    const arg = rest.join(' ');
    const show = (current: Deck): void => {
      const view = deckView(current, open(cwd).pool);
      say(formatDeck(view), view);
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
          const saved = saveDeck(deck);
          commit(saved);
          return say(`Saved "${saved.name}" to ${BUILT_DIR}/${saved.slug}.json.`);
        }
        default:
          return say(`Unknown /deck ${sub}. Use: /deck new <name> | load <slug> | show | save`);
      }
    } catch (error) {
      say(`/deck ${sub}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  pi.registerCommand('deck', {
    description: 'The deck being built: /deck new <name> | load <slug> | show | save',
    getArgumentCompletions: (prefix) => {
      const [sub = '', ...rest] = prefix.split(' ');
      if (rest.length === 0) {
        const items = SUBCOMMANDS.filter((name) => name.startsWith(sub));
        return items.length > 0 ? items.map((name) => ({ value: name, label: name })) : null;
      }
      if (sub !== 'load') return null;
      let slugs: string[];
      try {
        slugs = listDecks().map((saved) => saved.slug);
      } catch {
        return null;
      }
      return slugs
        .filter((slug) => slug.startsWith(rest.join(' ')))
        .map((slug) => ({ value: `load ${slug}`, label: slug }));
    },
    handler: (args, ctx) => {
      deckCommand(args, ctx.cwd);
      return Promise.resolve();
    },
  });
}
