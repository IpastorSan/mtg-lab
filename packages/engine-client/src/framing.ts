/**
 * JSONL framing, LF and nothing else.
 *
 * The bridge writes one JSON message per line and ends every one with `\n`. That
 * is the whole framing, and the only way to get it wrong is to split on anything
 * else — which is exactly what Node's `readline` does: it also breaks on
 * `U+2028` (LINE SEPARATOR) and `U+2029` (PARAGRAPH SEPARATOR), both of which
 * are perfectly legal *unescaped* inside a JSON string. A card whose oracle text
 * or a deck whose name contains one would arrive as two half-messages, neither
 * of them JSON, and the failure would look like a protocol bug rather than a
 * reader bug. So: never `readline`, never `split(/\r?\n/u)` with a unicode-aware
 * regex engine, never a stream transform that promises "lines". Split on `\n`.
 *
 * Bytes are decoded with `StringDecoder` rather than `chunk.toString()` because a
 * chunk boundary can fall in the middle of a multi-byte character; the decoder
 * holds the partial bytes back until the rest arrives.
 */
import { StringDecoder } from 'node:string_decoder';

/** The one byte that ends a record. */
export const RECORD_SEPARATOR = '\n';

/**
 * Turns a stream of chunks into whole records.
 *
 * Stateful on purpose: a record can be split across any number of chunks, and
 * two records can arrive in one.
 */
export class RecordSplitter {
  /** Decodes bytes, holding back an incomplete character at a chunk boundary. */
  readonly #decoder = new StringDecoder('utf8');

  /** The part of the current record that has arrived so far. */
  #partial = '';

  /**
   * Feed one chunk in and take every complete record out.
   *
   * @param chunk bytes, or text that is already decoded
   * @returns the records this chunk completed, in order
   */
  push(chunk: Buffer | string): string[] {
    this.#partial += typeof chunk === 'string' ? chunk : this.#decoder.write(chunk);
    const parts = this.#partial.split(RECORD_SEPARATOR);
    // Whatever follows the last `\n` is the start of the next record, and is
    // `''` when the chunk ended on one.
    this.#partial = parts.pop() ?? '';
    return parts.map(stripCarriageReturn);
  }

  /**
   * Close the stream: what is left is a record only if it is not empty.
   *
   * A well-behaved server ends its last message with `\n`, so this normally
   * returns nothing. It returns something when the process died mid-message,
   * and that half-message is worth showing rather than swallowing.
   */
  end(): string[] {
    const rest = this.#partial + this.#decoder.end();
    this.#partial = '';
    return rest.length > 0 ? [stripCarriageReturn(rest)] : [];
  }
}

/**
 * Encode one value as a record: JSON, then the separator.
 *
 * `JSON.stringify` escapes every control character, so the only `\n` in the
 * result is the one added here — one record really is one line.
 */
export function encodeRecord(message: unknown): string {
  return JSON.stringify(message) + RECORD_SEPARATOR;
}

/** Accept CRLF from a client that sends it, without making `\r` a separator. */
function stripCarriageReturn(record: string): string {
  return record.endsWith('\r') ? record.slice(0, -1) : record;
}
