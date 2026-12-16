import { CARD_RARITIES } from '@mtg-lab/cards/options';

import { cn } from '@/lib/utils';

const RARITIES = new Set<string>(CARD_RARITIES);

/**
 * A card's wildcard rarity as a small cut stone in the rarity's metal — iron,
 * silver, gold, fire — the way an inventory marks an item's tier. Subtle on
 * purpose: a stone beside the words, never a coloured tile (the Diablo IV
 * lesson, research § 1), never on the card image, and a plain rhombus rather
 * than the printed set symbol a card's frame carries (brief § 0).
 *
 * Decorative by default, since the rarity is printed beside it; give `label`
 * where it stands alone.
 */
export function RarityGem({
  rarity,
  label,
  className,
}: {
  rarity: string;
  label?: string;
  className?: string;
}) {
  if (!RARITIES.has(rarity)) return null;
  return (
    <span
      className={cn('rarity-gem', `rarity-${rarity}`, className)}
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    />
  );
}
