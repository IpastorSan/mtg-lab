/**
 * Semantic search over the pool: local embeddings stored in sqlite-vec.
 *
 * A subpath (`@mtg-lab/cards/search`) rather than part of the package root, so
 * the web app and everything else that imports the root never loads a native
 * extension or ONNX Runtime it does not use.
 */

export * from './build.js';
export * from './embed.js';
export * from './vec.js';
export * from './filters.js';
export * from './search.js';
