'use client';

import { useEffect, useSyncExternalStore } from 'react';

import { getServerTheme, getTheme, setTheme, subscribeToTheme, THEMES } from '@/lib/theme';
import { pigmentVars } from '@/lib/identity';
import { cn } from '@/lib/utils';

/** Arrow keys move within a radio group; nothing else in this one does. */
const STEP: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

/**
 * Which light you are reading under: five lands, W-U-B-R-G.
 *
 * It is the signature element at its third scale — a chip of pigment torn along
 * the paper grain, the same gesture as the wash on a card tile and the identity
 * filter, here standing for the land rather than for a card's colours. The
 * land's *name* is always beside it, so the control never depends on the chip.
 *
 * Semantically this is a radio group, so it behaves like one: arrow keys move
 * between the five, `aria-pressed` marks the chosen one, and Tab enters and
 * leaves the group once instead of stopping five times. It is a group of buttons
 * rather than real radios because choosing one takes effect immediately — there
 * is nothing to submit.
 *
 * The theme itself is resolved before hydration by the script in `<head>`; this
 * component only keeps `<html data-theme>` in step afterwards.
 */
export function ThemeSwitcher() {
  const theme = useSyncExternalStore(subscribeToTheme, getTheme, getServerTheme);

  // The attribute is the external system this component keeps in step; the
  // server wrote `plains` into it and the bootstrap script may have replaced it.
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();

    const index = THEMES.findIndex((option) => option.value === theme);
    const next = THEMES[(index + step + THEMES.length) % THEMES.length];
    if (next === undefined) return;
    setTheme(next.value);
    event.currentTarget
      .querySelector<HTMLButtonElement>(`[data-theme-option='${next.value}']`)
      ?.focus();
  }

  return (
    <nav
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
            style={pigmentVars(option.color)}
            onClick={() => {
              setTheme(option.value);
            }}
            className={cn(
              'eyebrow flex items-center gap-1.5 rounded-sm border px-1.5 py-1 transition-colors duration-120',
              active
                ? 'border-foreground bg-secondary text-foreground'
                : 'hover:bg-secondary hover:text-foreground border-transparent',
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
