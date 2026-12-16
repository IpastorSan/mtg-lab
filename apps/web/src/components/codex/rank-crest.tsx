import { rankBand } from '@/lib/codex/game';
import { cn } from '@/lib/utils';

/**
 * A rating as a crest — bronze, silver, gold or mythic by band (`rankBand`) —
 * with the band's name and the number printed beside it, so the crest is never
 * the only thing saying how good a pilot is.
 */
export function RankCrest({ rating, className }: { rating: number; className?: string }) {
  const band = rankBand(rating);
  return (
    <span className={cn('inline-flex items-center gap-2', className)} data-rank={band}>
      <span aria-hidden className={cn('crest', `crest-${band}`)} />
      <span className="flex flex-col leading-tight">
        <span className="eyebrow capitalize">{band}</span>
        <span className="font-data text-sm tabular-nums">{Math.round(rating)}</span>
      </span>
    </span>
  );
}
