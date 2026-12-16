import type { Metadata } from 'next';

import { ChatPanel } from '@/components/chat/chat-panel';
import { CodexScreen } from '@/components/codex/codex-panel';
import { DeckPanel } from '@/components/deck/deck-panel';
import { DeckProvider } from '@/components/deck/deck-provider';
import { chatModel, formatModel } from '@/lib/chat/config';
import { openDeckView } from '@/lib/decks';

export const metadata: Metadata = {
  title: 'Chat · mtg-lab',
};

/**
 * The Advisor: the deck builder as the Deckwright, in dialogue, in one framed
 * panel, and the loadout it is building in the other — the Codex's skeleton
 * with the conversation where the grid would be, and the land showing between
 * the two (`CodexScreen`).
 *
 * The panel is the catalogue's own, over the same `mtg-lab.deck` cookie: the
 * chat saves its deck to `data/decks/built/` and points the cookie at it, and
 * an edit made in the panel is what the chat loads before its next message.
 */
export default async function ChatPage() {
  return (
    <DeckProvider view={await openDeckView()}>
      <CodexScreen as="main">
        <ChatPanel model={formatModel(chatModel())} />
        <DeckPanel />
      </CodexScreen>
    </DeckProvider>
  );
}
