'use client';

import { useSyncExternalStore } from 'react';

import { Button } from '@/components/ui/button';
import { chime, getServerSound, getSound, setSound, subscribeToSound } from '@/lib/codex/chime';

/**
 * The milestone chime's switch: off until it is pressed. Turning it on plays
 * the chime once, so the choice is heard — and that click is also the gesture
 * the browser wants before a page may make a sound.
 */
export function SoundToggle() {
  const on = useSyncExternalStore(subscribeToSound, getSound, getServerSound);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-pressed={on}
      data-testid="sound-toggle"
      onClick={() => {
        setSound(!on);
        if (!on) chime(true);
      }}
    >
      Milestone sound: {on ? 'on' : 'off'}
    </Button>
  );
}
