'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

import { getServerTheme, getTheme, setTheme, subscribeToTheme, THEMES } from '@/lib/theme';
import { cn } from '@/lib/utils';

/**
 * Which light you are reading under: five lands, W-U-B-R-G.
 *
 * It is the signature element at its third scale — an 18px chip of pigment torn
 * along the paper grain, the same gesture as the wash on a card tile and the
 * identity filter, here standing for the land rather than for a card's colours.
 * The land's *name* is beside it, so the control never depends on the chip.
 *
 * Semantically this is a radio group, so it behaves like one: arrow keys move
 * between the five, `aria-pressed` marks the chosen one, and Tab enters and
 * leaves the group once instead of stopping five times. It is a group of
 * buttons rather than real radios because choosing one takes effect
 * immediately — there is nothing to submit.
 *
 * The theme itself is resolved before hydration by the script in `<head>`; this
 * component only keeps `<html data-theme>` in step afterwards.
 */
export function ThemeSwitcher() {
  const theme = useSyncExternalStore(subscribeToTheme, getTheme, getServerTheme);
  const group = useRef<HTMLElement>(null);

  // The attribute is the external system this component keeps in step; the
  // server wrote `plains` into it and the bootstrap script may have replaced it.
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  /** Roving focus, which is what a radio group owes the keyboard. */
  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();

    const index = THEMES.findIndex((option) => option.value === theme);
    const next = THEMES[(index + step + THEMES.length) % THEMES.length];
    if (next === undefined) return;
    setTheme(next.value);
    group.current?.querySelector<HTMLButtonElement>(`[data-theme-option='${next.value}']`)?.focus();
  }

  return (
    <nav
      ref={group}
      aria-label="Land"
      onKeyDown={onKeyDown}
      className="flex flex-wrap items-center gap-1"
      data-testid="theme-switcher"
    >
      {THEMES.map((option) => {
        const active = option.value === theme;
        return (
          <button
            key={option.value}
            type="button"
            data-theme-option={option.value}
            aria-pressed={active}
            tabIndex={active ? 0 : -1}
            style={{ '--pigment': option.pigment } as React.CSSProperties}
            onClick={() => {
              setTheme(option.value);
            }}
            className={cn(
              'font-display tracking-caps flex items-center gap-1.5 rounded-sm border px-1.5 py-1 text-xs transition-colors duration-120',
              active
                ? 'border-foreground bg-secondary text-foreground'
                : 'text-muted-foreground hover:bg-secondary hover:text-foreground border-transparent',
            )}
          >
            {/* The chip is never the only signal — the land's name is always
                beside it, which is also what makes the group readable to
                someone who cannot tell wheat gold from ember. */}
            <span aria-hidden className="identity-chip" />
            {option.label}
          </button>
        );
      })}
    </nav>
  );
}
