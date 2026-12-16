/**
 * The chat's wire format, and the transcript it builds in the browser.
 *
 * The route streams one JSON frame per line — LF-only framing, as the bridge
 * does, because a JSON string may hold U+2028 and anything that also splits on
 * it would cut a frame in two. A frame is already what the panel draws: the
 * pi events behind it carry whole messages and tool results on every update,
 * and the browser needs a delta, a tool's one-line summary, or a note.
 *
 * Everything here is pure, so the server's framer, the browser's reader and
 * the transcript reducer are tested without a session or a page. No
 * `server-only` marker: the panel imports the reader and the reducer.
 */

/** One tool call as the panel shows it: a line, expandable to the whole result. */
export type ToolStatus = 'running' | 'done' | 'error';

export type ChatFrame =
  /** A user message, as it entered the session (history only; the panel echoes its own). */
  | { readonly type: 'user'; readonly text: string }
  /** More text of the assistant message `key`. */
  | { readonly type: 'delta'; readonly key: string; readonly delta: string }
  /** The whole text of the assistant message `key`, replacing what the deltas built. */
  | { readonly type: 'assistant'; readonly key: string; readonly text: string }
  /** A tool call `key` started, moved on, or finished. */
  | {
      readonly type: 'tool';
      readonly key: string;
      readonly name: string;
      readonly summary: string;
      readonly status: ToolStatus;
      readonly output: string;
    }
  /** What a `/deck` command answered, or a retry the session is waiting out. */
  | { readonly type: 'notice'; readonly text: string }
  /** A failure the reader should see: no key, an unknown model, a provider error. */
  | { readonly type: 'error'; readonly text: string }
  /** The chat's deck was saved; the panel should show this deck id (`built:<slug>`). */
  | { readonly type: 'deck'; readonly id: string }
  /** The run is over. */
  | { readonly type: 'done' };

/** `text` with every secret in it blanked out. */
export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (redacted, secret) => (secret === '' ? redacted : redacted.replaceAll(secret, '[redacted]')),
    text,
  );
}

/** A frame on the wire: one line of JSON, every secret blanked out of it. */
export function encodeFrame(frame: ChatFrame, secrets: readonly string[] = []): string {
  return `${redact(JSON.stringify(frame), secrets)}\n`;
}

/**
 * Frames out of a byte stream that arrives in arbitrary chunks: keeps the tail
 * of an unfinished line until the next chunk completes it.
 */
export class FrameReader {
  #buffer = '';
  readonly #decoder = new TextDecoder();

  push(chunk: Uint8Array | string): ChatFrame[] {
    this.#buffer +=
      typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    const lines = this.#buffer.split('\n');
    this.#buffer = lines.pop() ?? '';
    return lines.filter((line) => line !== '').map((line) => JSON.parse(line) as ChatFrame);
  }
}

// --- pi events → frames -----------------------------------------------------

/** The parts of pi's transcript values the framer reads; pi's types have more. */
interface ContentPart {
  readonly type: string;
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: unknown;
}

export interface MessageLike {
  readonly role: string;
  readonly content?: string | readonly ContentPart[];
  readonly timestamp?: number;
  readonly stopReason?: string;
  readonly errorMessage?: string;
  readonly display?: boolean;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

/** The parts of pi's session events the framer reads. */
export interface EventLike {
  readonly type: string;
  readonly message?: MessageLike;
  readonly assistantMessageEvent?: { readonly type: string; readonly delta?: string };
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly args?: unknown;
  readonly partialResult?: unknown;
  readonly result?: unknown;
  readonly isError?: boolean;
  readonly attempt?: number;
  readonly maxAttempts?: number;
  readonly errorMessage?: string;
}

/** The longest tool output a frame carries; the model saw all of it, the panel needs the gist. */
const MAX_OUTPUT = 20_000;

function textOf(content: MessageLike['content']): string {
  if (typeof content === 'string') return content;
  return (content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
}

function outputOf(result: unknown): string {
  const content = (result as { content?: MessageLike['content'] } | null | undefined)?.content;
  const text = textOf(content);
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…` : text;
}

/** The assistant message's key: its timestamp, which history and the live stream share. */
function assistantKey(message: MessageLike): string {
  return `a${String(message.timestamp ?? 0)}`;
}

/** An argument as text: scalars as they are, anything else as JSON. */
function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : JSON.stringify(value);
}

function quoted(value: unknown): string {
  return typeof value === 'string' ? `"${value}"` : str(value);
}

/**
 * A tool call in one line: what it was asked, not how. The deck edits read as
 * the change they make, a search as its query and filters, anything else as
 * its arguments in a row.
 */
export function toolSummary(name: string, args: unknown): string {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>;
  const count = typeof a['count'] === 'number' ? a['count'] : 1;
  switch (name) {
    case 'deck_add':
      return `+${String(count)} ${str(a['name'])}`;
    case 'deck_remove':
      return `−${String(count)} ${str(a['name'])}`;
    case 'search_cards': {
      const filters = [
        a['colors'] === undefined ? null : `colours ${str(a['colors'])}`,
        a['types'] === undefined ? null : str(a['types']),
        a['maxManaValue'] === undefined ? null : `mv ≤ ${str(a['maxManaValue'])}`,
        a['ownedOnly'] === true ? 'owned' : null,
      ].filter((part) => part !== null);
      return [quoted(a['query']), ...filters].join(' · ');
    }
    case 'read':
      return str(a['path']).split('/').slice(-2).join('/');
    default: {
      const row = Object.entries(a)
        .map(
          ([key, value]) =>
            `${key} ${Array.isArray(value) ? value.map(str).join(', ') : str(value)}`,
        )
        .join(' · ');
      return row.length > 80 ? `${row.slice(0, 79)}…` : row;
    }
  }
}

/** The frame an assistant message ends with, if it ended in error. */
function failure(message: MessageLike): ChatFrame | null {
  if (message.stopReason === 'error') {
    return { type: 'error', text: message.errorMessage ?? 'The model call failed.' };
  }
  if (message.stopReason === 'aborted') return { type: 'notice', text: 'Stopped.' };
  return null;
}

/**
 * Turns one session's events into frames. Stateful only for tool calls, whose
 * name and summary are known at their start and repeated on every later frame
 * so the browser can draw any one of them alone.
 */
export class Framer {
  readonly #tools = new Map<string, { name: string; summary: string }>();

  push(event: EventLike): ChatFrame[] {
    const { message } = event;
    switch (event.type) {
      case 'message_update': {
        const update = event.assistantMessageEvent;
        if (message?.role !== 'assistant' || update?.type !== 'text_delta') return [];
        return [{ type: 'delta', key: assistantKey(message), delta: update.delta ?? '' }];
      }
      case 'message_end': {
        if (message?.role === 'assistant') {
          const text = textOf(message.content);
          const end = failure(message);
          return [
            ...(text === ''
              ? []
              : [{ type: 'assistant', key: assistantKey(message), text } as const]),
            ...(end === null ? [] : [end]),
          ];
        }
        if (message?.role === 'custom' && message.display === true) {
          return [{ type: 'notice', text: textOf(message.content) }];
        }
        return [];
      }
      case 'tool_execution_start':
      case 'tool_execution_update':
      case 'tool_execution_end': {
        const key = event.toolCallId ?? '';
        let known = this.#tools.get(key);
        if (known === undefined) {
          const name = event.toolName ?? 'tool';
          known = { name, summary: toolSummary(name, event.args) };
          this.#tools.set(key, known);
        }
        const done = event.type === 'tool_execution_end';
        return [
          {
            type: 'tool',
            key,
            ...known,
            status: done ? (event.isError === true ? 'error' : 'done') : 'running',
            output: outputOf(done ? event.result : event.partialResult),
          },
        ];
      }
      case 'auto_retry_start':
        return [
          {
            type: 'notice',
            text: `Retrying (${String(event.attempt)}/${String(event.maxAttempts)}): ${event.errorMessage ?? ''}`,
          },
        ];
      default:
        return [];
    }
  }
}

/**
 * The frames that redraw a saved transcript: user messages, assistant text,
 * every tool call with its result, `/deck` answers and errors — the same
 * frames the live stream sent, so a reload shows what the run showed.
 */
export function historyFrames(messages: readonly MessageLike[]): ChatFrame[] {
  const results = new Map(
    messages
      .filter((message) => message.role === 'toolResult')
      .map((message) => [message.toolCallId ?? '', message] as const),
  );
  const frames: ChatFrame[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      frames.push({ type: 'user', text: textOf(message.content) });
    } else if (message.role === 'custom' && message.display === true) {
      frames.push({ type: 'notice', text: textOf(message.content) });
    } else if (message.role === 'assistant') {
      const text = textOf(message.content);
      if (text !== '') frames.push({ type: 'assistant', key: assistantKey(message), text });
      for (const part of typeof message.content === 'string' ? [] : (message.content ?? [])) {
        if (part.type !== 'toolCall') continue;
        const result = results.get(part.id ?? '');
        const name = part.name ?? 'tool';
        frames.push({
          type: 'tool',
          key: part.id ?? '',
          name,
          summary: toolSummary(name, part.arguments),
          status: result === undefined ? 'error' : result.isError === true ? 'error' : 'done',
          output: result === undefined ? '(no result recorded)' : outputOf(result),
        });
      }
      const end = failure(message);
      if (end !== null) frames.push(end);
    }
  }
  return frames;
}

// --- frames → the transcript the panel draws -----------------------------------

export type ChatItem =
  | { readonly kind: 'user'; readonly key: string; readonly text: string }
  | { readonly kind: 'assistant'; readonly key: string; readonly text: string }
  | {
      readonly kind: 'tool';
      readonly key: string;
      readonly name: string;
      readonly summary: string;
      readonly status: ToolStatus;
      readonly output: string;
    }
  | { readonly kind: 'notice'; readonly key: string; readonly text: string }
  | { readonly kind: 'error'; readonly key: string; readonly text: string };

function upsert(items: readonly ChatItem[], item: ChatItem): ChatItem[] {
  const at = items.findIndex((found) => found.key === item.key);
  return at < 0 ? [...items, item] : items.map((found, index) => (index === at ? item : found));
}

/**
 * The transcript after one more frame. Frames that are not drawn (`deck`,
 * `done`) leave it as it was, so the caller handles them on the side.
 */
export function applyFrame(items: readonly ChatItem[], frame: ChatFrame): readonly ChatItem[] {
  const next = `${frame.type}-${String(items.length)}`;
  switch (frame.type) {
    case 'user':
      return [...items, { kind: 'user', key: next, text: frame.text }];
    case 'notice':
    case 'error':
      return [...items, { kind: frame.type, key: next, text: frame.text }];
    case 'delta': {
      const found = items.find((item) => item.key === frame.key);
      const text = (found?.kind === 'assistant' ? found.text : '') + frame.delta;
      return upsert(items, { kind: 'assistant', key: frame.key, text });
    }
    case 'assistant':
      return upsert(items, { kind: 'assistant', key: frame.key, text: frame.text });
    case 'tool': {
      const { key, name, summary, status, output } = frame;
      return upsert(items, { kind: 'tool', key, name, summary, status, output });
    }
    default:
      return items;
  }
}
