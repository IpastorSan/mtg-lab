'use client';

import * as React from 'react';
import { cn } from 'cn';
import { Slider as SliderPrimitive } from 'radix-ui';

/**
 * A ruled line on paper with a printer's lozenge sliding along it.
 *
 * The track is a 1px `--border` rule rather than a 4px bar, the selected range
 * is 3px of `--primary`, and the thumb is a 14px square turned 45° — a lozenge,
 * the mark a printer sets between two numbers, not another circle. It is the one
 * control whose visual size is smaller than its target: `after:-inset-2` keeps
 * the touch area at 30px, well past the 24×24 minimum, while the drawn thumb
 * stays small enough to sit on a hairline without swallowing it.
 *
 * Keyboard stepping, `aria-valuetext` and `onValueCommit` are Radix's and are
 * untouched.
 */
function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root>) {
  const _values = React.useMemo(
    () => (Array.isArray(value) ? value : Array.isArray(defaultValue) ? defaultValue : [min, max]),
    [value, defaultValue, min, max],
  );

  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      className={cn(
        'relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col',
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="bg-border relative grow data-horizontal:h-px data-horizontal:w-full data-vertical:h-full data-vertical:w-px"
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="bg-primary absolute select-none data-horizontal:-top-px data-horizontal:h-[3px] data-vertical:-left-px data-vertical:w-[3px]"
        />
      </SliderPrimitive.Track>
      {Array.from({ length: _values.length }, (_, index) => (
        <SliderPrimitive.Thumb
          data-slot="slider-thumb"
          key={index}
          className="border-background bg-primary relative block size-3.5 shrink-0 rotate-45 rounded-[1px] border shadow-[0_0_0_1px_var(--border)] select-none after:absolute after:-inset-2 disabled:pointer-events-none disabled:opacity-50"
        />
      ))}
    </SliderPrimitive.Root>
  );
}

export { Slider };
