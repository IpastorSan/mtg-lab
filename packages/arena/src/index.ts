/**
 * Placeholder surface for `@mtg-lab/arena`. Real code lands in Phase 3 / M3;
 * until then this keeps the package typechecked, linted and tested.
 */
export interface PackageInfo {
  readonly name: `@mtg-lab/${string}`;
  readonly phase: string;
  readonly summary: string;
}

export const packageInfo: PackageInfo = {
  name: '@mtg-lab/arena',
  phase: 'Phase 3 / M3',
  summary:
    'Benchmark orchestrator: spawns bridge workers, drives games with TS pilots and writes result JSON.',
};
