/**
 * Reading oracle text the way the compiler needs it read.
 *
 * Three jobs, all of them shared by the bundle, the fast path and the cache, and
 * all of them easy to get subtly wrong twice:
 *
 * - **splitting** a card's text into the lines that become abilities, dropping
 *   the ones that are nothing but reminder text;
 * - **normalising** a line so two cards that say the same thing about themselves
 *   compare equal — which is what makes a few-shot neighbour a neighbour and an
 *   "already-compiled ability text" a fast-path hit;
 * - **slugifying** a name for a file. `scripts/scrape-starters.ts` imports the
 *   very same function, and must: it is what named the Scryfall cache files that
 *   `ScryfallCacheCardSource` reads back, so two implementations drifting apart
 *   would make the fallback source miss every card with an apostrophe in its
 *   name — as a `null`, not as an error.
 */

/**
 * The phrase a card's own name folds to.
 *
 * Oracle text spells a self-reference two ways depending on when the card was
 * templated: older cards repeat the name ("Whenever Owlbear enters"), current
 * ones say "this creature". Folding the name *to that phrase* rather than to a
 * marker of our own is what makes the two forms of the same ability compare
 * equal — which is the whole point of the normalisation, because it is how a
 * translation written for one card becomes a fast-path hit on another.
 *
 * It is only ever a comparison key: nothing built from it is shown to anybody,
 * so it reading oddly on an instant costs nothing.
 */
export const SELF_PLACEHOLDER = 'this creature';

/**
 * Drop parenthesised reminder text.
 *
 * Reminder text is a gloss on a keyword the engine already implements, so it
 * carries nothing the compiler can use and plenty it can be confused by — a
 * basic land's whole oracle text is one parenthesis. Nested parentheses do not
 * occur in oracle text, so one non-greedy pass is enough.
 */
export function stripReminderText(text: string): string {
  return text.replace(/\s*\([^()]*\)/g, '').trim();
}

/**
 * The oracle lines of a card, in printed order, reminder text removed.
 *
 * A line that was *only* reminder text disappears entirely rather than becoming
 * an empty ability: that is what lets a basic land and a vanilla creature take
 * the same "no abilities at all" path.
 */
export function oracleLines(oracleText: string): string[] {
  return oracleText
    .split('\n')
    .map((line) => stripReminderText(line))
    .filter((line) => line !== '' && line !== '//');
}

/**
 * One oracle line, folded to the form two cards can be compared on: its own
 * name replaced, reminder text gone, whitespace collapsed, case ignored.
 *
 * The name is replaced longest match first, because a legendary creature's short
 * name ("Aatchik") is a substring of its full one ("Aatchik, Emerald Radian")
 * and replacing the short one first would leave the remainder behind.
 */
export function normaliseAbilityText(text: string, cardName: string): string {
  let folded = stripReminderText(text);
  for (const alias of nameAliases(cardName)) {
    folded = folded.split(alias).join(SELF_PLACEHOLDER);
  }
  return folded.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The spellings of a card's name that its own text may use, longest first: the
 * whole name, and the part before the comma that a legendary permanent is
 * referred to by.
 */
function nameAliases(cardName: string): string[] {
  const aliases = new Set<string>();
  if (cardName !== '') {
    aliases.add(cardName);
    for (const part of cardName.split(/ \/\/ |,/)) {
      const trimmed = part.trim();
      if (trimmed !== '') aliases.add(trimmed);
    }
  }
  return [...aliases].sort((left, right) => right.length - left.length);
}

/** A file-name slug: lowercase, unaccented, non-alphanumerics folded to `-`. */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * JSON with every object key sorted, recursively — the form a hash is taken of.
 *
 * `JSON.stringify` preserves insertion order, so two records built by different
 * code paths from the same data can serialise differently and hash differently.
 * Sorting makes the hash a function of the content and nothing else.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalise(value));
}

function canonicalise(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalise);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return Object.fromEntries(entries.map(([key, item]) => [key, canonicalise(item)]));
}
