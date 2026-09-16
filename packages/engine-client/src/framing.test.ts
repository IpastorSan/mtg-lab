import { describe, expect, it } from 'vitest';

import { RecordSplitter, encodeRecord } from './framing.js';

/** Everything a splitter makes of one input, chunk by chunk. */
function split(chunks: (Buffer | string)[]): string[] {
  const splitter = new RecordSplitter();
  return [...chunks.flatMap((chunk) => splitter.push(chunk)), ...splitter.end()];
}

describe('RecordSplitter', () => {
  it('ends a record at a line feed and nowhere else', () => {
    expect(split(['{"a":1}\n{"b":2}\n'])).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('keeps the unicode separators inside the record, where JSON puts them', () => {
    // The whole reason this class exists instead of `readline`: both of these
    // are legal unescaped inside a JSON string, and `readline` breaks on them.
    const record = '{"name":"one\u2028two\u2029three"}';
    expect(split([`${record}\n`])).toEqual([record]);
    expect(JSON.parse(split([`${record}\n`])[0] ?? '')).toEqual({
      name: 'one\u2028two\u2029three',
    });
  });

  it('accepts CRLF without making the carriage return a separator', () => {
    expect(split(['{"a":1}\r\n'])).toEqual(['{"a":1}']);
    expect(split(['{"a":"x\ry"}\n'])).toEqual(['{"a":"x\ry"}']);
  });

  it('joins a record that arrives in pieces', () => {
    expect(split(['{"a":', '1}\n{"b"', ':2}\n'])).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('holds back half a character at a chunk boundary', () => {
    const bytes = Buffer.from('{"name":"Æther"}\n', 'utf8');
    const cut = bytes.indexOf(Buffer.from('Æ', 'utf8')) + 1;
    expect(split([bytes.subarray(0, cut), bytes.subarray(cut)])).toEqual(['{"name":"Æther"}']);
  });

  it('gives back a last record that never got its newline', () => {
    // A server that died mid-message: the fragment is worth seeing.
    expect(split(['{"a":1}\n{"b":'])).toEqual(['{"a":1}', '{"b":']);
    expect(split(['{"a":1}\n'])).toEqual(['{"a":1}']);
  });
});

describe('encodeRecord', () => {
  it('writes one line, whatever the payload contains', () => {
    const encoded = encodeRecord({ text: 'a\nb\u2028c' });
    expect(encoded.endsWith('\n')).toBe(true);
    expect(encoded.split('\n')).toHaveLength(2);
    expect(split([encoded])).toEqual([encoded.slice(0, -1)]);
  });
});
