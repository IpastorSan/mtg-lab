/**
 * The milestone's sound: off by default, turned on by the toggle in Camp, and
 * synthesised on the spot with WebAudio — a struck-bell arpeggio, four partials
 * with exponential decays — so there is no audio file to download or license.
 *
 * The choice lives in `localStorage` under {@link SOUND_KEY} and is read
 * through a small store, as the theme is. Browsers keep an `AudioContext`
 * suspended until the page has had a click or a key press; a milestone that
 * lands before one simply plays no sound.
 */

import { readStored, writeStored } from './milestone';

export const SOUND_KEY = 'mtg-lab.sound';

/** The bell's notes (Hz) and when each is struck (s): a rising C-major arpeggio. */
export const CHIME_NOTES: readonly { readonly hz: number; readonly at: number }[] = [
  { hz: 523.25, at: 0 },
  { hz: 659.25, at: 0.09 },
  { hz: 783.99, at: 0.18 },
  { hz: 1046.5, at: 0.3 },
];

/** Overall loudness: a chime, not an alarm. */
const VOLUME = 0.08;

const listeners = new Set<() => void>();

export function subscribeToSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSound(): boolean {
  return readStored(SOUND_KEY) === 'on';
}

export function getServerSound(): boolean {
  return false;
}

export function setSound(on: boolean): void {
  writeStored(SOUND_KEY, on ? 'on' : 'off');
  for (const listener of listeners) listener();
}

let context: AudioContext | null = null;

/** One struck note: a sine and its octave, each decaying on its own. */
function strike(audio: AudioContext, out: AudioNode, hz: number, start: number): void {
  for (const [ratio, level, decay] of [
    [1, 1, 1.4],
    [2.01, 0.35, 0.6],
  ] as const) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = hz * ratio;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    osc.connect(gain).connect(out);
    osc.start(start);
    osc.stop(start + decay + 0.05);
  }
}

/** Play the chime, when sound is on and the browser lets the page make one. */
export function chime(force = false): void {
  if (!force && !getSound()) return;
  try {
    context ??= new AudioContext();
    const audio = context;
    void audio.resume().then(() => {
      if (audio.state !== 'running') return;
      const out = audio.createGain();
      out.gain.value = VOLUME;
      out.connect(audio.destination);
      const now = audio.currentTime + 0.02;
      for (const note of CHIME_NOTES) strike(audio, out, note.hz, now + note.at);
    });
  } catch {
    // No WebAudio: the milestone is still drawn and announced.
  }
}
