import 'server-only';

import { join } from 'node:path';

import { readCached } from '@/lib/file-cache';

import { artStyleSheet, parseManifest } from './manifest';

/**
 * The art manifest's stylesheet, for the root layout's `<head>`.
 *
 * Read from `public/art/codex/manifest.json` under the app's working directory
 * (where `next dev` and `next build` run), and cached until the file changes —
 * so art that lands while the dev server runs shows up on the next request. No
 * manifest, or one that does not parse, is an empty stylesheet: the CSS
 * fallbacks draw everything.
 */
export function codexArtStyle(): string {
  const file = join(process.cwd(), 'public', 'art', 'codex', 'manifest.json');
  // The finished stylesheet is what is cached, so a request costs one stat.
  const style = readCached(file, 'codex-art-style', (value) => ({
    css: artStyleSheet(parseManifest(value)),
  }));
  // A string is the reason the file did not parse; null, that there is none.
  return typeof style === 'object' && style !== null ? style.css : '';
}
