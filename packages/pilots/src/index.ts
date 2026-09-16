/**
 * Placeholder surface for `@mtg-lab/pilots`. Real code lands in Phase 3 / M3;
 * until then this keeps the package typechecked, linted and tested.
 */
export interface PackageInfo {
  readonly name: `@mtg-lab/${string}`;
  readonly phase: string;
  readonly summary: string;
}

export const packageInfo: PackageInfo = {
  name: '@mtg-lab/pilots',
  phase: 'Phase 3 / M3',
  summary:
    'PlayerAgent implementations: LLM pilots, the autopilot wrapper, the board renderer and the blunder annotator.',
};
