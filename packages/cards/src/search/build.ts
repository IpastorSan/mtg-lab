/**
 * Keep `cards_vec` in step with `cards`, embedding only what changed.
 *
 * A card is (re-)embedded when it has no vector yet, when the document it would
 * be embedded as hashes differently from the one its vector came from, or when
 * that vector came from another model. Everything else is left alone, so a
 * second run — or a `cards build` that changed nothing — costs one query and
 * never loads the model. Cards that have left the pool lose their vector.
 *
 * Each batch is written in its own transaction: an interrupted run keeps what
 * it already paid for, and the next one picks up from there.
 */

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { str } from '../db/rows.js';
import { cardDocument, createEmbedder, DEFAULT_EMBED_MODEL, type Embedder } from './embed.js';
import { VecWriter } from './vec.js';

/** Documents per call to the embedder, and per transaction. */
const EMBED_BATCH_SIZE = 32;

export interface EmbedPoolOptions {
  /** The model id recorded next to each vector. */
  readonly model?: string;
  /** Embed every card again, whatever its hash says. */
  readonly force?: boolean;
  /**
   * Defaults to `createEmbedder(model)`, created only when there is something
   * to embed.
   */
  readonly embedder?: Embedder;
  /** Progress milestones. Silent by default; the CLI supplies the sink. */
  readonly log?: (message: string) => void;
}

export interface EmbedPoolResult {
  readonly model: string;
  /** Cards whose vector was written by this run. */
  readonly embedded: number;
  /** Cards whose vector was already current. */
  readonly unchanged: number;
  /** Vectors of cards no longer in the pool, deleted. */
  readonly removed: number;
  readonly durationMs: number;
}

interface PendingCard {
  readonly oracleId: string;
  readonly document: string;
  readonly textHash: string;
}

/** Embed the pool cards whose vector is missing or stale. Needs `openVecDb`. */
export async function embedPool(
  db: DatabaseSync,
  options: EmbedPoolOptions = {},
): Promise<EmbedPoolResult> {
  const startedAt = Date.now();
  const model = options.model ?? DEFAULT_EMBED_MODEL;
  const log = options.log ?? (() => undefined);

  const stored = new Map(
    db
      .prepare('SELECT oracle_id, model, text_hash FROM card_embed_meta')
      .all()
      .map((row) => [
        str(row, 'oracle_id'),
        { model: str(row, 'model'), textHash: str(row, 'text_hash') },
      ]),
  );
  const vecWriter = new VecWriter(db);

  const pending: PendingCard[] = [];
  let unchanged = 0;
  for (const row of db
    .prepare('SELECT oracle_id, name, type_line, mana_cost, oracle_text FROM cards')
    .all()) {
    const oracleId = str(row, 'oracle_id');
    const document = cardDocument({
      name: str(row, 'name'),
      typeLine: str(row, 'type_line'),
      manaCost: str(row, 'mana_cost'),
      oracleText: str(row, 'oracle_text'),
    });
    const textHash = createHash('sha1').update(document).digest('hex');
    const previous = stored.get(oracleId);
    const current = previous?.model === model && previous.textHash === textHash;
    stored.delete(oracleId);
    if (current && options.force !== true) unchanged += 1;
    else pending.push({ oracleId, document, textHash });
  }

  // What is left in `stored` belongs to cards the pool no longer has.
  const removed = stored.size;
  if (removed > 0) {
    inTransaction(db, () => {
      const deleteMeta = db.prepare('DELETE FROM card_embed_meta WHERE oracle_id = ?');
      for (const oracleId of stored.keys()) {
        vecWriter.remove(oracleId);
        deleteMeta.run(oracleId);
      }
    });
  }

  if (pending.length > 0) {
    log(`Embedding ${String(pending.length)} cards with ${model}`);
    const embedder = options.embedder ?? (await createEmbedder(model));
    // A batch is padded to its longest document, so batching similar lengths
    // together keeps a basic land from paying for a saga's tokens.
    pending.sort((a, b) => a.document.length - b.document.length);
    const upsertMeta = db.prepare(
      `INSERT INTO card_embed_meta (oracle_id, model, text_hash) VALUES (?, ?, ?)
       ON CONFLICT(oracle_id) DO UPDATE SET model = excluded.model, text_hash = excluded.text_hash`,
    );

    for (let start = 0; start < pending.length; start += EMBED_BATCH_SIZE) {
      const batch = pending.slice(start, start + EMBED_BATCH_SIZE);
      const vectors = await embedder.embed(batch.map((card) => card.document));
      inTransaction(db, () => {
        batch.forEach((card, index) => {
          const vector = vectors[index];
          if (vector === undefined) throw new Error(`no vector came back for ${card.oracleId}`);
          vecWriter.write(card.oracleId, vector);
          upsertMeta.run(card.oracleId, model, card.textHash);
        });
      });

      const done = start + batch.length;
      if (done % (EMBED_BATCH_SIZE * 20) === 0 || done === pending.length) {
        log(`  ${String(done)}/${String(pending.length)}`);
      }
    }
  }

  return {
    model,
    embedded: pending.length,
    unchanged,
    removed,
    durationMs: Date.now() - startedAt,
  };
}

/** Run `write` in one transaction, rolled back if it throws. */
export function inTransaction(db: DatabaseSync, write: () => void): void {
  db.exec('BEGIN');
  try {
    write();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
