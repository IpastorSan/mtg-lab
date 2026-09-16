/**
 * Text normalisation for the MTGA card database.
 *
 * MTGA stores mana costs in its own `o`-notation (`o3oWoW`) and embeds the same
 * glyphs inside rules text as `{oT}` / `{oX}`. Both are translated here into the
 * printed `{X}` form so the rest of the pipeline only ever sees oracle spelling.
 */

/**
 * One `o`-prefixed mana symbol: a parenthesised hybrid/phyrexian group, a
 * generic number, a variable, or a single colour letter with an optional
 * `/`-separated second half.
 */
const MANA_TOKEN = /o(\([^)]+\)|\d+|X|Y|Z|[A-Z](?:\/[A-Z0-9])?)/g;

const DIGITS = /^\d+$/;

/** Variables contribute nothing to mana value (rule 202.3b). */
const VARIABLES = new Set(['X', 'Y', 'Z']);

const HTML_TAG = /<[^>]+>/g;

/** MTGA writes inline glyphs as `{oT}`, `{oW}`, `{oX}` — the `o` is noise. */
const INLINE_GLYPH = /\{o([^}]+)\}/g;

/** A mana cost in printed form plus its mana value. */
export interface ParsedManaCost {
  readonly manaCost: string;
  readonly manaValue: number;
}

/**
 * Convert MTGA `o`-notation to the printed `{X}` form and compute mana value.
 *
 * `o3oWoW` → `{3}{W}{W}` / 5, `o(B/G)o2` → `{B/G}{2}` / 3, `oXoUoR` →
 * `{X}{U}{R}` / 2 (X counts as zero). A hybrid or phyrexian group counts as one.
 */
export function parseManaCost(raw: string): ParsedManaCost {
  const parts: string[] = [];
  let manaValue = 0;

  for (const match of raw.matchAll(MANA_TOKEN)) {
    let symbol = match[1] ?? '';
    if (symbol.startsWith('(')) {
      symbol = symbol.slice(1, -1);
      manaValue += 1;
    } else if (DIGITS.test(symbol)) {
      manaValue += Number(symbol);
    } else if (!VARIABLES.has(symbol)) {
      manaValue += 1;
    }
    parts.push(`{${symbol}}`);
  }

  return { manaCost: parts.join(''), manaValue };
}

/** Drop the markup MTGA uses in its formatted localisation variants. */
export function stripHtmlTags(text: string): string {
  return text.replace(HTML_TAG, '');
}

/** Turn one localised rules-text line into oracle spelling. */
export function normalizeOracle(text: string): string {
  return stripHtmlTags(text).replace(INLINE_GLYPH, '{$1}');
}
