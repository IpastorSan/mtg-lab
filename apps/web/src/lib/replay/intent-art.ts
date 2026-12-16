import 'server-only';

import { join } from 'node:path';

import { parseManifest, stemOf } from '@/lib/codex/manifest';
import { readCached } from '@/lib/file-cache';

import { INTENTS, type Intent } from './intent';

/**
 * The intents whose painted icon (`intent-<intent>.svg`, MTG-59) the art
 * manifest lists. The icon itself is drawn from the `--art-intent-<intent>`
 * variable the layout already writes; this only tells the viewer which tokens
 * can drop their fallback glyph, since CSS cannot ask whether a variable is
 * set. An intent left out keeps its glyph and never requests a file.
 */
export function intentArt(): Intent[] {
  const file = join(process.cwd(), 'public', 'art', 'codex', 'manifest.json');
  const listed = readCached(file, 'intent-art', (value) => {
    const stems = new Set(parseManifest(value).map((entry) => stemOf(entry.file)));
    return INTENTS.filter((intent) => stems.has(`intent-${intent}`));
  });
  return Array.isArray(listed) ? listed : [];
}
