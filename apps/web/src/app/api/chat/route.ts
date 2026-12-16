import { cookies } from 'next/headers';

import { CURRENT_DECK_COOKIE, parseDeckId } from '@/lib/decks';
import { encodeFrame, Framer, historyFrames, redact, type ChatFrame } from '@/lib/chat/frames';
import {
  CHAT_COOKIE,
  chatFor,
  findChat,
  pullPanelDeck,
  pushChatDeck,
  type Chat,
} from '@/lib/chat/sessions';

/**
 * The chat's one door.
 *
 * `GET` answers the transcript so far as frames (`{ frames, busy }`), so a
 * reload redraws the chat and, while a message is still being answered, the
 * panel knows to ask again. `POST { message }` sends a message — or a `/deck`
 * command — and streams the answer back as it happens, one frame per line
 * (`src/lib/chat/frames.ts`), ending with `done`.
 *
 * Every failure is a frame, never a 500: the panel draws it as a message.
 */

const YEAR = 60 * 60 * 24 * 365;

const NDJSON = {
  'content-type': 'application/x-ndjson; charset=utf-8',
  'cache-control': 'no-store',
};

export async function GET(): Promise<Response> {
  const chat = await findChat((await cookies()).get(CHAT_COOKIE)?.value);
  if (chat === null) return Response.json({ frames: [], busy: false });
  const frames = historyFrames(chat.session.messages);
  return new Response(redact(JSON.stringify({ frames, busy: chat.busy }), chat.secrets), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/** A message that cannot be sent, answered as the one error the panel draws. */
function fail(text: string): Response {
  const frames: ChatFrame[] = [{ type: 'error', text }, { type: 'done' }];
  return new Response(frames.map((frame) => encodeFrame(frame)).join(''), { headers: NDJSON });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof body?.message === 'string' ? body.message.trim() : '';
  if (message === '') return fail('Nothing to send.');

  const jar = await cookies();
  let chat: Chat;
  try {
    chat = await chatFor(jar.get(CHAT_COOKIE)?.value);
  } catch (error) {
    return fail(`The chat could not start: ${errorText(error)}`);
  }
  jar.set(CHAT_COOKIE, chat.id, { path: '/', sameSite: 'lax', httpOnly: true, maxAge: YEAR });

  if (chat.unavailable !== null) return fail(chat.unavailable);
  if (chat.busy) return fail('Still answering the last message: wait for it to finish.');
  chat.busy = true;
  const panelDeck = parseDeckId(jar.get(CURRENT_DECK_COOKIE)?.value);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (frame: ChatFrame): void => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(encodeFrame(frame, chat.secrets)));
        } catch {
          // The browser went away; the run goes on, and a reload picks it up.
          open = false;
        }
      };
      const syncDeck = (): void => {
        try {
          const id = pushChatDeck(chat);
          if (id !== null) send({ type: 'deck', id });
        } catch (error) {
          send({ type: 'error', text: `Could not save the deck: ${errorText(error)}` });
        }
      };
      const framer = new Framer();
      const unsubscribe = chat.session.subscribe((event) => {
        for (const frame of framer.push(event)) send(frame);
        // Tools are what edit the deck; a /deck command is caught by the sync in `finally`.
        if (event.type === 'tool_execution_end') syncDeck();
      });
      try {
        // `/deck new` and `/deck load` choose the deck themselves.
        if (!/^\/deck\s+(new|load)\b/.test(message)) await pullPanelDeck(chat, panelDeck);
        await chat.session.prompt(message);
      } catch (error) {
        send({ type: 'error', text: errorText(error) });
      } finally {
        unsubscribe();
        syncDeck();
        chat.busy = false;
        send({ type: 'done' });
        if (open) controller.close();
      }
    },
  });
  return new Response(stream, { headers: NDJSON });
}
