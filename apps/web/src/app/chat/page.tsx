import type { Metadata } from 'next';

import { ChatPanel } from '@/components/chat/chat-panel';
import { DeckPanel } from '@/components/deck/deck-panel';
import { DeckProvider } from '@/components/deck/deck-provider';
import { chatModel, formatModel } from '@/lib/chat/config';
import { openDeckView } from '@/lib/decks';

export const metadata: Metadata = {
  title: 'Chat · mtg-lab',
};

/**
 * The deck builder as a conversation: the chat in the middle, the deck it is
 * building in the right panel — the catalogue's skeleton (brief § 5) with the
 * chat where the grid would be.
 *
 * The panel is the catalogue's own, over the same `mtg-lab.deck` cookie: the
 * chat saves its deck to `data/decks/built/` and points the cookie at it, and
 * an edit made in the panel is what the chat loads before its next message.
 */
export default async function ChatPage() {
  return (
    <DeckProvider view={await openDeckView()}>
      <div className="flex flex-col gap-6 px-4 py-6 lg:flex-row">
        <ChatPanel model={formatModel(chatModel())} />
        <DeckPanel />
      </div>
    </DeckProvider>
  );
}
