'use client';

import * as React from 'react';
import { cn } from 'cn';
import { Checkbox as CheckboxPrimitive } from 'radix-ui';
import { CheckIcon } from 'lucide-react';

/**
 * A printed tick box: a square hairline that fills with `--primary` when it is
 * checked. 2px corners, not 4 — it is a form field, and only a card gets a
 * die-cut corner.
 *
 * `after:-inset-x-3 after:-inset-y-2` is the invisible hit target the generated
 * component already carried, and it stays: the box shrank, the tap did not.
 */
function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer border-input data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground aria-invalid:border-destructive relative flex size-4 shrink-0 items-center justify-center rounded-[2px] border transition-colors duration-120 after:absolute after:-inset-x-3 after:-inset-y-2 disabled:cursor-not-allowed disabled:opacity-50 group-has-disabled/field:opacity-50',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5"
      >
        <CheckIcon strokeWidth={2.5} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
