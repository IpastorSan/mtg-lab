import { cn } from '@/lib/utils';

/**
 * A mana cost as pips.
 *
 * Scryfall's symbol SVGs are a separate hotlink and a separate set of rules to
 * follow, so the cost is set in text: `{W/U}` reads as `W/U`, and a cost is
 * still scannable at a glance because each symbol gets its own disc. The brand
 * pass decides whether these become real symbols.
 */
export function ManaCost({ cost, className }: { cost: string; className?: string }) {
  const symbols = cost.match(/\{[^}]+\}/g) ?? [];
  if (symbols.length === 0) return null;

  return (
    <span className={cn('inline-flex flex-wrap items-center gap-0.5', className)} aria-label={cost}>
      {symbols.map((symbol, index) => (
        <span
          key={`${symbol}-${String(index)}`}
          className="bg-muted text-muted-foreground inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold"
        >
          {symbol.slice(1, -1)}
        </span>
      ))}
    </span>
  );
}
