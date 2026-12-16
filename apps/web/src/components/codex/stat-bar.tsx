import { meterPercent } from '@/lib/codex/game';
import { cn } from '@/lib/utils';

/**
 * A stat as a game shows one: the label, the value in figures, and a bar under
 * them. The figures are the data — the bar only says roughly how much, so it is
 * a `meter` carrying the same value for a screen reader.
 */
export function StatBar({
  label,
  value,
  max = 1,
  min = 0,
  display,
  className,
}: {
  label: string;
  value: number;
  max?: number;
  min?: number;
  /** The value as printed, e.g. `62.5%`; defaults to the number itself. */
  display?: string;
  className?: string;
}) {
  const percent = meterPercent(value, max, min);
  const shown = display ?? String(value);
  return (
    <div className={cn('space-y-1', className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-data tabular-nums">{shown}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number.isFinite(value) ? value : min}
        aria-valuetext={shown}
        className="statbar-track"
      >
        <div className="statbar-fill" style={{ width: `${String(percent)}%` }} />
      </div>
    </div>
  );
}
