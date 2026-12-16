import { SEVERITY_LABELS, type Severity } from '@/lib/replay/annotations';
import { INTENT_INFO, type Intent } from '@/lib/replay/intent';
import { cn } from '@/lib/utils';

/**
 * An intent's token: the painted icon when the art manifest lists it
 * (`painted`), otherwise the intent's cut in the land's metal with a letter on
 * it (`.intent` in `chronicle.css`). Labelled with the intent's name either
 * way, so the shape is never the only thing saying what the seat did.
 */
export function IntentIcon({
  intent,
  painted,
  className,
}: {
  intent: Intent;
  painted: boolean;
  className?: string;
}) {
  const { label, glyph } = INTENT_INFO[intent];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-intent={intent}
      data-testid="intent-icon"
      data-painted={painted ? '' : undefined}
      className={cn('intent', `intent-${intent}`, className)}
    >
      {!painted && <span aria-hidden>{glyph}</span>}
    </span>
  );
}

/** Chess's annotation marks, one per severity. */
const SEVERITY_GLYPHS: Readonly<Record<Severity, string>> = {
  minor: '?!',
  major: '?',
  'game-losing': '??',
};

/** A blunder's mark: the severity as a glyph, its name for a screen reader and on hover. */
export function BlunderMark({ severity, className }: { severity: Severity; className?: string }) {
  return (
    <span
      role="img"
      aria-label={SEVERITY_LABELS[severity]}
      title={SEVERITY_LABELS[severity]}
      data-testid="blunder-mark"
      data-severity={severity}
      className={cn('blunder-mark', className)}
    >
      <span aria-hidden>{SEVERITY_GLYPHS[severity]}</span>
    </span>
  );
}
