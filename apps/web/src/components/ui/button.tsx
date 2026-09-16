import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';

/**
 * shadcn's Button, given the brief's pass.
 *
 * The Radix primitive and every data attribute are untouched; only the class
 * strings changed. A button here is a printed form field: 3px corners, a label
 * in the small-caps register, and — on the filled variant — one hairline of ink
 * sitting proud of the paper (`inset 0 -2px 0`) where a gradient or a glow would
 * otherwise go. No hover anywhere changes colour alone: each one also moves the
 * fill or the border, so the affordance survives a greyscale print.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-sm border border-transparent bg-clip-padding font-display text-sm tracking-caps whitespace-nowrap transition-[background-color,border-color,box-shadow,color] duration-120 select-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-[inset_0_-2px_0_rgb(0_0_0/0.18)] hover:bg-primary hover:shadow-[inset_0_-2px_0_rgb(0_0_0/0.3)] active:shadow-[inset_0_2px_0_rgb(0_0_0/0.18)]',
        outline:
          'border-border bg-transparent text-foreground hover:border-foreground/40 hover:bg-secondary aria-expanded:bg-secondary',
        secondary: 'bg-secondary text-secondary-foreground hover:border-border hover:bg-muted',
        ghost:
          'text-muted-foreground hover:bg-secondary hover:text-foreground aria-expanded:bg-secondary aria-expanded:text-foreground',
        destructive:
          'border-destructive/50 bg-transparent text-destructive hover:bg-destructive hover:text-destructive-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8 px-3',
        xs: 'h-6 gap-1 px-2 text-xs',
        sm: "h-7 gap-1 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 px-4',
        icon: 'size-8',
        'icon-xs': "size-6 [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-7',
        'icon-lg': 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
