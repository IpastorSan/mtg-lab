import 'server-only';

/**
 * One pi session per browser, with the deck builder's own extension in it.
 *
 * The session is the TUI's, loaded the way `pi -e packages/deckbuilder/pi/index.ts`
 * loads it: the same tools, `/deck` commands, prompt section and
 * `deck-building` skill, because they all come from that one file. What the
 * web adds is around it, not in it:
 *
 * - **no discovery**: no user or project extensions, skills, context files or
 *   settings — the repo's `.pi/extensions/` would load the deck builder a
 *   second time, and `CLAUDE.md` is not the deck builder's business;
 * - **no shell**: `bash`, `edit` and `write` are off, and `read` is held to
 *   the skill's directory, so a chat in the browser cannot reach `.env`;
 * - **files under the decks root**: sessions in `data/chat/sessions/`, pi's
 *   auth and models files in `data/chat/agent/`, both under
 *   `MTG_LAB_DECKS_ROOT` when it is set, so a test run writes nothing here.
 *
 * Sessions live in a map on `globalThis` (it survives hot reloads) keyed by the
 * pi session id, which is what the `mtg-lab.chat` cookie holds; a server
 * restart reopens the session file by that id, so a chat survives both.
 *
 * The deck is shared through the files, as the deck panel and the TUI share
 * it: before each message the chat loads the deck the panel has open if the
 * two differ (`/deck load`, the extension's own command), and after every tool
 * call it saves the session's deck to `data/decks/built/<slug>.json` when that
 * changed, and tells the browser, which points the cookie at it.
 */

import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import type { AgentSession, ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { latestDeck, saveDeck, unusedName, type Deck } from '@mtg-lab/deckbuilder';

import { UNTITLED_DECK } from '@/lib/deck-view';
import { formatDeckId, readDeck, repoRoot, storeOptions, type DeckId } from '@/lib/decks';

import { chatModel, formatModel, isChatId, keyVariable, providerKey } from './config';

/**
 * The pi SDK, loaded at run time from `node_modules` and never seen by the
 * bundler: tracing it for the production build follows `quickjs-wasi`'s
 * `.wasm` (codemode, which the chat does not load) and panics Turbopack.
 */
function piSdk(): Promise<typeof import('@earendil-works/pi-coding-agent')> {
  return import(/* turbopackIgnore: true */ '@earendil-works/pi-coding-agent');
}

/** The cookie a browser's chat rides in: the pi session id. */
export const CHAT_COOKIE = 'mtg-lab.chat';

const EXTENSION = 'packages/deckbuilder/pi/index.ts';
const SKILLS = 'packages/deckbuilder/pi/skills';
/** The stand-in model `e2e.sh` runs, registered as the `scripted` provider. */
const SCRIPTED_PROVIDER = 'packages/deckbuilder/scripts/scripted-model/provider.ts';

export interface Chat {
  readonly id: string;
  readonly session: AgentSession;
  /** Why no message can be sent — no key, an unknown model — or `null` when one can. */
  readonly unavailable: string | null;
  /** Secrets that must never reach the browser: the provider key. */
  readonly secrets: readonly string[];
  /** Whether a message is being answered. */
  busy: boolean;
  /** The deck as last written to or read from its file, to tell a change from none. */
  synced: string | null;
}

const handle = globalThis as typeof globalThis & {
  __mtgLabChats?: Map<string, Promise<Chat>>;
};
const chats = (handle.__mtgLabChats ??= new Map<string, Promise<Chat>>());

/** Where the chat keeps its files: pi's own (`agent/`) and the sessions. */
function chatDirs(): { agent: string; sessions: string } {
  const dir = join(storeOptions().root ?? repoRoot(), 'data', 'chat');
  return { agent: join(dir, 'agent'), sessions: join(dir, 'sessions') };
}

/** The saved session file for this id, if there is one. */
function sessionFile(id: string): string | null {
  const dir = chatDirs().sessions;
  try {
    // Read at request time from the checkout; the bundler need not trace it (see `repo.ts`).
    const file = readdirSync(/* turbopackIgnore: true */ dir).find((name) =>
      name.endsWith(`_${id}.jsonl`),
    );
    return file === undefined ? null : join(dir, file);
  } catch {
    return null;
  }
}

/** `read` reaches the skill and nothing else: no `.env`, no decks, no source. */
function readOnlySkills(skills: string) {
  return (pi: ExtensionAPI): void => {
    pi.on('tool_call', (event, ctx) => {
      if (event.toolName !== 'read') return undefined;
      const asked = (event.input as { path?: unknown }).path;
      const path = resolve(ctx.cwd, typeof asked === 'string' ? asked : '');
      const inside = relative(skills, path);
      if (inside !== '' && !inside.startsWith('..')) return undefined;
      return { block: true, reason: 'In the web chat, read only opens the deck-building skill.' };
    });
  };
}

/** A session over the saved `file`, or a new one when it is `null`. */
async function openChat(file: string | null): Promise<Chat> {
  const {
    createAgentSession,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
  } = await piSdk();
  const root = repoRoot();
  const dirs = chatDirs();
  const spec = chatModel();
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root,
    agentDir: dirs.agent,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
    additionalExtensionPaths: [
      join(root, EXTENSION),
      ...(spec.provider === 'scripted' ? [join(root, SCRIPTED_PROVIDER)] : []),
    ],
    extensionFactories: [readOnlySkills(join(root, SKILLS))],
  });
  const [, modelRuntime] = await Promise.all([
    resourceLoader.reload(),
    ModelRuntime.create({
      authPath: join(dirs.agent, 'auth.json'),
      modelsPath: join(dirs.agent, 'models.json'),
    }),
  ]);
  const key = providerKey(spec.provider, process.env, root);
  if (key !== null) await modelRuntime.setRuntimeApiKey(spec.provider, key);

  const { session } = await createAgentSession({
    cwd: root,
    agentDir: dirs.agent,
    modelRuntime,
    settingsManager,
    resourceLoader,
    excludeTools: ['bash', 'edit', 'write'],
    sessionManager:
      file === null
        ? SessionManager.create(root, dirs.sessions)
        : SessionManager.open(file, dirs.sessions),
  });
  // session_start: the extension restores the session's deck from its branch.
  await session.bindExtensions({});

  // The extension's providers exist only once the session has bound them.
  const model = modelRuntime.getModel(spec.provider, spec.id);
  let unavailable: string | null = null;
  if (model === undefined) {
    unavailable = `There is no model ${formatModel(spec)}: set MTG_LAB_CHAT_MODEL to a pi model (provider/id) and restart the server.`;
  } else if (!modelRuntime.hasConfiguredAuth(spec.provider)) {
    unavailable = `No key for ${formatModel(spec)}: set ${keyVariable(spec.provider)} in the environment or the repo's .env, then restart the server.`;
  } else if (session.model?.provider !== model.provider || session.model.id !== model.id) {
    await session.setModel(model);
  }

  const deck = sessionDeck(session);
  return {
    id: session.sessionId,
    session,
    unavailable,
    secrets: key === null ? [] : [key],
    busy: false,
    synced: deck === null ? null : fingerprint(deck),
  };
}

/** The chat under this cookie, opened (or reopened from its file) on first use. */
export async function findChat(id: string | undefined): Promise<Chat | null> {
  if (!isChatId(id)) return null;
  const open = chats.get(id);
  if (open !== undefined) return open;
  const file = sessionFile(id);
  if (file === null) return null;
  const opening = openChat(file);
  chats.set(id, opening);
  try {
    return await opening;
  } catch (error) {
    chats.delete(id);
    throw error;
  }
}

/** The chat under this cookie, or a new one when it has none. */
export async function chatFor(id: string | undefined): Promise<Chat> {
  const found = await findChat(id);
  if (found !== null) return found;
  const chat = await openChat(null);
  chats.set(chat.id, Promise.resolve(chat));
  return chat;
}

/** A deck's content, without the save time that changes on every write. */
function fingerprint(deck: Deck): string {
  return JSON.stringify({ ...deck, updatedAt: undefined });
}

/** The deck a session holds now. */
function sessionDeck(session: AgentSession): Deck | null {
  return latestDeck(session.sessionManager.getBranch());
}

/**
 * Before a message: if the panel has a built deck open that is not the one the
 * session holds — another deck, or this one edited by hand since — load it
 * into the session with the extension's own `/deck load`, so the model works
 * on what the reader sees. Its answer is a notice in the transcript.
 *
 * With no built deck open (none, a starter, or a cookie whose file is gone)
 * and none in the session, start one under a name no saved deck has, as the
 * panel's first "Add to deck" does: left to itself the extension would build
 * an "Untitled deck" whose save could overwrite another.
 */
export async function pullPanelDeck(chat: Chat, open: DeckId | null): Promise<void> {
  const file = open?.kind === 'built' ? readDeck(open) : null;
  const held = sessionDeck(chat.session);
  if (file === null) {
    if (held === null) {
      await chat.session.prompt(`/deck new ${unusedName(UNTITLED_DECK, storeOptions())}`);
    }
    return;
  }
  if (held !== null && fingerprint(held) === fingerprint(file)) return;
  await chat.session.prompt(`/deck load ${file.slug}`);
  chat.synced = fingerprint(file);
}

/**
 * After a change: write the session's deck to its file if it is not what was
 * last written or read, and return the id the panel should open — or `null`
 * when nothing changed.
 */
export function pushChatDeck(chat: Chat): string | null {
  const deck = sessionDeck(chat.session);
  if (deck === null) return null;
  const print = fingerprint(deck);
  if (print === chat.synced) return null;
  saveDeck(deck, storeOptions());
  chat.synced = print;
  return formatDeckId({ kind: 'built', slug: deck.slug });
}
