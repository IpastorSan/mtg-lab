import { cn } from '@/lib/utils';

/**
 * A mana cost, set as text.
 *
 * It cannot be set as pips: the symbols are Wizards' trademarked iconography and
 * this project does not draw them, trace them or approximate them (brief § 0).
 * Scryfall's own symbol SVGs are a separate hotlink under separate rules, so
 * they are out too. What is left is the notation itself — `{1}{W/U}` reads as
 * `1 W/U` — set in the data face at the size a set code is, which is how a cost
 * is written down in a decklist anyway.
 */
export function ManaCost({ cost, className }: { cost: string; className?: string }) {
  const symbols = cost.match(/\{[^}]+\}/g) ?? [];
  if (symbols.length === 0) return null;

  return (
    <span
      className={cn(
        'font-data text-muted-foreground inline-flex items-baseline gap-1 text-xs',
        className,
      )}
      aria-label={cost}
    >
      {symbols.map((symbol, index) => (
        <span key={`${symbol}-${String(index)}`}>{symbol.slice(1, -1)}</span>
      ))}
    </span>
  );
}
