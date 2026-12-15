/**
 * `deck_export`: the deck written out under `data/decks/built/` and handed
 * back as Arena import text, which is what the user pastes into MTG Arena
 * whichever format was asked for.
 *
 * - `arena` writes `<slug>.txt`, the import text.
 * - `json` saves the deck itself, `<slug>.json` — the same write as
 *   `/deck save`, so the saved deck is handed back for the session to keep.
 *
 * A `name` renames the deck first, so a deck a tool started as "Untitled
 * deck" — the only name a `pi -p` run can give one — is written under the
 * name the conversation settled on rather than as `untitled-deck`.
 */
import { slugify, type Deck } from '../deck.js';
import { toArenaText } from '../formats.js';
import { BUILT_DIR, saveArenaText, saveDeck, type SaveOptions } from '../store.js';
import { isLegal, validateDeck } from '../validate.js';
import type { ToolContext } from './context.js';
import type { DeckEdit } from './deck.js';
import { failure, ok } from './result.js';

export const EXPORT_FORMATS = ['arena', 'json'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportParams {
  readonly format: string;
  /** Rename the deck to this before writing it; its slug, and so the file, follow. */
  readonly name?: string;
}

export interface ExportDetails {
  readonly format: ExportFormat;
  /** Where it was written, relative to the repository root. */
  readonly file: string;
  readonly arenaText: string;
  readonly legal: boolean;
}

/**
 * The deck under a new name and the slug made of it, or a sentence saying why
 * the name cannot be one. A blank or absent name leaves the deck as it is.
 */
export function renamed(deck: Deck, name: string | undefined): Deck | string {
  const trimmed = name?.trim() ?? '';
  if (trimmed === '' || trimmed === deck.name) return deck;
  const slug = slugify(trimmed);
  if (slug === '') return `"${trimmed}" has no letters or digits to name a file after.`;
  return { ...deck, name: trimmed, slug };
}

function isFormat(format: string): format is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(format);
}

/** Export the deck; `options` moves the store, for tests. */
export function deckExport(
  ctx: ToolContext,
  deck: Deck | null,
  params: ExportParams,
  options: SaveOptions = {},
): DeckEdit<ExportDetails> {
  const { format } = params;
  if (!isFormat(format)) {
    return { deck, output: failure(`format must be "arena" or "json", not "${format}"`) };
  }
  if (deck === null || deck.main.length === 0) {
    return { deck, output: failure('There is no deck to export yet. Add cards with deck_add.') };
  }
  const named = renamed(deck, params.name);
  if (typeof named === 'string') return { deck, output: failure(named) };
  const next = format === 'json' ? saveDeck(named, options) : named;
  const arenaText = toArenaText(next);
  if (format === 'arena') saveArenaText(next, arenaText, options);
  const file = `${BUILT_DIR}/${next.slug}.${format === 'json' ? 'json' : 'txt'}`;
  const legal = isLegal(validateDeck(next, ctx.pool));
  const text = [
    `Wrote ${file}.${legal ? '' : ' The deck is not Standard-legal yet: deck_validate says why.'}`,
    'Arena import text, to paste into Import on the Decks screen:',
    '',
    arenaText.trimEnd(),
  ].join('\n');
  return { deck: next, output: ok(text, { format, file, arenaText, legal }) };
}
