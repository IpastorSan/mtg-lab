import { describe, expect, it } from 'vitest';

import {
  applyFrame,
  encodeFrame,
  FrameReader,
  Framer,
  historyFrames,
  toolSummary,
  type ChatFrame,
  type ChatItem,
  type EventLike,
  type MessageLike,
} from './frames';

/**
 * The chat's framing, without a session: pi events in, frames on the wire,
 * frames back out of arbitrary chunks, and the transcript they build.
 */

const assistant = (text: string, extra: Partial<MessageLike> = {}): MessageLike => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  timestamp: 7,
  ...extra,
});

describe('the wire', () => {
  it('writes one line per frame and reads them back across any chunking', () => {
    const frames: ChatFrame[] = [
      { type: 'delta', key: 'a1', delta: 'line separator and a\nnewline' },
      { type: 'deck', id: 'built:mono-red' },
      { type: 'done' },
    ];
    const wire = frames.map((frame) => encodeFrame(frame)).join('');
    expect(wire.split('\n')).toHaveLength(4);

    const bytes = new TextEncoder().encode(wire);
    const reader = new FrameReader();
    const read: ChatFrame[] = [];
    for (let at = 0; at < bytes.length; at += 5) read.push(...reader.push(bytes.slice(at, at + 5)));
    expect(read).toEqual(frames);
  });

  it('blanks every secret out of a frame', () => {
    const line = encodeFrame({ type: 'error', text: 'bad key sk-or-123 (sk-or-123)' }, [
      'sk-or-123',
    ]);
    expect(line).not.toContain('sk-or-123');
    expect(JSON.parse(line)).toEqual({ type: 'error', text: 'bad key [redacted] ([redacted])' });
  });
});

describe('toolSummary', () => {
  it('reads a deck edit as the change it makes', () => {
    expect(toolSummary('deck_add', { name: 'Shock', count: 4 })).toBe('+4 Shock');
    expect(toolSummary('deck_remove', { name: 'Shock' })).toBe('−1 Shock');
  });

  it('reads a search as its query and filters', () => {
    expect(
      toolSummary('search_cards', { query: 'burn', colors: 'R', maxManaValue: 2, ownedOnly: true }),
    ).toBe('"burn" · colours R · mv ≤ 2 · owned');
  });

  it('reads anything else as its arguments, cut to a line', () => {
    expect(
      toolSummary('simulate_deck', { games: 4, opponents: ['Cat Attack', 'Reckless Raid'] }),
    ).toBe('games 4 · opponents Cat Attack, Reckless Raid');
    expect(toolSummary('deck_stats', {})).toBe('');
    expect(toolSummary('x', { text: 'y'.repeat(200) })).toHaveLength(80);
  });
});

describe('Framer', () => {
  it('streams text as deltas and ends the message with its whole text', () => {
    const framer = new Framer();
    const message = assistant('Hello');
    expect(
      framer.push({
        type: 'message_update',
        message,
        assistantMessageEvent: { type: 'text_delta', delta: 'Hel' },
      }),
    ).toEqual([{ type: 'delta', key: 'a7', delta: 'Hel' }]);
    expect(
      framer.push({
        type: 'message_update',
        message,
        assistantMessageEvent: { type: 'thinking_delta' },
      }),
    ).toEqual([]);
    expect(framer.push({ type: 'message_end', message })).toEqual([
      { type: 'assistant', key: 'a7', text: 'Hello' },
    ]);
  });

  it('turns a failed model call into an error frame', () => {
    const message = assistant('', { stopReason: 'error', errorMessage: '404 No endpoints found' });
    expect(new Framer().push({ type: 'message_end', message })).toEqual([
      { type: 'error', text: '404 No endpoints found' },
    ]);
  });

  it('follows a tool call from start to end, carrying its name and summary', () => {
    const framer = new Framer();
    const start: EventLike = {
      type: 'tool_execution_start',
      toolCallId: 'c1',
      toolName: 'deck_add',
      args: { name: 'Shock', count: 2 },
    };
    const end: EventLike = {
      type: 'tool_execution_end',
      toolCallId: 'c1',
      toolName: 'deck_add',
      result: { content: [{ type: 'text', text: 'Added 2 Shock.' }] },
      isError: false,
    };
    const base = { type: 'tool', key: 'c1', name: 'deck_add', summary: '+2 Shock' };
    expect(framer.push(start)).toEqual([{ ...base, status: 'running', output: '' }]);
    expect(framer.push(end)).toEqual([{ ...base, status: 'done', output: 'Added 2 Shock.' }]);
    expect(framer.push({ ...end, toolCallId: 'c2', isError: true })[0]).toMatchObject({
      status: 'error',
    });
  });

  it('shows a /deck answer as a notice and skips what is not drawn', () => {
    const framer = new Framer();
    const custom: MessageLike = { role: 'custom', content: 'Started "Red".', display: true };
    expect(framer.push({ type: 'message_end', message: custom })).toEqual([
      { type: 'notice', text: 'Started "Red".' },
    ]);
    expect(framer.push({ type: 'message_end', message: { role: 'user', content: 'hi' } })).toEqual(
      [],
    );
    expect(framer.push({ type: 'agent_start' })).toEqual([]);
  });
});

describe('historyFrames', () => {
  it('redraws a saved transcript with each tool call beside its result', () => {
    const messages: MessageLike[] = [
      { role: 'custom', content: 'Loaded "Red".', display: true },
      { role: 'user', content: [{ type: 'text', text: 'add 4 Shock' }] },
      {
        role: 'assistant',
        timestamp: 1,
        content: [
          { type: 'thinking', text: 'hmm' },
          { type: 'toolCall', id: 'c1', name: 'deck_add', arguments: { name: 'Shock', count: 4 } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'c1',
        content: [{ type: 'text', text: 'Added 4 Shock.' }],
      },
      assistant('Done.', { timestamp: 2 }),
    ];
    expect(historyFrames(messages)).toEqual([
      { type: 'notice', text: 'Loaded "Red".' },
      { type: 'user', text: 'add 4 Shock' },
      {
        type: 'tool',
        key: 'c1',
        name: 'deck_add',
        summary: '+4 Shock',
        status: 'done',
        output: 'Added 4 Shock.',
      },
      { type: 'assistant', key: 'a2', text: 'Done.' },
    ]);
  });
});

describe('applyFrame', () => {
  const build = (frames: readonly ChatFrame[]): readonly ChatItem[] =>
    frames.reduce<readonly ChatItem[]>(applyFrame, []);

  it('builds an assistant message out of deltas, then replaces it with the whole text', () => {
    const items = build([
      { type: 'user', text: 'hi' },
      { type: 'delta', key: 'a1', delta: 'Hel' },
      { type: 'delta', key: 'a1', delta: 'lo' },
    ]);
    expect(items.map((item) => item.kind)).toEqual(['user', 'assistant']);
    expect(items[1]).toMatchObject({ text: 'Hello' });
    expect(applyFrame(items, { type: 'assistant', key: 'a1', text: 'Hello.' })[1]).toMatchObject({
      text: 'Hello.',
    });
  });

  it('updates a tool call in place and ignores frames it does not draw', () => {
    const running: ChatFrame = {
      type: 'tool',
      key: 'c1',
      name: 'deck_add',
      summary: '+1 Shock',
      status: 'running',
      output: '',
    };
    const items = build([
      running,
      { type: 'notice', text: 'n' },
      { ...running, status: 'done', output: 'ok' },
      { type: 'deck', id: 'built:x' },
      { type: 'done' },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'tool', status: 'done', output: 'ok' });
  });
});
