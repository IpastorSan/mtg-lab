/**
 * Placeholder surface for `@mtg-lab/engine-client`. Real code lands in Phase 3 / M0;
 * until then this keeps the package typechecked, linted and tested.
 */
export interface PackageInfo {
  readonly name: `@mtg-lab/${string}`;
  readonly phase: string;
  readonly summary: string;
}

export const packageInfo: PackageInfo = {
  name: '@mtg-lab/engine-client',
  phase: 'Phase 3 / M0',
  summary:
    'Typed JSON-RPC client for the mtg-engine bridge, with DSL and view types generated from the schema the engine exports.',
};
