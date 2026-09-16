'use client';

import { PaletteIcon } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  getServerTheme,
  getTheme,
  setTheme,
  subscribeToTheme,
  THEMES,
  type Theme,
} from '@/lib/theme';

/**
 * The five-way theme switch, wired up and deliberately colourless.
 *
 * It writes `data-theme` on `<html>` and remembers the choice; the palettes it
 * chooses between are being written as a design brief and land in the brand
 * pass. Shipping the mechanism now means that issue adds CSS and nothing else.
 */
export function ThemeSwitcher() {
  const theme = useSyncExternalStore(subscribeToTheme, getTheme, getServerTheme);

  // The attribute is the external system this component keeps in step; the
  // server wrote `plains` into it, and a remembered choice replaces it here.
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Theme">
          <PaletteIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => {
            setTheme(value as Theme);
          }}
        >
          {THEMES.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-muted-foreground text-xs font-normal">
          Colours arrive with the brand pass.
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
