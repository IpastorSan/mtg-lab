'use server';

/**
 * Every write the web app makes, and all of them are to decks.
 *
 * Each action is a thin wrapper over `@mtg-lab/deckbuilder`: load the file,
 * apply the package's own edit, validate nothing here, save. A deck is saved on
 * every edit rather than on a Save button, because the file *is* the deck — the
 * TUI agent may open it between two clicks, and a draft held in the browser
 * would be a second copy for the two to disagree about.
 *
 * Next dispatches actions one at a time per client, so sixty quick clicks are
 * sixty load-edit-save rounds in order, never two racing for the same file.
 */

import {
  addCard,
  createDeck,
  deleteDeck as deleteDeckFile,
  loadDeck,
  removeCard,
  saveDeck,
  setCount,
  slugify,
  unusedName,
  type Deck,
} from '@mtg-lab/deckbuilder';
import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import {
  CURRENT_DECK_COOKIE,
  formatDeckId,
  parseDeckId,
  readDeck,
  storeOptions,
  type DeckId,
} from '@/lib/decks';
import { queryDeckPool } from '@/lib/pool';

/** What an action that can fail says back; `undefined` is success. */
export type ActionResult = { readonly error: string } | undefined;

const UNTITLED = 'Untitled deck';
const YEAR = 60 * 60 * 24 * 365;

async function currentId(): Promise<DeckId | null> {
  return parseDeckId((await cookies()).get(CURRENT_DECK_COOKIE)?.value);
}

async function open(id: DeckId | null): Promise<void> {
  const jar = await cookies();
  if (id === null) jar.delete(CURRENT_DECK_COOKIE);
  else {
    jar.set(CURRENT_DECK_COOKIE, formatDeckId(id), {
      path: '/',
      sameSite: 'lax',
      maxAge: YEAR,
    });
  }
}

/** A deck under a name no saved deck has, written and opened. */
async function createAndOpen(name: string, from?: Deck): Promise<Deck> {
  const free = unusedName(name, storeOptions());
  const fresh = createDeck(free, from === undefined ? {} : { strategy: from.strategy });
  const saved = saveDeck(
    from === undefined
      ? fresh
      : { ...fresh, notes: from.notes, main: from.main, sideboard: from.sideboard },
    storeOptions(),
  );
  await open({ kind: 'built', slug: saved.slug });
  return saved;
}

function nameFrom(form: FormData): string | null {
  const name = form.get('name');
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return slugify(trimmed) === '' ? null : trimmed;
}

function idFrom(form: FormData): DeckId | null {
  const id = form.get('id');
  return typeof id === 'string' ? parseDeckId(id) : null;
}

/**
 * Move a card's count in the open deck by `delta`, opening a new deck first if
 * none is open — the first "Add to deck" is how most decks will start.
 */
export async function changeCount(oracleId: string, delta: number): Promise<ActionResult> {
  if (!Number.isInteger(delta) || delta === 0) return { error: 'nothing to change' };
  const card = queryDeckPool().byId(oracleId);
  if (card === undefined) return { error: 'that card is not in the Standard pool' };

  const id = await currentId();
  if (id?.kind === 'starter') {
    return { error: 'starter decks are read-only: duplicate this one to edit it' };
  }
  let deck = id === null ? null : readDeck(id);
  deck ??= await createAndOpen(UNTITLED);

  // The primary printing rides along, so the Arena export names one.
  const ref = {
    oracleId,
    name: card.name,
    ...(card.printings[0] === undefined ? {} : { printing: card.printings[0] }),
  };
  saveDeck(delta > 0 ? addCard(deck, ref, delta) : removeCard(deck, ref, -delta), storeOptions());
  refresh();
  return undefined;
}

/** Take every copy of a card out of the open deck. */
export async function removeLine(oracleId: string): Promise<ActionResult> {
  const id = await currentId();
  const deck = id?.kind === 'built' ? readDeck(id) : null;
  if (deck === null) return { error: 'no editable deck is open' };
  const entry = deck.main.find((line) => line.oracleId === oracleId);
  if (entry === undefined) return undefined;
  saveDeck(setCount(deck, entry, 0), storeOptions());
  refresh();
  return undefined;
}

/** Start an empty deck under the name the form gives, and open it in the catalogue. */
export async function newDeck(form: FormData): Promise<void> {
  await createAndOpen(nameFrom(form) ?? UNTITLED);
  redirect('/catalogue');
}

/** Open a built or starter deck, by the id the Decks list carries. */
export async function openDeck(form: FormData): Promise<void> {
  const id = idFrom(form);
  if (id !== null && readDeck(id) !== null) await open(id);
  redirect('/catalogue');
}

/** Copy a deck — a starter is how one becomes editable — under a free name, and open the copy. */
export async function duplicateDeck(form: FormData): Promise<void> {
  const id = idFrom(form);
  const deck = id === null ? null : readDeck(id);
  if (deck === null) return;
  await createAndOpen(id?.kind === 'starter' ? deck.name : `${deck.name} copy`, deck);
  redirect('/catalogue');
}

/**
 * Rename the open deck. The slug is the file name, so a new slug is a save
 * under it and a delete of the old file; a name that slugs the same only
 * rewrites the name.
 */
export async function renameDeck(form: FormData): Promise<ActionResult> {
  const name = nameFrom(form);
  const id = await currentId();
  const deck = id?.kind === 'built' ? readDeck(id) : null;
  if (deck === null) return { error: 'no editable deck is open' };
  if (name === null) return { error: 'a deck name needs at least one letter or digit' };
  if (name === deck.name) return undefined;

  if (slugify(name) === deck.slug) {
    saveDeck({ ...deck, name }, storeOptions());
  } else {
    const free = unusedName(name, storeOptions());
    const saved = saveDeck({ ...deck, name: free, slug: slugify(free) }, storeOptions());
    deleteDeckFile(deck.slug, storeOptions());
    await open({ kind: 'built', slug: saved.slug });
  }
  refresh();
  return undefined;
}

/** Delete a built deck, closing it if it was the open one. */
export async function deleteDeck(form: FormData): Promise<void> {
  const id = idFrom(form);
  if (id?.kind !== 'built') return;
  try {
    loadDeck(id.slug, storeOptions());
    deleteDeckFile(id.slug, storeOptions());
  } catch {
    // Already gone: the list re-renders without it either way.
  }
  const current = await currentId();
  if (current?.kind === 'built' && current.slug === id.slug) await open(null);
  refresh();
}
