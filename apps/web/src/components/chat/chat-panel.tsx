'use client';

import { CircleAlertIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { followChatDeck } from '@/app/actions/deck';
import { CodexPanel, PanelTitle } from '@/components/codex/codex-panel';
import { Portrait } from '@/components/codex/portrait';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { applyFrame, FrameReader, type ChatFrame, type ChatItem } from '@/lib/chat/frames';
import { cn } from '@/lib/utils';

/** How often a reloaded page asks after a message still being answered. */
const POLL_MS = 1500;
/** How long a burst of deck saves is gathered into one panel redraw. */
const DECK_SETTLE_MS = 250;

/** The deck builder's name as the Advisor; the portrait's fallback is its initial. */
const ADVISOR = 'Deckwright';

/** What the Deckwright says it is doing while each tool runs: a game's status chip. */
const TOOL_PHRASES: Readonly<Record<string, string>> = {
  search_cards: 'Consulting the codex',
  get_card: 'Reading a card',
  deck_add: 'Adding to the loadout',
  deck_remove: 'Taking out of the loadout',
  deck_show: 'Looking over the loadout',
  deck_stats: 'Weighing the curve',
  deck_validate: 'Checking it is legal',
  deck_suggest_lands: 'Counting the lands',
  deck_export: 'Sealing the scroll',
  simulate_deck: 'Playing it against the starters',
  compile_missing_cards: 'Listing the cards to compile',
  read: 'Reading the method',
};

/** Openers the empty dialogue offers as choices; picking one fills the box. */
const CHOICES = ['Build a mono-red aggro deck', '/deck new Name'] as const;

type Action = { type: 'frame'; frame: ChatFrame } | { type: 'reset'; frames: readonly ChatFrame[] };

function reducer(items: readonly ChatItem[], action: Action): readonly ChatItem[] {
  if (action.type === 'reset') return action.frames.reduce(applyFrame, []);
  return applyFrame(items, action.frame);
}

/**
 * The Advisor: the deck builder's chat, presented as the Deckwright in
 * dialogue — a portrait and a name over the transcript, its lines as dialogue
 * boxes, each tool call a compact chip saying what it is doing that opens onto
 * the tool's result, then the box to write in.
 *
 * It talks to `/api/chat`, which runs the TUI's pi extension in a session of
 * its own per browser: messages and `/deck` commands go up, frames come back
 * as they happen — text as it is written, each tool call as it starts and
 * ends. When a frame says the chat saved its deck, the loadout beside it is
 * pointed at that deck and redrawn.
 *
 * The transcript is the server's: a reload asks for it again, and keeps asking
 * while a message is still being answered.
 */
export function ChatPanel({ model }: { model: string }) {
  const [items, dispatch] = useReducer(reducer, []);
  const [busy, setBusy] = useState(false);
  /** Whether the transcript has come back once; the tests wait on it before typing. */
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const deckTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const followDeck = useCallback((id: string) => {
    clearTimeout(deckTimer.current);
    deckTimer.current = setTimeout(() => {
      void followChatDeck(id);
    }, DECK_SETTLE_MS);
  }, []);

  // The transcript so far; while the server is still answering, ask again.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      const response = await fetch('/api/chat', { cache: 'no-store' });
      const history = (await response.json()) as { frames: ChatFrame[]; busy: boolean };
      if (stopped) return;
      dispatch({ type: 'reset', frames: history.frames });
      setBusy(history.busy);
      setLoaded(true);
      if (history.busy) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items]);

  const send = async (message: string): Promise<void> => {
    setBusy(true);
    dispatch({ type: 'frame', frame: { type: 'user', text: message } });
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (response.body === null) throw new Error(`the server answered ${String(response.status)}`);
      const frames = new FrameReader();
      const body = response.body.getReader();
      for (let read = await body.read(); !read.done; read = await body.read()) {
        for (const frame of frames.push(read.value)) {
          if (frame.type === 'deck') followDeck(frame.id);
          else dispatch({ type: 'frame', frame });
        }
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      dispatch({
        type: 'frame',
        frame: { type: 'error', text: `The chat lost the server: ${text}` },
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <CodexPanel
      aria-label="Chat"
      data-testid="chat-panel"
      data-ready={loaded}
      title={<PanelTitle>Advisor</PanelTitle>}
      className="order-3 flex min-w-0 flex-1 flex-col gap-4 lg:order-1"
    >
      <header className="flex items-center gap-4" data-testid="advisor">
        <Portrait id="advisor" name={ADVISOR} size="4.5rem" />
        <div className="min-w-0 space-y-0.5">
          <h1 className="text-xl">The {ADVISOR}</h1>
          <p className="text-muted-foreground text-sm">
            Deck builder: searches the pool, builds the sixty, simulates it and exports it.
          </p>
          <p className="font-data text-muted-foreground text-xs">{model}</p>
        </div>
      </header>

      {items.length === 0 ? (
        <div className="max-w-3xl space-y-3">
          <Dialogue speaker="advisor">
            <p>
              Tell me what you want to play. I will search the pool, build the sixty, play it
              against the starters and seal the export; the deck I build is the one in your loadout.
              Commands: <span className="font-data text-sm">/deck new|load|show|save</span>.
            </p>
          </Dialogue>
          <ul className="flex flex-wrap gap-2 ps-12" aria-label="Ways to begin">
            {CHOICES.map((choice) => (
              <li key={choice}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="font-data"
                  onClick={() => {
                    setDraft(choice);
                  }}
                >
                  {choice}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ol className="max-w-3xl space-y-3" data-testid="chat-transcript">
          {items.map((item) => (
            <li key={item.key}>
              <Item item={item} />
            </li>
          ))}
        </ol>
      )}
      <div ref={end} />

      <form
        className="bg-background papered sticky bottom-0 flex max-w-3xl gap-2 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          const message = draft.trim();
          if (message === '' || busy) return;
          setDraft('');
          void send(message);
        }}
      >
        <label htmlFor="chat-input" className="sr-only">
          Message
        </label>
        <Input
          id="chat-input"
          data-testid="chat-input"
          autoComplete="off"
          placeholder={busy ? 'Answering…' : 'Ask for a deck, or /deck new <name>'}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <Button type="submit" data-testid="chat-send" disabled={busy || draft.trim() === ''}>
          {busy ? 'Answering…' : 'Send'}
        </Button>
      </form>
    </CodexPanel>
  );
}

/**
 * One line of dialogue: the Deckwright's in a framed box beside its small
 * bust, the visitor's in a plainer box set in from the other side. The
 * speaker's name is printed over each, so who says what never rests on the
 * portrait or the side.
 */
function Dialogue({
  speaker,
  children,
  ...props
}: {
  speaker: 'advisor' | 'you';
  children: React.ReactNode;
} & React.ComponentProps<'div'>) {
  const advisor = speaker === 'advisor';
  return (
    <div className={cn('flex items-start gap-3', advisor ? 'pe-12' : 'ps-24')} {...props}>
      {/* The bust is decoration here: the name is printed in the box. */}
      {advisor && (
        <span aria-hidden className="contents">
          <Portrait id="advisor" name={ADVISOR} size="2.25rem" />
        </span>
      )}
      <div className={cn('dialogue min-w-0 flex-1 space-y-0.5', !advisor && 'dialogue-you')}>
        <p className="eyebrow">{advisor ? ADVISOR : 'You'}</p>
        {children}
      </div>
    </div>
  );
}

/** One transcript entry; memoised, since a streamed token redraws only the last one. */
const Item = memo(function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
    case 'assistant':
      return (
        <Dialogue
          speaker={item.kind === 'user' ? 'you' : 'advisor'}
          data-testid="chat-message"
          data-role={item.kind}
        >
          <p
            className={cn(
              'whitespace-pre-wrap wrap-anywhere',
              item.kind === 'user' && 'text-foreground',
            )}
          >
            {item.text}
          </p>
        </Dialogue>
      );
    case 'notice':
      return (
        <pre
          data-testid="chat-notice"
          className="font-data text-muted-foreground border-border ms-12 border-l-2 ps-3 text-xs whitespace-pre-wrap wrap-anywhere"
        >
          {item.text}
        </pre>
      );
    case 'error':
      return (
        <p
          role="alert"
          data-testid="chat-error"
          className="text-destructive ms-12 flex items-start gap-2 text-sm"
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="whitespace-pre-wrap">{item.text}</span>
        </p>
      );
    case 'tool': {
      const phrase = TOOL_PHRASES[item.name] ?? 'Working';
      return (
        <details
          data-testid="chat-tool"
          data-tool-name={item.name}
          data-status={item.status}
          className="advisor-chip ps-12 text-xs"
        >
          {/* What the Deckwright is doing, the call's one-line summary and the
              tool's name; it opens onto the result. A failure says so in words. */}
          <summary>
            <span className="font-display shrink-0">
              {phrase}
              {item.status === 'running' ? '…' : ''}
            </span>
            <span className="font-data min-w-0 truncate">{item.summary}</span>
            <span
              className={cn('font-data shrink-0', item.status !== 'error' && 'hidden sm:inline')}
            >
              {item.status === 'error' ? `${item.name} failed` : item.name}
            </span>
          </summary>
          <pre className="font-data border-border mt-1.5 max-h-80 overflow-auto border-l-2 ps-3 whitespace-pre-wrap">
            {item.output === '' ? '(no output yet)' : item.output}
          </pre>
        </details>
      );
    }
  }
});
