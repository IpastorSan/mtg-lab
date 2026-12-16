import { cn } from '@/lib/utils';

/**
 * A wax seal with its words beside it — the badge a game stamps on a result
 * ("Defeated", "Flawless"). The seal is decoration; the label is the badge.
 */
export function Seal({ label, className }: { label: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span aria-hidden className="seal" />
      <span className="eyebrow text-foreground">{label}</span>
    </span>
  );
}
