import * as React from 'react';
import { cn } from 'cn';

/**
 * A ruled box on paper: a hairline on all four sides, 3px corners, no fill of
 * its own beyond the page's.
 *
 * Deliberately not a bottom rule only — that is where broadsheet-style designs
 * lose the field boundary entirely on a dark theme. Focus says so twice, the
 * border going to `--ring` and the global focus outline appearing, because one
 * of the two is a colour change and colour is never the only signal here. The
 * placeholder is `--muted-foreground` at full opacity rather than a faded
 * `--foreground`, so it stays legible instead of ghosting.
 */
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'border-input bg-background text-foreground placeholder:text-muted-foreground aria-invalid:border-destructive focus-visible:border-ring h-8 w-full min-w-0 rounded-sm border px-2.5 py-1 text-base transition-colors duration-120 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
