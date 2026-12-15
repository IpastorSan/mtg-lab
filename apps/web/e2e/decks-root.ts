import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Where the e2e server saves decks (`MTG_LAB_DECKS_ROOT`), so a test run never
 * writes into the repository's `data/decks/built/`. A fixed path rather than a
 * fresh temp directory: the config is evaluated once per worker, and the tests
 * that read a saved deck back have to look where the server wrote it. Each
 * test names its deck uniquely, so runs never collide in it.
 */
export const E2E_DECKS_ROOT = join(tmpdir(), 'mtg-lab-e2e-decks');
