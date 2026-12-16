'use client';

import { useEffect, useSyncExternalStore } from 'react';

import { Gem } from '@/components/codex/gem';
import {
  getServerTheme,
  getTheme,
  setTheme,
  subscribeToTheme,
  themeForKey,
  THEMES,
} from '@/lib/theme';

/**
 * Which land you are in: a pill fixed to the lower-right corner, modelled on
 * the portfolio's accent picker — a small-caps label with the current land's
 * name, then one button per land showing its colour's gem.
 *
 * The name is always written out, so the gems are never the only signal, and
 * each button is labelled with its land. It behaves like a radio group, as the
 * header switcher before it did: one Tab stop (the chosen land), the arrow keys
 * move and choose, Home and End jump to the ends, and `aria-pressed` marks the
 * chosen one. Buttons rather than radios because a choice takes effect at once
 * — there is nothing to submit.
 *
 * The theme is resolved before the first paint by the script in `<head>`
 * (`THEME_BOOTSTRAP`), so a returning visitor never sees the wrong land; this
 * component only keeps `<html data-theme>` in step afterwards.
 */
export function LandPicker() {
  const theme = useSyncExternalStore(subscribeToTheme, getTheme, getServerTheme);
  const current = THEMES.find((option) => option.value === theme) ?? THEMES[0];

  // The attribute is the external system this component keeps in step; the
  // server wrote `plains` into it and the bootstrap script may have replaced it.
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const next = themeForKey(theme, event.key);
    if (next === null) return;
    event.preventDefault();
    setTheme(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-theme-option='${next}']`)?.focus();
  }

  return (
    <div
      role="group"
      aria-label="Land"
      onKeyDown={onKeyDown}
      className="land-picker"
      data-testid="land-picker"
    >
      <span aria-hidden className="land-picker-label">
        Land <strong>{current.label}</strong>
      </span>
      {THEMES.map((option) => {
        const active = option.value === theme;
        return (
          <button
            key={option.value}
            type="button"
            data-theme-option={option.value}
            aria-label={option.label}
            aria-pressed={active}
            title={option.label}
            tabIndex={active ? 0 : -1}
            onClick={() => {
              setTheme(option.value);
            }}
          >
            <Gem color={option.color} />
          </button>
        );
      })}
    </div>
  );
}
