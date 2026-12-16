'use client';

import { CircleAlertIcon } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { followChatDeck } from '@/app/actions/deck';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { applyFrame, FrameReader, type ChatFrame, type ChatItem } from '@/lib/chat/frames';
import { cn } from '@/lib/utils';

/** How often a reloaded page asks after a message still being answered. */
const POLL_MS = 1500;
/** How long a burst of deck saves is gathered into one panel redraw. */
const DECK_SETTLE_MS = 250;

type Action = { type: 'frame'; frame: ChatFrame } | { type: 'reset'; frames: readonly ChatFrame[] };

function reducer(items: readonly ChatItem[], action: Action): readonly ChatItem[] {
  if (action.type === 'reset') return action.frames.reduce(applyFrame, []);
  return applyFrame(items, action.frame);
}

/**
 * The deck builder's chat: the transcript, then the box to write in.
 *
 * It talks to `/api/chat`, which runs the TUI's pi extension in a session of
 * its own per browser: messages and `/deck` commands go up, frames come back
 * as they happen — text as it is written, each tool call as a line that opens
 * onto its result. When a frame says the chat saved its deck, the panel beside
 * it is pointed at that deck and redrawn.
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
    <section
      aria-label="Chat"
      data-testid="chat-panel"
      data-ready={loaded}
      className="order-3 flex min-w-0 flex-1 flex-col gap-4 lg:order-1"
    >
      <header className="typeline eyebrow">
        <h1>Deck builder</h1>
        <span className="font-data order-last normal-case">{model}</span>
      </header>

      {items.length === 0 ? (
        <div className="text-muted-foreground max-w-prose space-y-2 text-sm">
          <p>
            Say what you want to play and the deck builder searches the pool, builds the sixty,
            simulates it against the starters and exports it. The deck it builds is the one in the
            panel.
          </p>
          <p>
            Try <span className="font-data text-foreground">Build a mono-red aggro deck</span>, or
            start one by name with <span className="font-data text-foreground">/deck new Name</span>
            . Commands: <span className="font-data">/deck new|load|show|save</span>.
          </p>
        </div>
      ) : (
        <ol className="max-w-prose space-y-3" data-testid="chat-transcript">
          {items.map((item) => (
            <li key={item.key}>
              <Item item={item} />
            </li>
          ))}
        </ol>
      )}
      <div ref={end} />

      <form
        className="bg-background sticky bottom-0 flex max-w-prose gap-2 py-2"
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
    </section>
  );
}

function Item({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div data-testid="chat-message" data-role="user" className="space-y-0.5">
          <p className="eyebrow">You</p>
          <p className="text-foreground whitespace-pre-wrap">{item.text}</p>
        </div>
      );
    case 'assistant':
      return (
        <div data-testid="chat-message" data-role="assistant" className="space-y-0.5">
          <p className="eyebrow">Deck builder</p>
          <p className="whitespace-pre-wrap">{item.text}</p>
        </div>
      );
    case 'notice':
      return (
        <pre
          data-testid="chat-notice"
          className="font-data text-muted-foreground border-border border-l-2 ps-3 text-xs whitespace-pre-wrap"
        >
          {item.text}
        </pre>
      );
    case 'error':
      return (
        <p
          role="alert"
          data-testid="chat-error"
          className="text-destructive flex items-start gap-2 text-sm"
        >
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="whitespace-pre-wrap">{item.text}</span>
        </p>
      );
    case 'tool':
      return (
        <details
          data-testid="chat-tool"
          data-tool-name={item.name}
          data-status={item.status}
          className="group/tool font-data text-xs"
        >
          <summary className="hover:text-foreground flex cursor-pointer items-baseline gap-2 text-muted-foreground">
            <span className={cn('text-foreground', item.status === 'error' && 'text-destructive')}>
              {item.name}
            </span>
            <span className="min-w-0 truncate">{item.summary}</span>
            <span className="ms-auto shrink-0">
              {item.status === 'running' ? 'running…' : item.status === 'error' ? 'failed' : ''}
            </span>
          </summary>
          <pre className="border-border mt-1 max-h-80 overflow-auto border-l-2 ps-3 whitespace-pre-wrap">
            {item.output === '' ? '(no output yet)' : item.output}
          </pre>
        </details>
      );
  }
}
