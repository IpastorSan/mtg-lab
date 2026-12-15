/**
 * `deck_export`: the deck written out under `data/decks/built/` and handed
 * back as Arena import text, which is what the user pastes into MTG Arena
 * whichever format was asked for.
 *
 * - `arena` writes `<slug>.txt`, the import text.
 * - `json` saves the deck itself, `<slug>.json` — the same write as
 *   `/deck save`, so the saved deck is handed back for the session to keep.
 */
import type { Deck } from '../deck.js';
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
}

export interface ExportDetails {
  readonly format: ExportFormat;
  /** Where it was written, relative to the repository root. */
  readonly file: string;
  readonly arenaText: string;
  readonly legal: boolean;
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
  const next = format === 'json' ? saveDeck(deck, options) : deck;
  const arenaText = toArenaText(next);
  if (format === 'arena') saveArenaText(deck, arenaText, options);
  const file = `${BUILT_DIR}/${deck.slug}.${format === 'json' ? 'json' : 'txt'}`;
  const legal = isLegal(validateDeck(next, ctx.pool));
  const text = [
    `Wrote ${file}.${legal ? '' : ' The deck is not Standard-legal yet: deck_validate says why.'}`,
    'Arena import text, to paste into Import on the Decks screen:',
    '',
    arenaText.trimEnd(),
  ].join('\n');
  return { deck: next, output: ok(text, { format, file, arenaText, legal }) };
}
