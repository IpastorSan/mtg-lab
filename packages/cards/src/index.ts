export * from './scryfall/index.js';

/**
 * Placeholder surface for `@mtg-lab/cards`. Real code lands in Phase 1;
 * until then this keeps the package typechecked, linted and tested.
 */
export interface PackageInfo {
  readonly name: `@mtg-lab/${string}`;
  readonly phase: string;
  readonly summary: string;
}

export const packageInfo: PackageInfo = {
  name: '@mtg-lab/cards',
  phase: 'Phase 1',
  summary:
    'Card data pipeline (MTGA card DB + Scryfall to data/cards.sqlite) and the oracle-text to card-DSL compiler.',
};

export * from './mtga/index.js';
export * from './db/index.js';
export * from './pool/index.js';
export * from './collection/index.js';
