/**
 * The small amount of arithmetic the Codex components carry: how full a stat
 * bar is, which crest a rating earns, which sigil a colour wears.
 *
 * Pure and dependency-free so it is unit-tested apart from React.
 */

/** A bar's fill, 0–100, from a value in [min, max]; out-of-range and NaN clamp. */
export function meterPercent(value: number, max = 1, min = 0): number {
  if (!Number.isFinite(value) || !(max > min)) return 0;
  const fraction = (value - min) / (max - min);
  return Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 10;
}

export const RANK_BANDS = ['bronze', 'silver', 'gold', 'mythic'] as const;
export type RankBand = (typeof RANK_BANDS)[number];

/**
 * The crest a rating earns. Elo starts every pilot at 1500, so the bands are
 * drawn around it: under 1400 is bronze, 1400–1599 silver, 1600–1799 gold and
 * 1800 or more mythic. The crest is never the only signal — the band's name and
 * the number are printed beside it.
 */
export function rankBand(rating: number): RankBand {
  if (rating >= 1800) return 'mythic';
  if (rating >= 1600) return 'gold';
  if (rating >= 1400) return 'silver';
  return 'bronze';
}

/** The five colours a sigil exists for. Colourless has no gem on purpose. */
export const GEM_COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type GemColor = (typeof GEM_COLORS)[number];

/** Each colour's gem, by cut — not a circle, and none of the five mana motifs. */
export const GEM_NAMES: Readonly<Record<GemColor, string>> = {
  W: 'pearl',
  U: 'sapphire',
  B: 'onyx',
  R: 'ruby',
  G: 'emerald',
};

/** The `--art-*` variable holding a colour's sigil image, from the manifest. */
export function sigilVar(color: GemColor): string {
  return `--art-sigil-${color.toLowerCase()}`;
}
