/**
 * Turning card text into vectors, on this machine and for nothing.
 *
 * `bge-small-en-v1.5` through `@huggingface/transformers` (ONNX Runtime on the
 * CPU): 384 dimensions, mean-pooled and normalised, so the L2 distance
 * `cards_vec` ranks by orders results exactly as cosine similarity would. The
 * weights are downloaded once into `~/.cache/mtg-lab/models`, next to the
 * Scryfall cache and never inside the repo.
 *
 * Everything else talks to an `Embedder`, so a remote model can replace this one
 * without the pool, the CLI or the deck builder noticing — only the model id
 * recorded next to each vector changes, and that re-embeds the pool by itself.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { splitJoinedFaces } from '../pool/build.js';

/** The model every vector in the pool is computed with unless told otherwise. */
export const DEFAULT_EMBED_MODEL = 'Xenova/bge-small-en-v1.5';

/** Where downloaded model weights are cached. */
export const MODEL_CACHE_DIR = join(homedir(), '.cache', 'mtg-lab', 'models');

/** Anything that turns texts into vectors, one per text and in order. */
export interface Embedder {
  embed(texts: readonly string[]): Promise<Float32Array[]>;
}

/** The text columns of a pool card, faces joined as `cards` stores them. */
export interface CardText {
  readonly name: string;
  readonly typeLine: string;
  readonly manaCost: string;
  readonly oracleText: string;
}

/**
 * The document a card is embedded as: name, type line, mana cost and oracle
 * text, one line per face. Empty parts are left out rather than leaving `. .`
 * behind, so a land reads as `Forest. Basic Land — Forest. ({T}: Add {G}.)`.
 */
export function cardDocument(card: CardText): string {
  return splitJoinedFaces(card.name, card.manaCost, card.typeLine, card.oracleText)
    .map((face) =>
      [face.name, face.typeLine, face.manaCost, face.oracleText]
        .filter((part) => part !== '')
        .join('. '),
    )
    .join('\n');
}

/**
 * The local embedder. Loading the model (and downloading it the first time) is
 * the slow part, so it happens once here, and `embed` only runs inference.
 */
export async function createEmbedder(model: string = DEFAULT_EMBED_MODEL): Promise<Embedder> {
  // Imported on demand: ONNX Runtime is a native module and a large one, and
  // nothing that only reads vectors back should have to load it.
  const { pipeline } = await import('@huggingface/transformers');
  const extract = await pipeline('feature-extraction', model, {
    cache_dir: MODEL_CACHE_DIR,
    dtype: 'fp32',
  });

  return {
    async embed(texts) {
      if (texts.length === 0) return [];
      const output = await extract([...texts], { pooling: 'mean', normalize: true });
      const width = output.dims[1] ?? 0;
      const data = output.data as Float32Array;
      return texts.map((_, row) => data.slice(row * width, (row + 1) * width));
    },
  };
}
