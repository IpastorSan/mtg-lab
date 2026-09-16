/**
 * Placeholder surface for `@mtg-lab/deckbuilder`. Real code lands in Phase 2;
 * until then this keeps the package typechecked, linted and tested.
 */
export interface PackageInfo {
  readonly name: `@mtg-lab/${string}`;
  readonly phase: string;
  readonly summary: string;
}

export const packageInfo: PackageInfo = {
  name: '@mtg-lab/deckbuilder',
  phase: 'Phase 2',
  summary:
    'RAG retrieval over the Standard pool, the deck model, the pi extension and Arena export.',
};
