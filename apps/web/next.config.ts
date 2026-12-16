import type { NextConfig } from 'next';

/* Card art is hotlinked from Scryfall, and deliberately not optimised.
 *
 * Scryfall's guidelines ask that you load images from their CDN rather than
 * re-host them, and Next's image optimiser is a re-host: it fetches the file,
 * re-encodes it and serves it from this origin. `unoptimized` turns that off, so
 * every `<Image>` renders the Scryfall URL the pool database stored — already
 * CDN-cached, already the right size (488×680 "normal"), and credited to its
 * artist in the card drawer.
 *
 * Turning it back on would mean adding an `images.remotePatterns` allowlist for
 * `cards.scryfall.io` and `api.scryfall.com`; there is no point carrying one the
 * optimiser never consults. */
const nextConfig: NextConfig = {
  images: { unoptimized: true },
  /* `node:sqlite` is a builtin, but `@mtg-lab/cards` reaches for the MTGA client
   * database and the Scryfall cache at import time in code the UI never calls.
   * Leaving it external keeps the bundler from following those paths. The deck
   * builder is external for the same reason: it reaches the pool through the
   * cards package. `sqlite-vec` has to be named too: the search finds its
   * native library with `import.meta.resolve`, which a bundled copy does not
   * have, and the cards package is bundled all the same, workspace links not
   * counting as the external packages this list is for. The pi SDK loads the
   * deck builder's extension from its TypeScript source at run time, which
   * only works from the package's real files, never from a bundle. */
  serverExternalPackages: [
    '@earendil-works/pi-coding-agent',
    '@mtg-lab/cards',
    '@mtg-lab/deckbuilder',
    'sqlite-vec',
  ],

  /* There is one view in this app, so `/` is not a landing page — it is the
   * catalogue under a shorter name. Redirecting here rather than rendering a
   * `page.tsx` that calls `redirect()` keeps it a 307 the browser follows before
   * React is involved. It stays temporary: `/` becomes a real home the moment
   * the deck builder has something to show there. */
  redirects() {
    return Promise.resolve([{ source: '/', destination: '/catalogue', permanent: false }]);
  },
};

export default nextConfig;
